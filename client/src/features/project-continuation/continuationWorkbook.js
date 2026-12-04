import * as XLSX from "xlsx";

const assignmentsSheet = "Assignments";
const assignmentHeaders = ["Project ID", "Project Name", "Source Academic Year", "Panel", "Guide Employee ID"];
const fields = new Map([
  ["project id", "sourceProjectId"], ["project name", "projectName"], ["project title", "projectName"],
  ["source academic year", "sourceAcademicYear"], ["source year", "sourceAcademicYear"],
  ["panel", "panel"], ["panel name", "panel"], ["panel id", "panelId"], ["guide employee id", "guideEmployeeId"],
]);

function addSheet(book, name, headers, rows, widths) {
  const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  sheet["!cols"] = widths.map(wch => ({ wch }));
  if (rows.length) sheet["!autofilter"] = { ref: sheet["!ref"] };
  XLSX.utils.book_append_sheet(book, sheet, name);
}

export function buildContinuationWorkbook({ projects, panels, guides }) {
  const book = XLSX.utils.book_new();
  const widths = [27, 55, 30, 32, 22];
  addSheet(book, assignmentsSheet, assignmentHeaders, [], widths);
  addSheet(book, "Earlier Projects", assignmentHeaders,
    projects.map(project => [project._id, project.name, project.academicYear, "", ""]), widths);
  addSheet(book, "Target Panels", ["Panel Name", "Panel ID"], panels.map(panel => [panel.panelName, panel._id]), [36, 27]);
  addSheet(book, "Replacement Guides", ["Guide Name", "Guide Employee ID"], guides.map(guide => [guide.name, guide.employeeId]), [36, 24]);
  return book;
}

export function downloadContinuationWorkbook(options) {
  XLSX.writeFile(buildContinuationWorkbook(options), "project-continuation-template.xlsx");
}

export function parseContinuationWorkbook(bytes) {
  const workbook = XLSX.read(bytes, { type: "array" });
  const sheet = workbook.Sheets[assignmentsSheet] || workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet?.["!ref"]) throw new Error("The assignment sheet is empty.");
  const range = XLSX.utils.decode_range(sheet["!ref"]);
  if (range.e.r - range.s.r > 10_000 || range.e.c - range.s.c > 100) {
    throw new Error("The assignment sheet is too large. Copy the assignment table into a fresh workbook.");
  }
  const values = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false, blankrows: true });
  const headerIndex = values.findIndex(line => line.some(value => String(value).trim()));
  if (headerIndex < 0) throw new Error("The assignment sheet is empty.");
  const columns = values[headerIndex].map(label => fields.get(String(label).trim().toLowerCase()));
  const recognized = columns.filter(Boolean);
  if (new Set(recognized).size !== recognized.length) throw new Error("Use a single column for each assignment field.");
  if (!recognized.some(field => field === "sourceProjectId" || field === "projectName") ||
      !recognized.some(field => field === "panel" || field === "panelId")) {
    throw new Error("Use the template or include a Project ID or Project Name column and a Panel or Panel ID column.");
  }

  const rows = [];
  for (let index = headerIndex + 1; index < values.length; index++) {
    const row = Object.fromEntries(columns.flatMap((field, column) => field ? [[field, String(values[index][column] ?? "").trim()]] : []));
    if (Object.values(row).some(Boolean)) rows.push({ rowNumber: range.s.r + index + 1, ...row });
  }
  if (!rows.length) throw new Error("Add at least one project assignment to the worksheet.");
  if (rows.length > 250) throw new Error("Upload up to 250 project assignments per workbook.");
  return rows;
}
