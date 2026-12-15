import { useId, useState } from "react";
import api from "../../services/api";
import Button from "../../shared/components/Button";

const statusLabel = { ready: "Ready", continued: "Continued", error: "Needs correction" };

export default function ContinuationWorkbookImport({ options, path, context, onImported }) {
  const inputId = useId();
  const [rows, setRows] = useState([]);
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const ready = rows.filter(row => row.status === "ready");
  const continued = rows.filter(row => row.status === "continued").length;
  const invalid = rows.filter(row => row.status === "error").length;

  async function downloadTemplate() {
    setBusy("template");
    setError("");
    try {
      const { downloadContinuationWorkbook } = await import("./continuationWorkbook");
      downloadContinuationWorkbook(options);
    } catch {
      setError("Unable to download the template. Try again.");
    } finally {
      setBusy("");
    }
  }

  async function preview(event) {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    setFileName(file.name);
    setRows([]);
    setError("");
    setBusy("preview");
    try {
      if (!/\.xlsx?$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
        throw new Error("Choose an .xlsx or .xls file up to 5 MB.");
      }
      const { parseContinuationWorkbook } = await import("./continuationWorkbook");
      const assignments = parseContinuationWorkbook(await file.arrayBuffer());
      const { data } = await api.post(`${path}/import`, { ...context, rows: assignments, preview: true });
      setRows(data.data);
    } catch (error) {
      setError(error.response?.data?.message || error.message || "Unable to read the workbook.");
    } finally {
      setBusy("");
    }
  }

  async function apply() {
    setBusy("apply");
    setError("");
    try {
      const { data } = await api.post(`${path}/import`, {
        ...context, preview: false,
        rows: ready.map(row => ({ rowNumber: row.rowNumber, projectName: row.projectName, panel: row.panelName, ...row.assignment })),
      });
      const byRow = new Map(data.data.map(row => [row.rowNumber, row]));
      setRows(previous => previous.map(row => byRow.get(row.rowNumber) || row));
    } catch (error) {
      setError(error.response?.data?.message || "Unable to confirm the import. Check the continued projects before retrying.");
    } finally {
      onImported();
      setBusy("");
    }
  }

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 p-4">
      <h2 className="font-semibold text-slate-900">Continue projects from Excel</h2>
      <p className="text-sm text-slate-600">
        Copy the projects you want from Earlier Projects into Assignments. Fill in the target panel for each row.
        Leave Guide Employee ID blank to keep the existing guide. Confirming the import enrols returning students automatically.
      </p>
      <div className="flex flex-wrap items-end gap-4">
        <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={downloadTemplate}>Download Excel template</Button>
        <div>
          <label htmlFor={inputId} className="mb-1 block text-sm font-medium text-slate-800">Upload assignment workbook</label>
          <input id={inputId} type="file" accept=".xlsx,.xls" disabled={Boolean(busy)} onChange={preview}
            className="max-w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-2 file:font-medium file:text-slate-800 hover:file:bg-slate-50" />
        </div>
      </div>
      {fileName && <p className="break-all text-sm text-slate-600">{fileName}</p>}
      {busy === "preview" && <p role="status" className="text-sm text-slate-600">Checking workbook rows…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p role="status" className="text-sm text-slate-700">{ready.length} ready, {continued} continued, {invalid} need correction</p>
            {ready.length > 0 && <Button size="sm" disabled={Boolean(busy)} onClick={apply}>
              {busy === "apply" ? "Continuing projects…" : `Continue ${ready.length} ${ready.length === 1 ? "project" : "projects"}`}
            </Button>}
          </div>
          <div className="max-h-96 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-sm text-slate-800">
              <thead className="sticky top-0 bg-slate-100">
                <tr>{["Excel row", "Project", "Panel", "Guide", "Status"].map(heading => <th scope="col" key={heading} className="px-3 py-2">{heading}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {rows.map(row => (
                  <tr key={row.rowNumber}>
                    <td className="px-3 py-2">{row.rowNumber}</td>
                    <td className="px-3 py-2">{row.projectName || "—"}{row.sourceAcademicYear && <div className="text-slate-600">{row.sourceAcademicYear}</div>}</td>
                    <td className="px-3 py-2">{row.panelName || "—"}</td>
                    <td className="px-3 py-2">{row.guideName || "—"}</td>
                    <td className={`px-3 py-2 ${row.status === "error" ? "text-red-700" : "text-green-700"}`}>
                      <div className="font-medium">{statusLabel[row.status]}</div>
                      {row.message && <div>{row.message}</div>}
                      {row.status === "ready" && row.newEnrollments > 0 && (
                        <div>{row.newEnrollments} {row.newEnrollments === 1 ? "student" : "students"} to enrol</div>
                      )}
                      {row.status === "continued" && row.createdEnrollments > 0 && (
                        <div>{row.createdEnrollments} {row.createdEnrollments === 1 ? "student" : "students"} enrolled</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
