import assert from "node:assert/strict";
import { test } from "node:test";
import * as XLSX from "xlsx";
import { projectUploadFields } from "../src/shared/utils/projectUpload.js";

test("project uploads convert numeric Excel cells and preserve text IDs with leading zeros", () => {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["name", "guideFacultyEmpId", "teamMembers", "specialization", "type"],
    [" Numeric ID ", 52283, " STUDENT1, STUDENT2, ", 2026, " hardware "],
    ["Text ID", "00528", 1001, "", ""],
  ]), "Projects");
  const readBack = XLSX.read(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }));
  const [numeric, leadingZero] = XLSX.utils.sheet_to_json(readBack.Sheets.Projects, { defval: "" });

  assert.equal(typeof numeric.guideFacultyEmpId, "number");
  assert.deepEqual(projectUploadFields(numeric), {
    name: "Numeric ID",
    guideFacultyEmpId: "52283",
    students: ["STUDENT1", "STUDENT2"],
    specialization: "2026",
    type: "hardware",
    description: "",
  });
  assert.equal(projectUploadFields(leadingZero).guideFacultyEmpId, "00528");
  assert.deepEqual(projectUploadFields(leadingZero).students, ["1001"]);
  assert.equal(projectUploadFields(leadingZero).type, "software");
});

test("missing or whitespace-only required fields stay blank for validation", () => {
  const project = projectUploadFields({ name: "  ", guideFacultyEmpId: null });
  assert.equal(project.name, "");
  assert.equal(project.guideFacultyEmpId, "");
  assert.deepEqual(project.students, []);
});
