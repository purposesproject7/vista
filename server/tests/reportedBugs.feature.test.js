import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import * as XLSX from "xlsx";
import Faculty from "../models/facultySchema.js";
import Marks from "../models/marksSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import MasterData from "../models/masterDataSchema.js";
import Panel from "../models/panelSchema.js";
import Project from "../models/projectSchema.js";
import ProjectCoordinator from "../models/projectCoordinatorSchema.js";
import Student from "../models/studentSchema.js";
import { openDb, hashedPassword, startServer, call, shutdown } from "./harness.js";

const context = { school: "Computing School", program: "IDP", academicYear: "Fall Semester 2099-2100" };
const otherContext = { ...context, program: "Computer Science" };
const noReviewContext = { ...context, program: "Unconfigured Programme" };
const accounts = {};
let students, pendingPanel, alternatePanel, gradedTeam;
const review = (reviewName, facultyType, order) => ({
  reviewName, displayName: `Review ${order}`, facultyType, order, isActive: true,
  deadline: { from: new Date("2099-08-01"), to: new Date("2099-09-01") },
});

before(async () => {
  await openDb();
  const password = await hashedPassword();
  await MasterData.create({
    schools: [{ name: context.school, code: "SCOPE" }, { name: "Other School", code: "OTHER" }],
    programs: [
      { name: context.program, code: "IDP", school: "SCOPE" },
      { name: otherContext.program, code: "CSE", school: "SCOPE" },
      { name: noReviewContext.program, code: "NOREVIEW", school: "SCOPE" },
      { name: context.program, code: "IDP", school: "OTHER" },
    ],
    academicYears: [{ year: context.academicYear, isCurrent: true }],
  });
  for (const name of ["admin", "coordinator", "guide", "panelist", "panelist2"]) {
    accounts[name] = await Faculty.create({
      name, emailId: `${name}@reportbugs.test`, employeeId: name.toUpperCase(), password,
      phoneNumber: "9000000000", school: context.school, role: name === "admin" ? "admin" : "faculty",
      isProjectCoordinator: name === "coordinator", isDefaultPassword: false,
    });
  }
  await ProjectCoordinator.create({ ...context, faculty: accounts.coordinator._id, isPrimary: true });
  [pendingPanel, alternatePanel] = await Panel.create([
    {
      ...context, panelName: "Panel 2",
      facultyEmployeeIds: [accounts.panelist.employeeId],
      members: [{ faculty: accounts.panelist._id }, { faculty: accounts.panelist2._id }],
      specializations: ["Data Science", "Systems"],
    },
    { ...context, panelName: "Review Panel", facultyEmployeeIds: [accounts.panelist2.employeeId] },
    { ...context, panelName: "Empty Panel" },
  ]);
  students = await Student.create(Array.from({ length: 20 }, (_, index) => ({
    ...(index === 18 ? otherContext : context),
    name: `Student ${index + 1}`, regNo: `BUG${String(index + 1).padStart(2, "0")}`,
    emailId: `student${index + 1}@vitstudent.ac.in`, password, isDefaultPassword: false,
  })));
  const guideTeam = (name, members, overrides = {}) => Project.create({
    ...context, name, students: members.map(student => student._id), guideFaculty: accounts.guide._id,
    type: "software", teamSize: members.length, ...overrides,
  });
  let offset = 0;
  for (const [i, size] of [3, 3, 3, 2, 2, 2, 2].entries()) {
    await guideTeam(`IDP team ${i + 1}`, students.slice(offset, offset + size), { panel: pendingPanel._id });
    offset += size;
  }
  gradedTeam = await guideTeam("Mixed-programme IDP team", students.slice(17, 19), {
    panel: pendingPanel._id,
    reviewPanels: [{ reviewType: "Review II", panel: alternatePanel._id }],
  });
  const unconfiguredStudent = await Student.create({
    ...noReviewContext, name: "Unconfigured Student", regNo: "BUG-NR",
    emailId: "bug-nr@vitstudent.ac.in", password,
  });
  await guideTeam("Team without a rubric", [unconfiguredStudent], noReviewContext);
  await MarkingSchema.create([
    { ...context, reviews: [review("review_1_4410", "guide", 1), review("review_2_8420", "both", 2)] },
    { ...otherContext, reviews: [review("home_rubric", "guide", 1)] },
  ]);
  await Marks.create([
    { ...context, student: students[17]._id, project: gradedTeam._id, reviewType: "Review I",
      faculty: accounts.guide._id, facultyType: "guide", totalMarks: 0, maxTotalMarks: 20, isSubmitted: true },
    { ...context, student: students[17]._id, project: gradedTeam._id, reviewType: "Review II",
      faculty: accounts.panelist2._id, facultyType: "panel", totalMarks: 16.5, maxTotalMarks: 20, isSubmitted: true },
    { ...context, student: students[18]._id, project: gradedTeam._id, reviewType: "review_2_8420",
      faculty: accounts.panelist2._id, facultyType: "panel", totalMarks: 19, maxTotalMarks: 20, isSubmitted: false },
  ]);
  await startServer(5109, [...Object.values(accounts).map(account => account.emailId), students[0].emailId]);
});
after(shutdown);

async function coordinatorReport(type, filters = {}) {
  const params = new URLSearchParams({ ...context, ...filters, type });
  const response = await call("coordinator", "GET", `/coordinator/reports?${params}`);
  assert.equal(response.status, 200, response.body.message);
  return response.body.data;
}

function readExcelRows(rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), "Report");
  const downloaded = XLSX.read(XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
  return XLSX.utils.sheet_to_json(downloaded.Sheets.Report);
}

test("master report exports numeric submitted scores even without student mark references", async () => {
  const data = await coordinatorReport("master-report");
  const rows = readExcelRows(data.students);
  const graded = rows.find(row => row.regNo === students[17].regNo);
  assert.equal(graded.guideMarks, 0);
  assert.equal(graded.panelMarks, 16.5);
  assert.equal(rows.find(row => row.regNo === students[0].regNo).panelMarks, undefined);
  assert.ok(!rows.some(row => Object.hasOwn(row, "password")));
  assert.equal(data.marks.length, 2);
  const params = new URLSearchParams({ ...otherContext, type: "master-report" });
  const other = await call("admin", "GET", `/admin/reports?${params}`);
  assert.equal(other.status, 200);
  assert.equal(other.body.data.students[0].panelMarks, null);
});

test("master panel totals average distinct evaluators per review before summing review scores", async () => {
  const extra = await Marks.create([
    { ...context, student: students[17]._id, project: gradedTeam._id, reviewType: "review_2_8420",
      faculty: accounts.panelist2._id, facultyType: "panel", totalMarks: 18.5, maxTotalMarks: 20,
      isSubmitted: true, submittedAt: new Date() },
    { ...context, student: students[17]._id, project: gradedTeam._id, reviewType: "review_2_8420",
      faculty: accounts.panelist._id, facultyType: "panel", totalMarks: 13.5, maxTotalMarks: 20, isSubmitted: true },
    { ...context, student: students[17]._id, project: gradedTeam._id, reviewType: "Archived review",
      faculty: accounts.panelist._id, facultyType: "panel", totalMarks: 8, maxTotalMarks: 20, isSubmitted: true },
  ]);
  try {
    const data = await coordinatorReport("master-report");
    assert.equal(data.students.find(row => row.regNo === students[17].regNo).panelMarks, 24);
    assert.ok(data.marks.some(mark => mark.reviewType === "Review II"), "detailed mark records keep their stored review IDs");
  } finally {
    await Marks.deleteMany({ _id: { $in: extra.map(mark => mark._id) } });
  }
});

test("master panels export both roster formats, employee IDs and configured specializations", async () => {
  const data = await coordinatorReport("master-report");
  const rows = readExcelRows(data.panels);
  const panel = rows.find(row => row.panelName === "Panel 2");
  assert.equal(panel.facultyEmployeeIds, "PANELIST, PANELIST2");
  assert.equal(panel.members, "panelist (PANELIST), panelist2 (PANELIST2)");
  assert.equal(panel.specializations, "Data Science, Systems");

  const employeeOnly = rows.find(row => row.panelName === "Review Panel");
  assert.equal(employeeOnly.facultyEmployeeIds, "PANELIST2");
  assert.equal(employeeOnly.members, "panelist2 (PANELIST2)");
  const empty = rows.find(row => row.panelName === "Empty Panel");
  assert.equal(empty.members, "");
  assert.equal(empty.specializations, "");
});

test("panel status separates 34 outstanding submissions from 17 students, with review overrides", async () => {
  const panels = await coordinatorReport("panel-marks-entry");
  const { totalProjects, totalStudents, panelMemberCount, projectReviewAssignments, studentReviewAssignments,
    expectedProjectEvaluations, expectedSubmissions, marksSubmitted, pending, studentsWithPendingMarks } =
    panels.find(row => row.panelName === "Panel 2");
  assert.deepEqual(
    { totalProjects, totalStudents, panelMemberCount, projectReviewAssignments, studentReviewAssignments,
      expectedProjectEvaluations, expectedSubmissions, marksSubmitted, pending, studentsWithPendingMarks },
    { totalProjects: 7, totalStudents: 17, panelMemberCount: 2, projectReviewAssignments: 7, studentReviewAssignments: 17,
      expectedProjectEvaluations: 14, expectedSubmissions: 34, marksSubmitted: 0, pending: 34, studentsWithPendingMarks: 17 },
  );
  const selected = await coordinatorReport("panel-marks-entry", { panelId: alternatePanel._id });
  assert.equal(selected.length, 1);
  const [replacement] = readExcelRows(selected);
  assert.equal(replacement.panelName, "Review Panel");
  assert.equal(replacement.expectedProjectEvaluations, 1);
  assert.equal(replacement.expectedSubmissions, 2);
  assert.equal(replacement.marksSubmitted, 1);
  assert.equal(replacement.pending, 1);
  assert.equal(replacement.studentsWithPendingMarks, 1);

  const empty = panels.find(row => row.panelName === "Empty Panel");
  assert.equal(empty.status, "No assignments");
  assert.equal(empty.expectedSubmissions, 0);
});

test("comprehensive marks shows configured review types for students with no submitted marks", async () => {
  const rows = readExcelRows(await coordinatorReport("comprehensive-marks"));
  const pending = rows.filter(row => row.regNo === students[0].regNo);
  assert.deepEqual(pending.map(row => [row.reviewType, row.guideMarks, row.panelMarks]), [
    ["review_1_4410", "Pending", "N/A"],
    ["review_2_8420", "Pending", "Pending"],
  ]);
  const graded = rows.filter(row => row.regNo === students[17].regNo);
  assert.equal(graded.find(row => row.reviewType === "review_1_4410").guideMarks, 0);
  const replacement = graded.find(row => row.reviewType === "review_2_8420");
  assert.equal(replacement.panelMarks, 16.5);
  assert.equal(replacement.panelName, "Review Panel");
  assert.equal(rows.find(row => row.regNo === students[19].regNo).projectTitle, "Not Assigned");

  const params = new URLSearchParams({ ...otherContext, type: "comprehensive-marks" });
  const other = await call("admin", "GET", `/admin/reports?${params}`);
  assert.equal(other.status, 200, other.body.message);
  const mixedMember = other.body.data.filter(row => row.regNo === students[18].regNo);
  assert.deepEqual(mixedMember.map(row => row.reviewType), ["review_1_4410", "review_2_8420"]);
  assert.equal(mixedMember[1].panelMarks, "Pending", "draft marks must not count as submissions");
});

test("guided teams return student names and registration numbers with and without configured reviews", async () => {
  for (const [selected, teamName, expected] of [
    [context, "IDP team 1", students.slice(0, 3).map(({ name, regNo }) => [name, regNo])],
    [noReviewContext, "Team without a rubric", [["Unconfigured Student", "BUG-NR"]]],
  ]) {
    const params = new URLSearchParams(selected);
    const response = await call("guide", "GET", `/faculty/projects?${params}`);
    assert.equal(response.status, 200, response.body.message);
    const team = response.body.data.guideProjects.find(project => project.name === teamName);
    assert.deepEqual(team.students.map(({ name, regNo }) => [name, regNo]), expected);
  }
});
