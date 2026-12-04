import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import Faculty from "../models/facultySchema.js";
import Student from "../models/studentSchema.js";
import MasterData from "../models/masterDataSchema.js";
import Project from "../models/projectSchema.js";
import Panel from "../models/panelSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import Marks from "../models/marksSchema.js";
import ComponentLibrary from "../models/componentLibrarySchema.js";
import ProjectCoordinator from "../models/projectCoordinatorSchema.js";
import ReviewBestProject from "../models/reviewBestProjectSchema.js";
import { openDb, hashedPassword, startServer, call, shutdown } from "./harness.js";

const years = ["2024-25", "2025-26", "2026-27"];
const context = index => ({ school: "Computing School", program: "Capstone", academicYear: years[index] });
const other = index => ({ ...context(index), school: "Other School" });
const reviewNames = ["proposal", "prototype", "final"];
const actors = {};
const panels = [];
const reviews = [];
const learners = [];
let password, source, middle, final, competing;

function query(path, params) {
  return path + "?" + new URLSearchParams(params);
}

async function enrolled(index, student = 1, home = context(index)) {
  return Student.create({
    ...home, password, regNo: `CONT${student}`, name: `Continuation Student ${student}`,
    emailId: `cont${student}@vitstudent.ac.in`, isDefaultPassword: false,
  });
}

before(async () => {
  await openDb();
  password = await hashedPassword();
  await MasterData.create({
    schools: [{ name: context(0).school, code: "COMP" }, { name: other(0).school, code: "OTHER" }],
    programs: [{ school: "COMP", name: context(0).program, code: "CAP" },
      { school: "OTHER", name: other(0).program, code: "OCAP" }],
    academicYears: years.map(year => ({ year, isCurrent: year === years[2] })),
  });
  for (const name of ["admin", "coordinator", "guide", "replacement", "firstpanel", "secondpanel", "finalpanel", "outsider"]) {
    actors[name] = await Faculty.create({
      name, password, emailId: `${name}@continuation.test`, employeeId: name.toUpperCase(),
      phoneNumber: "0000000000", school: name === "outsider" ? other(0).school : context(0).school,
      role: name === "admin" ? "admin" : "faculty", isDefaultPassword: false, isProjectCoordinator: name === "coordinator",
    });
  }

  const panelEvaluators = ["firstpanel", "secondpanel", "finalpanel"];
  for (let i = 0; i < 3; i++) {
    await ProjectCoordinator.create({ ...context(i), faculty: actors.coordinator._id, isPrimary: true,
      permissions: { project_management: { enabled: true }, panel_management: { enabled: true } },
    });
    panels[i] = await Panel.create({
      ...context(i), panelName: `Year ${i + 1} Panel`, venue: `Room ${i + 1}`,
      facultyEmployeeIds: [actors[panelEvaluators[i]].employeeId],
    });
    const library = await ComponentLibrary.create({ ...context(i), components: [{ name: "Demo", category: "Testing" }] });
    reviews[i] = {
      reviewName: reviewNames[i], displayName: ["Project Proposal", "Prototype Review", "Final Review"][i],
      facultyType: "panel", order: 1, isActive: true,
      deadline: { from: new Date(Date.now() - 86_400_000), to: new Date(Date.now() + 86_400_000) },
      components: [{ componentId: library.components[0]._id, name: "Demo", maxMarks: 20 }],
    };
  }
  await MarkingSchema.create({ ...context(0), reviews: [reviews[0]] });
  learners[0] = await enrolled(0);
  learners[1] = await enrolled(1);
  learners[2] = await enrolled(2);
  source = await Project.create({
    ...context(0), name: "Longitudinal Capstone", students: [learners[0]._id, (await enrolled(0, 2, other(0)))._id],
    guideFaculty: actors.guide._id, panel: panels[0]._id, teamSize: 2, type: "software",
    titleAbstractStatus: "accepted",
  });
  competing = await Project.create({
    ...context(2), name: "Another Capstone", students: [(await enrolled(2, 3))._id],
    guideFaculty: actors.guide._id, panel: panels[2]._id, teamSize: 1, type: "software",
  });
  await startServer(5121, Object.values(actors).map(person => person.emailId));
});
after(shutdown);

async function enterMarks(actor, project, index, score, student = learners[index]) {
  return call(actor, "POST", "/faculty/marks", {
    project, student: student._id, reviewType: reviewNames[index], facultyType: "panel",
    componentMarks: [{ componentId: reviews[index].components[0].componentId, componentName: "Demo",
      marks: score, maxMarks: 20, componentTotal: score, componentMaxTotal: 20 }],
    totalMarks: score, maxTotalMarks: 20,
  });
}
function requestContinuation(actor, index, sourceProjectId, panelId, guideId) {
  return call(actor, "POST", `/${actor === "admin" ? "admin" : "coordinator"}/project-continuations`, {
    ...context(index), sourceProjectId, panelId, ...(guideId && { guideId }),
  });
}

test("continuation can be enabled with no reviews and enforces roster and panel context", async () => {
  const disabled = await call("admin", "GET", query("/admin/project-continuations", context(1)));
  assert.equal(disabled.status, 200, disabled.body.message);
  assert.equal(disabled.body.data.enabled, false);
  assert.equal((await requestContinuation("admin", 1, source._id, panels[1]._id)).status, 409);
  const schema = await call("admin", "PUT", "/admin/project-continuations/settings", {
    ...context(1), allowProjectContinuation: true,
  });
  assert.equal(schema.status, 200, schema.body.message);
  assert.equal(schema.body.data.allowProjectContinuation, true);
  assert.deepEqual(schema.body.data.reviews, []);
  const unavailable = await requestContinuation("coordinator", 1, source._id, panels[1]._id);
  assert.equal(unavailable.status, 409, unavailable.body.message);
  assert.match(unavailable.body.message, /CONT2/);
  assert.equal(await Project.countDocuments({ "continuation.fromProject": source._id }), 0);
  await enrolled(1, 2, other(1));
  assert.equal((await requestContinuation("coordinator", 1, source._id, panels[0]._id)).status, 400);
  assert.equal((await requestContinuation("coordinator", 1, source._id, panels[1]._id, actors.outsider._id)).status, 400);

  const options = await call("coordinator", "GET", query("/coordinator/project-continuations", context(1)));
  assert.equal(options.status, 200, options.body.message);
  assert.equal(options.body.data.enabled, true);
  assert.deepEqual(options.body.data.projects.map(project => project.name), [source.name]);
  assert.deepEqual(options.body.data.panels.map(panel => panel._id), [String(panels[1]._id)]);

  const both = await Promise.all([requestContinuation("coordinator", 1, source._id, panels[1]._id),
    requestContinuation("coordinator", 1, source._id, panels[1]._id)]);
  assert.deepEqual(both.map(result => result.status).sort(), [201, 409], JSON.stringify(both));
  middle = both.find(result => result.status === 201).body.data._id;
  const stored = await Project.findById(middle).lean();
  assert.equal(String(stored.guideFaculty), String(actors.guide._id));
  assert.equal(String(stored.panel), String(panels[1]._id));
  assert.equal(String(stored.continuation.previousPanel), String(panels[0]._id));
  assert.equal(String(stored.students[0]), String(learners[1]._id));
  assert.equal(stored.titleAbstractStatus, "accepted");
  assert.equal((await Project.findById(source._id)).academicYear, years[0]);
});

test("the assigned final panel can view submitted panel marks from both earlier years and submit its own", async () => {
  assert.equal((await enterMarks("firstpanel", source._id, 0, 0)).status, 201);
  const middleConfigured = await call("coordinator", "POST", "/coordinator/marking-schema", {
    ...context(1), reviews: [reviews[1]],
  });
  assert.equal(middleConfigured.status, 200, middleConfigured.body.message);
  assert.equal(middleConfigured.body.data.allowProjectContinuation, true);
  const previousMark = await enterMarks("secondpanel", middle, 1, 15);
  assert.equal(previousMark.status, 201, previousMark.body.message);
  assert.equal(previousMark.body.data.panel, String(panels[1]._id));
  const newPanel = await Panel.create({
    ...context(1), panelName: "Year 2 Replacement", facultyEmployeeIds: [actors.finalpanel.employeeId],
  });
  const reassigned = await call("coordinator", "PUT", "/coordinator/projects/reassign-panel", {
    ...context(1), projectId: middle, panelId: newPanel._id, reason: "Schedule change",
  });
  assert.equal(reassigned.status, 200, reassigned.body.message);
  await Marks.create({
    ...context(1), project: middle, student: learners[1]._id, reviewType: "Draft only",
    faculty: actors.secondpanel._id, facultyType: "panel", totalMarks: 19, maxTotalMarks: 20, isSubmitted: false,
  });
  await Marks.create({
    ...context(1), project: middle, student: learners[1]._id, reviewType: "Guide only",
    faculty: actors.guide._id, facultyType: "guide", totalMarks: 12, maxTotalMarks: 20, isSubmitted: true,
  });
  const flags = await call("admin", "POST", "/admin/marking-schema", {
    ...context(2), allowProjectContinuation: true, reviews: [{ ...reviews[2], showPreviousPanelMarks: true, bestProjectEnabled: true }],
  });
  assert.equal(flags.status, 200, flags.body.message);
  assert.equal(flags.body.data.reviews[0].showPreviousPanelMarks, true);
  await enrolled(2, 2, other(2));
  const continued = await requestContinuation("coordinator", 2, middle, panels[2]._id, actors.replacement._id);
  assert.equal(continued.status, 201, continued.body.message);
  final = continued.body.data._id;
  const stored = await Project.findById(final).lean();
  assert.equal(String(stored.guideFaculty), String(actors.replacement._id));
  const path = query(`/faculty/projects/${final}/review-options`, { facultyType: "panel", reviewType: reviewNames[2] });
  for (const denied of ["outsider", "firstpanel", "guide", "replacement"]) {
    assert.equal((await call(denied, "GET", path)).status, 403);
  }
  const data = await call("finalpanel", "GET", path);
  assert.equal(data.status, 200, data.body.message);
  assert.deepEqual(data.body.data.history.map(stage => [stage.academicYear, stage.panelName, stage.marks.map(row => [row.review, row.marks])]), [
    [years[0], panels[0].panelName, [["Project Proposal", 0]]],
    [years[1], "Year 2 Replacement", [["Prototype Review", 15]]],
  ]);
  assert.equal(data.body.data.history[1].marks[0].panel, panels[1].panelName);
  const forged = await call("outsider", "PUT", `/project/${final}`, {
    projectId: final, projectUpdates: { panelId: String(panels[2]._id) },
  });
  assert.equal(forged.status, 403);
  assert.equal((await enterMarks("finalpanel", final, 2, 18)).status, 201);
  assert.equal(await Marks.countDocuments({ project: final }), 1);
  assert.equal(await Marks.countDocuments({ project: source._id }), 1);
});

test("Best Project is rubric-scoped, unique under simultaneous selections, and included in both reports", async () => {
  const awardPath = (id, reviewType = reviewNames[2]) => query(`/faculty/projects/${id}/review-best-project`, { facultyType: "panel", reviewType });
  const disabled = await call("finalpanel", "PUT", awardPath(middle, reviewNames[1]), { selected: true });
  assert.equal(disabled.status, 403, disabled.body.message);
  assert.match(disabled.body.message, /Best Project is disabled/);
  assert.equal((await call("outsider", "PUT", awardPath(final), { selected: true })).status, 403);
  const results = await Promise.all([
    call("finalpanel", "PUT", awardPath(final), { selected: true }),
    call("finalpanel", "PUT", awardPath(competing._id), { selected: true }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [200, 409], JSON.stringify(results));
  const winner = await ReviewBestProject.findOne({ reviewType: reviewNames[2] }).lean();
  for (const [user, role] of [["admin", "admin"], ["coordinator", "coordinator"]]) {
    const result = await call(user, "GET", query(`/${role}/reports`, { ...context(2), type: "best-projects" }));
    assert.equal(result.status, 200, result.body.message);
    assert.equal(result.body.data.length, 1);
    assert.equal(result.body.data[0].Review, "Final Review");
    assert.equal(result.body.data[0].Project, String(winner.project) === final ? source.name : competing.name);
  }

  await call("finalpanel", "PUT", awardPath(winner.project), { selected: false });
  assert.equal(await ReviewBestProject.countDocuments(), 0);
  assert.equal((await call("finalpanel", "PUT", awardPath(final), { selected: true })).status, 200);
});

test("disabling the history switch does not disclose earlier-year marks", async () => {
  const schema = await MarkingSchema.findOne(context(2));
  const previous = schema.reviews[0].toObject();
  const updated = await call("admin", "POST", "/admin/marking-schema", {
    ...context(2), reviews: [{ ...previous, showPreviousPanelMarks: false }],
  });
  assert.equal(updated.status, 200, updated.body.message);
  const path = query(`/faculty/projects/${final}/review-options`, { facultyType: "panel", reviewType: reviewNames[2] });
  assert.equal((await call("finalpanel", "GET", path)).body.data.history, null);
});

test("bulk continuation previews and imports independently with the same checks as the single form", async () => {
  const createSource = async (number, name, targetEnrollment = true) => {
    const student = await enrolled(0, number);
    if (targetEnrollment) await enrolled(2, number);
    return Project.create({ ...context(0), name, students: [student._id], guideFaculty: actors.guide._id,
      panel: panels[0]._id, teamSize: 1, type: "software" });
  };
  const first = await createSource(11, "Excel Project One");
  const second = await createSource(12, "Excel Project Two");
  const missing = await createSource(13, "Missing Enrolment", false);
  const capacity = await createSource(14, "Over Capacity");
  const oneSeat = await Panel.create({
    ...context(2), panelName: "Single-seat Panel", maxProjects: 1, facultyEmployeeIds: [actors.finalpanel.employeeId],
  });
  const rows = [
    { rowNumber: 2, projectName: " excel project one ", sourceAcademicYear: years[0], panel: "Single-seat Panel" },
    { rowNumber: 4, sourceProjectId: String(first._id), panelId: String(oneSeat._id) },
    { rowNumber: 5, sourceProjectId: String(capacity._id), panel: "Single-seat Panel" },
    { rowNumber: 6, projectName: second.name, panel: String(panels[2]._id), guideEmployeeId: "replacement" },
    { rowNumber: 8, projectName: missing.name, panel: panels[2].panelName },
    { rowNumber: 9, projectName: capacity.name, panelId: String(panels[0]._id) },
    { rowNumber: 10, projectName: capacity.name, panel: panels[2].panelName, guideEmployeeId: "OUTSIDER" },
  ];
  const coordinatorPath = "/coordinator/project-continuations/import";
  const inputs = { ...context(2), rows };
  assert.equal((await call("outsider", "POST", coordinatorPath, inputs)).status, 403);
  assert.equal((await call("coordinator", "POST", coordinatorPath, { ...inputs, rows: [] })).status, 400);

  const preview = await call("coordinator", "POST", coordinatorPath, inputs);
  assert.equal(preview.status, 200, preview.body.message);
  assert.deepEqual(preview.body.data.map(row => [row.rowNumber, row.status]), [
    [2, "ready"], [4, "error"], [5, "error"], [6, "ready"], [8, "error"], [9, "error"], [10, "error"],
  ]);
  assert.match(preview.body.data[1].message, /already listed/);
  assert.match(preview.body.data[2].message, /project limit/);
  assert.match(preview.body.data[4].message, /CONT13/);
  assert.match(preview.body.data[5].message, /target-year panel/);
  assert.match(preview.body.data[6].message, /No active guide/);
  const links = { "continuation.fromProject": { $in: [first._id, second._id, capacity._id, missing._id] } };
  assert.equal(await Project.countDocuments(links), 0);

  const verifiedRows = preview.body.data.filter(row => row.status === "ready").map(row => ({ ...row.assignment, rowNumber: row.rowNumber }));
  const imported = await call("admin", "POST", "/admin/project-continuations/import", {
    ...context(2), preview: false, rows: [...verifiedRows, rows[4]],
  });
  assert.equal(imported.status, 200, imported.body.message);
  assert.deepEqual(imported.body.data.map(row => row.status), ["continued", "continued", "error"]);
  const stored = await Project.find(links).sort({ name: 1 });
  assert.deepEqual(stored.map(project => [project.name, String(project.panel), String(project.guideFaculty)]), [
    [first.name, String(oneSeat._id), String(actors.guide._id)],
    [second.name, String(panels[2]._id), String(actors.replacement._id)],
  ]);

  const retry = await call("coordinator", "POST", coordinatorPath, { ...context(2), rows: verifiedRows, preview: false });
  assert.ok(retry.body.data.every(row => row.status === "error" && /already has a continuation/.test(row.message)));
  assert.equal(await Project.countDocuments(links), 2);
});
