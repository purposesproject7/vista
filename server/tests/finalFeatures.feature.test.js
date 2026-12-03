import assert from "node:assert/strict";
import { createServer } from "node:net";
import { after, before, test } from "node:test";
import Faculty from "../models/facultySchema.js";
import Marks from "../models/marksSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import MasterData from "../models/masterDataSchema.js";
import Panel from "../models/panelSchema.js";
import ProgramConfig from "../models/programConfigSchema.js";
import Project from "../models/projectSchema.js";
import ReviewReminder from "../models/reviewReminderSchema.js";
import Student from "../models/studentSchema.js";
import { sendDueReviewReminders } from "../services/reviewReminderService.js";
import { openDb, hashedPassword, startServer, call, shutdown } from "./harness.js";

const context = { academicYear: "2099-2100", school: "Test School", program: "Computing" };
const date = new Date("2099-09-01T00:00:00.000Z");
const start = new Date("2099-09-01T08:00:00.000Z");
const panelStart = new Date("2099-09-01T09:00:00.000Z");
const end = new Date("2099-09-02T08:00:00.000Z");
const params = new URLSearchParams({ ...context, school: "TEST", program: "COMP", review: "review_1" });
const sent = [];
let smtp;
let smtpSettings;
let team;
let otherTeam;
let student;
let members;
let departments;
let rejectMail = false;

function mailbox() {
  return createServer(socket => {
    let buffer = "";
    let message = null;
    socket.write("220 localhost SMTP\r\n");
    socket.on("data", chunk => {
      buffer += chunk.toString();
      for (let endOfLine = buffer.indexOf("\r\n"); endOfLine !== -1; endOfLine = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, endOfLine);
        buffer = buffer.slice(endOfLine + 2);
        if (message !== null) {
          if (line === ".") {
            sent.push(message.join("\n"));
            message = null;
            socket.write("250 accepted\r\n");
          } else {
            message.push(line);
          }
        } else if (/^EHLO/.test(line)) {
          socket.write("250 localhost\r\n");
        } else if (/^RCPT TO:/.test(line) && rejectMail) {
          socket.write("450 test rejection\r\n");
        } else if (line === "DATA") {
          message = [];
          socket.write("354 end with dot\r\n");
        } else if (line === "QUIT") {
          socket.end("221 bye\r\n");
        } else {
          socket.write("250 ok\r\n");
        }
      }
    });
  });
}

before(async () => {
  await openDb();
  smtp = mailbox();
  await new Promise((resolve, reject) => smtp.once("error", reject).listen(0, "127.0.0.1", resolve));
  smtpSettings = {
    EMAIL_FROM: "VISTA Test <sender@vista.test>",
    EMAIL_USER: "",
    EMAIL_PASS: "",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.address().port),
    SMTP_SECURE: "false",
    SMTP_REQUIRE_TLS: "false",
    REVIEW_REMINDERS_ENABLED: "false",
  };
  const password = await hashedPassword();
  const master = await MasterData.create({
    schools: [{ name: context.school, code: "TEST" }, { name: "Other School", code: "OTHER" }],
    programs: [
      { name: context.program, code: "COMP", school: "TEST" },
      { name: "Another Programme", code: "ANOTHER", school: "TEST" },
      { name: context.program, code: "COMP", school: "OTHER" },
    ],
    academicYears: [{ year: context.academicYear }, { year: "2098-2099" }],
  });
  departments = master.programs;
  const accounts = await Faculty.create(
    ["admin", "guide", "panel", "otherpanel", "inactive"].map(name => ({
      name, emailId: `${name}@vista.test`, employeeId: name.toUpperCase(), password,
      phoneNumber: "9000000000", school: context.school, role: name === "admin" ? "admin" : "faculty",
      isActive: name !== "inactive",
      isDefaultPassword: false,
    }))
  );
  members = Object.fromEntries(accounts.map(account => [account.name, account]));

  const [regular, override] = await Panel.create([
    { ...context, panelName: "Regular", dateTime: start, members: [{ faculty: members.otherpanel._id }] },
    { ...context, panelName: "Review panel", dateTime: panelStart, venue: "Lab 12",
      members: [{ faculty: members.panel._id }], facultyEmployeeIds: ["PANEL", "INACTIVE"] },
  ]);
  await MarkingSchema.create({ ...context, reviews: [{
    reviewName: "review_1", displayName: "Proposal Review", facultyType: "both", order: 1,
    deadline: { from: start, to: end }, pptRequired: true,
  }] });
  await ProgramConfig.create({ ...context, requireTitleAbstractApproval: true });
  async function makeTeam(name, school, no, titleAbstractStatus, isApproved) {
    const member = await Student.create({
      ...context, school, name, regNo: no, password, emailId: `${no}@vista.test`,
    });
    const project = await Project.create({
      ...context, school, name, students: [member._id], guideFaculty: members.guide._id,
      type: "software", teamSize: 1, titleAbstractStatus,
      ...(school === context.school && {
        panel: regular._id,
        reviewPanels: [{ reviewType: "Review I", panel: override._id }],
        pptApprovals: [{ reviewType: "review_1", isApproved }],
      }),
    });
    return [project, member];
  }
  [team, student] = await makeTeam("Ready project", context.school, "F1", "accepted", true);
  await makeTeam("PPT blocked", context.school, "F2", "accepted", false);
  await makeTeam("Title blocked", context.school, "F3", "pending_review", true);
  [otherTeam] = await makeTeam("Other school project", "Other School", "F4", "accepted", true);
  await Marks.create({
    ...context, project: team._id, student: student._id, faculty: members.guide._id,
    reviewType: "Review I", facultyType: "guide", isSubmitted: true, totalMarks: 0, maxTotalMarks: 20,
  });
  await Marks.create({
    ...context, project: team._id, student: student._id, faculty: members.panel._id,
    reviewType: "review_1", facultyType: "panel", isSubmitted: false, totalMarks: 15, maxTotalMarks: 20,
  });
  await startServer(5098, ["admin@vista.test", "guide@vista.test"], smtpSettings);
});

after(async () => {
  await shutdown();
  if (smtp?.listening) await new Promise(resolve => smtp.close(resolve));
});

test("Best Project is opt-in, scoped to a department and year, and can be cleared", async () => {
  const path = department => `/admin/departments/${department._id}/best-project?academicYear=${context.academicYear}`;
  const own = path(departments[0]);
  const initial = await call("admin", "GET", own);
  assert.equal(initial.status, 200, initial.body.message);
  assert.equal(initial.body.data.enabled, false);
  assert.equal(initial.body.data.projects.length, 3);
  assert.equal((await call("guide", "GET", own)).status, 403);
  assert.equal((await call("admin", "GET", path(departments[2]))).status, 403);
  assert.equal((await call("admin", "PUT", own, { project: otherTeam._id, enabled: true })).status, 400);
  assert.equal((await call("admin", "PUT", path(departments[1]), { project: team._id, enabled: true })).status, 400);
  assert.equal((await call("admin", "PUT", own, { project: team._id, enabled: "true" })).status, 400);

  const saved = await call("admin", "PUT", own, { project: team._id, enabled: true });
  assert.equal(saved.status, 200, saved.body.message);
  const current = (await call("admin", "GET", own)).body.data;
  assert.equal(current.enabled, true);
  assert.equal(current.project, String(team._id));
  assert.equal((await Project.findById(team._id).lean()).bestProject, false);
  const projects = (await call("admin", "GET", "/admin/projects")).body.data;
  assert.deepEqual(projects.filter(project => project.bestProject).map(project => project._id), [String(team._id)]);
  assert.equal((await call("admin", "PATCH", `/admin/projects/${otherTeam._id}/best-project`, { bestProject: true })).status, 403);
  const prior = (await call("admin", "GET", own.replace(context.academicYear, "2098-2099"))).body.data;
  assert.equal(prior.enabled, false);
  assert.equal(prior.projects.length, 0);

  const disabled = await call("admin", "PUT", own, { enabled: false, project: team._id });
  assert.deepEqual(disabled.body.data, { enabled: false, project: null });
  const endpoint = `/admin/projects/${team._id}/best-project`;
  assert.equal((await call("admin", "PATCH", endpoint, { bestProject: true })).body.data.bestProject, true);
  assert.equal((await call("admin", "GET", own)).body.data.project, String(team._id));
  assert.equal((await call("admin", "PATCH", endpoint, { bestProject: false })).body.data.bestProject, false);
  assert.equal((await call("admin", "GET", own)).body.data.project, null);
});

test("Marks Status counts submitted zeroes, pending drafts and approvals per evaluator", async () => {
  const path = `/admin/marks-status?${params}`;
  const status = await call("admin", "GET", path);
  assert.equal(status.status, 200, status.body.message);
  assert.equal((await call("guide", "GET", path)).status, 403);
  assert.deepEqual(status.body.reviews, [{ reviewName: "review_1", displayName: "Proposal Review" }]);
  assert.deepEqual(status.body.data.map(row => [
    row.faculty.name, row.submitted, row.pending, row.blocked,
  ]), [["guide", 1, 1, 1], ["panel", 0, 1, 2]]);
  assert.deepEqual(status.body.data[1].teams.filter(team => team.blocker).map(team => team.blocker).sort(),
    ["PPT approval pending", "Title and abstract approval pending"]);
});

test("Marks alert rechecks the selected faculty and reports a rejected SMTP message", async () => {
  const path = faculty => `/admin/marks-status/${faculty._id}/alert?${params}`;
  assert.equal((await call("admin", "POST", path(members.otherpanel), {})).status, 409);

  rejectMail = true;
  try {
    assert.equal((await call("admin", "POST", path(members.panel), {})).status, 502);
  } finally {
    rejectMail = false;
  }
  const beforeSend = sent.length;
  const alert = await call("admin", "POST", path(members.panel), {});
  assert.equal(alert.status, 200, alert.body.message);
  assert.equal(sent.length, beforeSend + 1);
  assert.match(sent.at(-1), /To: panel@vista\.test/);
  assert.match(sent.at(-1), /Subject: Marks pending for Proposal Review/);
  assert.doesNotMatch(sent.at(-1), /Title blocked|PPT blocked/);
  await Marks.updateOne({ project: team._id, faculty: members.panel._id }, { $set: { isSubmitted: true } });
  assert.equal((await call("admin", "POST", path(members.panel), {})).status, 409);
});

test("Review reminders use actual assignments, retry SMTP failures, and deduplicate concurrent runs", async () => {
  const savedEnv = Object.fromEntries(Object.keys(smtpSettings).map(key => [key, process.env[key]]));
  Object.assign(process.env, smtpSettings);
  try {
    assert.equal(await sendDueReviewReminders(date, 60), 0);
    rejectMail = true;
    assert.equal(await sendDueReviewReminders(date), 0);
    rejectMail = false;
    await ReviewReminder.updateMany({}, { $set: { leaseUntil: new Date(0) } });

    const first = sent.length;
    const results = await Promise.all([sendDueReviewReminders(date), sendDueReviewReminders(date)]);
    assert.equal(results[0] + results[1], 2);
    assert.equal(await sendDueReviewReminders(date), 0);
    const reminders = sent.slice(first);
    assert.equal(reminders.length, 2);
    assert.ok(reminders.every(message => /Subject: Upcoming review: Proposal Review/.test(message)));
    assert.match(reminders.find(message => /To: panel@vista\.test/.test(message)), /Lab 12/);
    assert.ok(reminders.every(message => !/Title blocked|To: (otherpanel|inactive)@/.test(message)));
  } finally {
    rejectMail = false;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
