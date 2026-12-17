import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { openDb, hashedPassword, startServer, call, shutdown, SUDO_ID } from "./harness.js";
import Faculty from "../models/facultySchema.js";
import MarkingSchema from "../models/markingSchema.js";
import MasterData from "../models/masterDataSchema.js";
import Panel from "../models/panelSchema.js";
import Project from "../models/projectSchema.js";
import ProjectCoordinator from "../models/projectCoordinatorSchema.js";
import Student from "../models/studentSchema.js";

const fall = { school: "School of Computing", program: "M.Tech Software Engineering", academicYear: "Fall Semester 2026-27" };
const winter = { ...fall, academicYear: "Winter Semester 26-27" };
const spring = { ...fall, academicYear: "Spring Semester 26-27" };
let guide, password, fallProject, winterProject, winterPanel;

const studentRow = regNo => ({ regNo, name: regNo, emailId: `${regNo.toLowerCase()}@vitstudent.ac.in` });
const enrol = (regNo, context) => Student.create({ ...studentRow(regNo), ...context, password });
const projectRow = (name, students, context = {}) => ({
  name, students, guideFacultyEmpId: guide.employeeId, type: "software", specialization: "General", ...context,
});

before(async () => {
  await openDb();
  password = await hashedPassword();
  await MasterData.create({
    schools: [{ name: fall.school, code: "COMP" }],
    programs: [{ name: fall.program, code: "MTECH-SE", school: "COMP" }],
    academicYears: [fall, winter, spring].map(({ academicYear }) => ({ year: academicYear, isCurrent: academicYear === fall.academicYear })),
  });
  const person = name => ({
    name, employeeId: name.toUpperCase(), emailId: `${name}@term-upload.test`, phoneNumber: "0000000000",
    password, isDefaultPassword: false, school: fall.school, program: [fall.program],
  });
  const admin = await Faculty.create({ ...person("admin"), employeeId: SUDO_ID, role: "admin" });
  const coordinator = await Faculty.create({ ...person("coordinator"), isProjectCoordinator: true });
  guide = await Faculty.create(person("guide"));
  for (const context of [fall, winter]) {
    await ProjectCoordinator.create({
      ...context, faculty: coordinator._id, isPrimary: true,
      permissions: { project_management: { enabled: true }, student_management: { enabled: true }, panel_management: { enabled: true } },
    });
    await MarkingSchema.create({ ...context, reviews: [] });
  }
  const fallStudent = await enrol("TERM01", fall);
  await enrol("TERM01", winter);
  await enrol("FALLONLY", fall);
  fallProject = await Project.create({
    ...fall, name: "Shared Project Title", students: [fallStudent._id], guideFaculty: guide._id, teamSize: 1,
  });
  winterPanel = await Panel.create({ ...winter, panelName: "Review Panel", facultyEmployeeIds: [guide.employeeId] });
  await Panel.create({ ...fall, panelName: "Review Panel", facultyEmployeeIds: [guide.employeeId] });
  await startServer(5132, [admin.emailId, coordinator.emailId]);
});

after(shutdown);

test("the coordinator workbook chooses Winter from legacy row context and ignores the Fall assignment", async () => {
  const result = await call("coordinator", "POST", "/coordinator/projects/bulk", {
    projects: [
      projectRow(fallProject.name, ["TERM01"], { school: "COMP", department: "MTECH-SE", academicYear: winter.academicYear }),
      projectRow("Missing Winter Enrolment", ["FALLONLY"], winter),
    ],
  });
  assert.equal(result.status, 200, result.body.message);
  assert.equal(result.body.data.created, 1);
  assert.equal(result.body.data.failed, 1);
  assert.match(result.body.data.errors[0].error, /FALLONLY.*Winter Semester 26-27/);

  winterProject = await Project.findById(result.body.data.projects[0]._id);
  const member = await Student.findById(winterProject.students[0]);
  assert.equal(winterProject.academicYear, winter.academicYear);
  assert.equal(member.academicYear, winter.academicYear);
  assert.notEqual(String(member._id), String(fallProject.students[0]));

  const duplicate = await call("coordinator", "POST", "/coordinator/projects/bulk", {
    ...winter, projects: [projectRow("Duplicate Winter Assignment", ["TERM01"])],
  });
  assert.equal(duplicate.status, 200, duplicate.body.message);
  assert.match(duplicate.body.data.errors[0].error, /already assigned to project 'Shared Project Title'/);
});

test("missing, mixed and unassigned upload terms cannot fall back to the primary term", async () => {
  const path = "/coordinator/projects/bulk";
  const row = projectRow("Wrong Term Project", ["FALLONLY"]);
  assert.equal((await call("coordinator", "POST", path, { projects: [row] })).status, 400);
  assert.equal((await call("coordinator", "POST", path, { ...winter, projects: [{ ...row, ...fall }] })).status, 400);
  assert.equal((await call("coordinator", "POST", path, { projects: [{ ...row, ...spring }] })).status, 403);
  assert.equal(await Project.countDocuments({ name: row.name }), 0);
});

test("coordinator and admin student uploads preserve each term's own enrolment and project", async () => {
  for (const role of ["coordinator", "admin"]) {
    const regNo = `ROSTER-${role.toUpperCase()}`;
    const prior = await enrol(regNo, fall);
    const path = `/${role}/student/bulk`;
    const row = { ...studentRow(regNo), guideEmpId: guide.employeeId, name: "Winter roster entry" };
    const result = await call(role, "POST", path, role === "coordinator"
      ? { students: [{ ...row, ...winter }] }
      : { ...winter, students: [row] });
    assert.equal(result.status, 200, result.body.message);
    assert.equal(result.body.data.created, 1, JSON.stringify(result.body.data));

    const next = await Student.findOne({ ...winter, regNo });
    assert.equal(next.name, row.name);
    assert.equal((await Student.findById(prior._id)).name, regNo);
    assert.ok(await Project.exists({ ...winter, students: next._id }));
    assert.equal(await Project.countDocuments({ ...fall, students: prior._id }), 0);
  }
});

test("admin bulk creation, coordinator single creation and team edits use the requested term", async () => {
  const [fallStudent, winterStudent] = [await enrol("ADMINTERM", fall), await enrol("ADMINTERM", winter)];
  await Project.create({
    ...fall, name: "Admin Fall Project", students: [fallStudent._id], guideFaculty: guide._id, teamSize: 1,
  });
  const created = await call("admin", "POST", "/admin/projects/bulk", {
    projects: [projectRow("Admin Winter Project", ["ADMINTERM"], winter)],
  });
  assert.equal(created.body.data.created, 1, JSON.stringify(created.body));
  assert.deepEqual(created.body.data.projects[0].students, [String(winterStudent._id)]);

  await enrol("SINGLETERM", fall);
  const singleStudent = await enrol("SINGLETERM", winter);
  const single = await call("coordinator", "POST", "/coordinator/projects", {
    ...projectRow("Single Winter Project", ["SINGLETERM"]), school: "COMP", department: "MTECH-SE", academicYear: winter.academicYear,
  });
  assert.equal(single.status, 201, single.body.message);
  assert.deepEqual(single.body.data.students, [String(singleStudent._id)]);

  await enrol("EDITTERM", fall);
  const editStudent = await enrol("EDITTERM", winter);
  const editPath = `/coordinator/projects/${winterProject._id}?` + new URLSearchParams(winter);
  const edit = await call("coordinator", "PUT", editPath, { addStudents: ["EDITTERM"] });
  assert.equal(edit.status, 200, edit.body.message);
  assert.ok(edit.body.data.students.includes(String(editStudent._id)));
  const missing = await call("coordinator", "PUT", editPath, { addStudents: ["FALLONLY"] });
  assert.equal(missing.status, 400, missing.body.message);
  assert.match(missing.body.message, /FALLONLY.*Winter Semester 26-27/);
});

test("panel workbooks resolve matching project titles and student registrations within Winter", async () => {
  const result = await call("admin", "POST", "/admin/panels/bulk-assign", {
    ...winter, assignments: [{ ProjectTitle: fallProject.name, PanelName: winterPanel.panelName }],
  });
  assert.equal(result.body.data.assignedCount, 1, JSON.stringify(result.body));
  assert.equal(String((await Project.findById(winterProject._id)).panel), String(winterPanel._id));
  assert.equal((await Project.findById(fallProject._id)).panel, null);

  const resolved = await call("coordinator", "POST", "/coordinator/panels/bulk-assign", {
    ...winter, assignments: [{ StudentRegNo: "SINGLETERM", PanelName: winterPanel.panelName }],
  });
  assert.equal(resolved.body.data.assignedCount, 1, JSON.stringify(resolved.body));
  assert.ok(await Project.exists({ ...winter, name: "Single Winter Project", panel: winterPanel._id }));
  assert.equal((await Project.findById(fallProject._id)).panel, null);
});

test("the shared project upload endpoint uses the requested term", async () => {
  const prior = await enrol("SHAREDTERM", fall);
  const next = await enrol("SHAREDTERM", winter);
  await Project.create({
    ...fall, name: "Shared Upload Fall", students: [prior._id], guideFaculty: guide._id, teamSize: 1,
  });
  const result = await call("admin", "POST", "/project/bulk", {
    ...winter, guideFacultyEmpId: guide.employeeId, projects: [{ name: "Shared Upload Winter", students: ["SHAREDTERM"] }],
  });
  assert.equal(result.status, 201, result.body.message);
  assert.equal(result.body.data.created, 1, JSON.stringify(result.body));
  assert.deepEqual(result.body.data.projects[0].students, [String(next._id)]);
});
