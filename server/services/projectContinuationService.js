import mongoose from "mongoose";
import Faculty from "../models/facultySchema.js";
import MarkingSchema from "../models/markingSchema.js";
import Panel from "../models/panelSchema.js";
import ProgramConfig from "../models/programConfigSchema.js";
import Project from "../models/projectSchema.js";
import Student from "../models/studentSchema.js";
import { canonicalContext, contextValue, exactContextRegex, isAllContext, readMasterContext } from "../utils/academicContext.js";

const continuable = { $in: ["active", "completed"] };
const eligiblePanel = { isActive: { $ne: false }, $or: [{ "facultyEmployeeIds.0": { $exists: true } }, { "members.0": { $exists: true } }] };
const reject = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });
const id = item => String(item?._id || item);
const termOrder = ["fall", "winter", "spring", "summer"];
const MAX_IMPORT_ROWS = 250;

function earlierYear(source, target) {
  if (contextValue(source) === contextValue(target)) return false;
  const sourceYear = source.match(/\b\d{4}\b/)?.[0];
  const targetYear = target.match(/\b\d{4}\b/)?.[0];
  if (!sourceYear || !targetYear) return true;
  if (sourceYear !== targetYear) return sourceYear < targetYear;
  const term = year => termOrder.findIndex(name => year.toLowerCase().includes(name));
  return term(source) >= 0 && term(source) < term(target);
}

async function resolveContext(input) {
  const { school, program, academicYear } = input;
  if (![school, program, academicYear].every(value => typeof value === "string" && value.trim() && !isAllContext(value))) {
    throw reject("Select a school, programme and target academic year.");
  }
  const master = await readMasterContext();
  const target = canonicalContext({ school, program, academicYear }, master);
  return { target, master };
}

async function continuationContext(input) {
  const context = await resolveContext(input);
  const schema = await MarkingSchema.findOne(context.target).select("allowProjectContinuation").lean();
  if (!schema?.allowProjectContinuation) throw reject("Enable project continuation for the target academic year first.", 409);
  return context;
}

export async function saveContinuationSetting(input) {
  if (typeof input.allowProjectContinuation !== "boolean") throw reject("Specify whether project continuation is enabled.");
  const { target } = await resolveContext(input);
  const existing = await MarkingSchema.findOne(target);
  if (existing) {
    existing.allowProjectContinuation = input.allowProjectContinuation;
    await existing.save();
    return existing;
  }
  return MarkingSchema.create({ ...target, reviews: [], allowProjectContinuation: input.allowProjectContinuation });
}

export async function continuationOptions(input) {
  const { target, master } = await resolveContext(input);
  const schema = await MarkingSchema.findOne(target).select("allowProjectContinuation").lean();
  const enabled = Boolean(schema?.allowProjectContinuation);
  if (!enabled) return { enabled, projects: [], panels: [], guides: [], continuedProjects: [] };
  const department = { school: target.school, program: target.program };
  const years = (master.academicYears || []).map(year => year.year).filter(year => earlierYear(year, target.academicYear));
  const [projects, panels, guides, continuedProjects] = await Promise.all([
    Project.find({ ...department, academicYear: { $in: years }, status: continuable })
      .select("name academicYear guideFaculty teamSize").populate("guideFaculty", "name employeeId isActive")
      .sort({ academicYear: -1, name: 1 }).lean(),
    Panel.find({ ...target, ...eligiblePanel }).select("panelName venue dateTime").sort({ panelName: 1 }).lean(),
    Faculty.find({ school: target.school, role: "faculty", isActive: { $ne: false } })
      .select("name employeeId").sort({ name: 1 }).lean(),
    Project.find({ ...target, "continuation.fromProject": { $exists: true } })
      .select("name status guideFaculty panel continuation.fromProject")
      .populate("guideFaculty", "name").populate("panel", "panelName")
      .populate("continuation.fromProject", "name academicYear")
      .sort({ name: 1 }).lean(),
  ]);
  const links = await Project.find({ "continuation.fromProject": { $in: projects.map(project => project._id) } })
    .select("continuation.fromProject").lean();
  const continued = new Set(links.map(link => id(link.continuation.fromProject)));
  return { enabled, projects: projects.filter(project => !continued.has(id(project))), panels, guides, continuedProjects };
}

async function resolveTeam(source, target, master) {
  if (!source.students.length) throw reject("Add students to the source project first.");
  const previous = await Student.find({ _id: { $in: source.students } }).select("regNo name school program").lean();
  const records = await Student.find({
    academicYear: target.academicYear, isActive: { $ne: false },
    regNo: { $in: previous.map(student => exactContextRegex(student.regNo)) },
  }).select("regNo school program").lean();
  const links = [];
  const missing = [];
  for (const previousId of source.students) {
    const student = previous.find(item => id(item) === id(previousId));
    if (!student) throw reject("A student record from the source team is missing.", 409);
    const home = canonicalContext(student, master, { strict: false });
    const matches = records.filter(record => {
      if (contextValue(record.regNo) !== contextValue(student.regNo)) return false;
      const candidate = canonicalContext(record, master, { strict: false });
      return contextValue(candidate.school) === contextValue(home.school) &&
        contextValue(candidate.program) === contextValue(home.program);
    });
    if (matches.length !== 1) missing.push(student.regNo);
    else links.push({ previousStudent: previousId, student: matches[0]._id });
  }
  if (missing.length) {
    throw reject(`Enroll these students in their home programmes for ${target.academicYear} first: ${missing.join(", ")}.`, 409);
  }
  const occupied = await Project.findOne({ academicYear: target.academicYear,
    students: { $in: links.map(link => link.student) }, status: continuable }).select("name").lean();
  if (occupied) throw reject(`A target-year team member is already assigned to ${occupied.name}.`, 409);
  return links;
}

async function prepareContinuation(input, { target, master }, reservations) {
  const { sourceProjectId, panelId, guideId } = input;
  if (![sourceProjectId, panelId, ...(guideId ? [guideId] : [])].every(value => mongoose.isObjectIdOrHexString(value))) {
    throw reject("Select a source project, a target-year panel and an optional replacement guide.");
  }
  const [existing, source] = await Promise.all([
    Project.exists({ "continuation.fromProject": sourceProjectId }),
    Project.findOne({ _id: sourceProjectId, school: target.school, program: target.program, status: continuable }).lean(),
  ]);
  if (!source || !earlierYear(source.academicYear, target.academicYear)) {
    throw reject("Select a project from an earlier year of this programme.");
  }
  if (existing) throw reject("This project already has a continuation.", 409);
  if (reservations?.projects.has(id(source))) throw reject("This project is already listed in an earlier ready row.", 409);

  const [guide, panel, students, config] = await Promise.all([
    Faculty.findOne({ _id: guideId || source.guideFaculty, isActive: { $ne: false },
      ...(guideId && id(guideId) !== id(source.guideFaculty) && { school: target.school, role: "faculty" }) }).select("name").lean(),
    Panel.findOne({ ...target, ...eligiblePanel, _id: panelId }).select("panelName maxProjects").lean(),
    resolveTeam(source, target, master),
    ProgramConfig.findOne(target).lean(),
  ]);
  if (!guide) throw reject("Select an active guide. A replacement must belong to the target school.");
  if (!panel) {
    throw reject("Select an active target-year panel with evaluators.");
  }

  if (config && (students.length < config.minTeamSize || students.length > config.maxTeamSize)) {
    throw reject("The team size is outside the target programme's limits.");
  }
  const [guideLoad, panelLoad] = await Promise.all([
    Project.countDocuments({ ...target, guideFaculty: guide._id, status: "active" }),
    Project.countDocuments({ ...target, panel: panel._id, status: "active" }),
  ]);
  const pendingGuideLoad = reservations?.guides.get(id(guide)) || 0;
  const pendingPanelLoad = reservations?.panels.get(id(panel)) || 0;
  if (config?.maxProjectsPerGuide && guideLoad + pendingGuideLoad >= config.maxProjectsPerGuide) throw reject("The guide has reached the target-year project limit.", 409);
  const panelLimit = panel.maxProjects ?? config?.maxProjectsPerPanel;
  if (panelLimit && panelLoad + pendingPanelLoad >= panelLimit) throw reject("The panel has reached its project limit.", 409);

  if (students.some(link => reservations?.students.has(id(link.student)))) {
    throw reject("A target-year team member is already assigned in an earlier ready row.", 409);
  }
  return { source, guide, panel, students };
}

async function createContinuation({ source, guide, panel, students }, target, actorId) {

  // Ensure the uniqueness constraint is installed before accepting concurrent continuations.
  await Project.init();
  try {
    const project = await Project.create({
      ...target, name: source.name, type: source.type, specialization: source.specialization,
      description: source.description, sdgGoal: source.sdgGoal, abstract: source.abstract,
      ...(source.titleAbstractStatus === "accepted" && {
        titleAbstractStatus: "accepted", proposedTitle: source.proposedTitle,
        proposedAbstract: source.proposedAbstract, titleAbstractAcceptedBy: source.titleAbstractAcceptedBy,
        titleAbstractAcceptedAt: source.titleAbstractAcceptedAt,
      }),
      guideFaculty: guide._id, panel: panel._id, students: students.map(link => link.student),
      teamSize: students.length,
      history: [{ action: "created", performedBy: actorId }],
      continuation: {
        fromProject: source._id, previousGuide: source.guideFaculty, previousPanel: source.panel,
        previousReviewPanels: source.reviewPanels, students, continuedBy: actorId,
      },
    });
    return { _id: project._id, name: project.name, academicYear: project.academicYear };
  } catch (error) {
    if (error.code === 11000) throw reject("This project already has a continuation, or its target-year record conflicts.", 409);
    throw error;
  }
}

export async function continueProject(input, actorId) {
  const context = await continuationContext(input);
  const prepared = await prepareContinuation(input, context);
  return createContinuation(prepared, context.target, actorId);
}

function importCell(row, field) {
  const value = row?.[field];
  if (value == null) return "";
  if (typeof value !== "string" || value.length > 250) throw reject(`Invalid value for ${field}.`);
  return value.trim();
}

async function resolveImportRow(row, { target, master }) {
  let sourceProjectId = importCell(row, "sourceProjectId");
  let panelId = importCell(row, "panelId");
  let guideId = importCell(row, "guideId");
  if (!sourceProjectId) {
    const name = importCell(row, "projectName");
    const sourceYear = importCell(row, "sourceAcademicYear");
    if (!name) throw reject("Enter a project name or project ID.");
    const years = (master.academicYears || []).map(year => year.year).filter(year =>
      earlierYear(year, target.academicYear) && (!sourceYear || contextValue(year) === contextValue(sourceYear)));
    const matches = await Project.find({ school: target.school, program: target.program, status: continuable,
      academicYear: { $in: years }, name: exactContextRegex(name) }).select("_id").limit(2).lean();
    if (matches.length !== 1) throw reject(matches.length ? "Multiple projects match. Enter the source academic year or the project ID." : "No earlier project matches in this programme.");
    sourceProjectId = id(matches[0]);
  }
  if (!panelId) {
    const panelName = importCell(row, "panel");
    if (!panelName) throw reject("Enter the name or ID of a target-year panel.");
    const reference = mongoose.isObjectIdOrHexString(panelName) ? { _id: panelName } : { panelName: exactContextRegex(panelName) };
    const matches = await Panel.find({ ...target, ...eligiblePanel, ...reference })
      .select("_id").limit(2).lean();
    if (matches.length !== 1) throw reject(matches.length ? "Multiple panels share that name. Use the panel ID from the template." : "No active panel matches in the target year.");
    panelId = id(matches[0]);
  }
  const employeeId = importCell(row, "guideEmployeeId");
  if (!guideId && employeeId) {
    const guide = await Faculty.findOne({ school: target.school, role: "faculty", isActive: { $ne: false }, employeeId: exactContextRegex(employeeId) }).select("_id").lean();
    if (!guide) throw reject("No active guide matches this employee ID in the target school.");
    guideId = id(guide);
  }
  return { sourceProjectId, panelId, guideId };
}

export async function importProjectContinuations(input, actorId, preview) {
  const { rows } = input;
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_IMPORT_ROWS) {
    throw reject(`Upload between 1 and ${MAX_IMPORT_ROWS} project rows at a time.`);
  }
  const context = await continuationContext(input);
  const reservations = preview ? { projects: new Set(), students: new Set(), guides: new Map(), panels: new Map() } : undefined;
  const results = [];
  for (const [index, row] of rows.entries()) {
    const result = { rowNumber: Number.isSafeInteger(row?.rowNumber) && row.rowNumber > 0 ? row.rowNumber : index + 2 };
    try {
      result.projectName = importCell(row, "projectName");
      result.panelName = importCell(row, "panel");
      const choices = await resolveImportRow(row, context);
      const prepared = await prepareContinuation(choices, context, reservations);
      const { source, guide, panel, students } = prepared;
      Object.assign(result, { projectName: source.name, sourceAcademicYear: source.academicYear, panelName: panel.panelName, guideName: guide.name });
      if (preview) {
        reservations.projects.add(id(source));
        students.forEach(link => reservations.students.add(id(link.student)));
        reservations.guides.set(id(guide), (reservations.guides.get(id(guide)) || 0) + 1);
        reservations.panels.set(id(panel), (reservations.panels.get(id(panel)) || 0) + 1);
        result.assignment = { sourceProjectId: id(source), panelId: id(panel), guideId: id(guide) };
      } else {
        await createContinuation(prepared, context.target, actorId);
      }
      result.status = preview ? "ready" : "continued";
    } catch (error) {
      if (![400, 409].includes(error.statusCode) && error.name !== "ValidationError") throw error;
      result.status = "error";
      result.message = error.message;
    }
    results.push(result);
  }
  return results;
}
