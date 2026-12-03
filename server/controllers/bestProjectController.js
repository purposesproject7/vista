import mongoose from "mongoose";
import BestProject from "../models/bestProjectSchema.js";
import Project from "../models/projectSchema.js";
import { findProjectDepartment, saveBestProjectSetting } from "../services/bestProjectService.js";
import { canAdminSchool } from "../utils/facultyHelpers.js";
import { contextValue, isAllContext, readMasterContext } from "../utils/academicContext.js";

async function getDepartmentContext(req) {
  const master = await readMasterContext();
  const department = master.programs?.find(program => String(program._id) === req.params.departmentId);
  const school = master.schools?.find(item => contextValue(item.code) === contextValue(department?.school));

  if (!department || !school) {
    throw Object.assign(new Error("Department not found"), { statusCode: 404 });
  }
  if (![school.code, school.name].some(alias => canAdminSchool(req.user, alias))) {
    throw Object.assign(new Error("This department is outside your school"), { statusCode: 403 });
  }

  const requestedYear = req.query.academicYear;
  const year = master.academicYears?.find(item => contextValue(item.year) === contextValue(requestedYear));
  if (typeof requestedYear !== "string" || !year || isAllContext(year.year)) {
    throw Object.assign(new Error("Select a valid academic year"), { statusCode: 400 });
  }

  return {
    setting: { department: department._id, academicYear: year.year },
    projects: { school: school.code, program: department.name, academicYear: year.year, status: "active" },
  };
}

export async function getBestProject(req, res) {
  const context = await getDepartmentContext(req);
  const [setting, projects] = await Promise.all([
    BestProject.findOne(context.setting).select("enabled project -_id").lean(),
    Project.find(context.projects).select("name students bestProject").populate("students", "regNo").sort({ name: 1 }).lean(),
  ]);
  const legacyWinners = setting ? [] : projects.filter(project => project.bestProject);
  const legacyWinner = legacyWinners.length === 1 ? legacyWinners[0]._id : null;
  res.json({
    success: true,
    data: {
      enabled: setting?.enabled ?? Boolean(legacyWinner),
      project: setting ? setting.project : legacyWinner,
      projects: projects.map(({ _id, name, students }) => ({
        _id, name, members: students.map(student => student.regNo),
      })),
    },
  });
}

export async function saveBestProject(req, res) {
  const context = await getDepartmentContext(req);
  const { enabled, project = null } = req.body || {};
  if (typeof enabled !== "boolean" || (project !== null && !mongoose.isObjectIdOrHexString(project))) {
    return res.status(400).json({ success: false, message: "Provide an enable setting and a valid project or null" });
  }

  const winner = enabled ? project : null;
  if (winner && !await Project.exists({ ...context.projects, _id: winner })) {
    return res.status(400).json({ success: false, message: "Select an active project from this department and academic year" });
  }

  await saveBestProjectSetting(context.setting, { enabled, project: winner });
  res.json({ success: true, data: { enabled, project: winner } });
}

// Preserve the old project action for callers while storing new selections
// with the department award.
export async function markProjectBest(req, res) {
  const project = await Project.findById(req.params.id).select("school program academicYear status bestProject").lean();
  if (!project) return res.status(404).json({ success: false, message: "Project not found" });

  const master = await readMasterContext();
  const department = findProjectDepartment(project, master);
  if (!canAdminSchool(req.user, project.school)) {
    return res.status(403).json({ success: false, message: "This project is outside your school" });
  }
  if (!department || project.status !== "active") {
    return res.status(400).json({ success: false, message: "Select an active project from a configured department" });
  }

  const filter = { department: department._id, academicYear: project.academicYear };
  const current = await BestProject.findOne(filter).lean();
  const isWinner = current
    ? current.enabled && String(current.project) === String(project._id)
    : Boolean(project.bestProject);
  const bestProject = typeof req.body?.bestProject === "boolean" ? req.body.bestProject : !isWinner;

  if (bestProject) {
    await saveBestProjectSetting(filter, { enabled: true, project: project._id });
  } else if (current && isWinner) {
    await BestProject.updateOne({ ...filter, project: project._id }, { $set: { project: null } });
  } else if (!current && isWinner) {
    await BestProject.updateOne(filter, { $setOnInsert: { enabled: true, project: null } }, { upsert: true });
  }
  res.json({
    success: true,
    message: `Project ${bestProject ? "marked" : "unmarked"} as best project.`,
    data: { bestProject },
  });
}
