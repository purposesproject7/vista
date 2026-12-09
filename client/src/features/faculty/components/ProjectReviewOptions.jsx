import { useEffect, useState } from "react";
import Button from "../../../shared/components/Button";
import api from "../../../services/api";

export default function ProjectReviewOptions({ review, team }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { id: projectId, role: facultyType } = team;
  const reviewType = review.id;

  useEffect(() => {
    const controller = new AbortController();
    api.get(`/faculty/projects/${projectId}/review-options`, {
      params: { reviewType, facultyType }, signal: controller.signal,
    }).then(({ data }) => { if (!controller.signal.aborted) setData(data.data); })
      .catch(error => {
        if (!controller.signal.aborted) setError(error.response?.data?.message || "Unable to load review options.");
      });
    return () => controller.abort();
  }, [projectId, facultyType, reviewType]);

  async function changeAward() {
    setSaving(true);
    setError("");
    try {
      const result = await api.put(`/faculty/projects/${projectId}/review-best-project`,
        { selected: !data.isBestProject }, { params: { reviewType, facultyType } });
      const { isBestProject } = result.data.data;
      setData(previous => ({ ...previous, isBestProject, winnerSelected: isBestProject }));
    } catch (err) {
      setError(err.response?.data?.message || "Unable to update the Best Project selection.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4">
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!data && !error && <p role="status" className="text-sm text-slate-600">Loading review options…</p>}
      {data?.history && (
        <div className="space-y-3">
          <h3 className="font-semibold text-slate-900">Previous panel marks</h3>
          {!data.history.length && <p className="text-sm text-slate-600">No panel marks have been submitted for this project yet.</p>}
          {data.history.map((stage, index) => (
            <div key={index} className="space-y-1">
              <h4 className="text-sm font-medium">{stage.academicYear}</h4>
              <p className="text-xs text-slate-600">
                {[stage.projectName, stage.guideName, stage.panelName].filter(Boolean).join(" · ")}
              </p>
              {!stage.marks.length ? <p className="text-sm text-slate-600">No submitted panel marks for this team in this year.</p> : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-100">
                      <tr>
                        {["Student", "Review", "Panel", "Evaluator", "Marks"].map(label => (
                          <th scope="col" key={label} className="px-3 py-2">{label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {stage.marks.map(row => (
                        <tr key={row._id}>
                          <td className="px-3 py-2">{row.studentName} ({row.regNo})</td>
                          <td className="px-3 py-2">{row.review}</td>
                          <td className="px-3 py-2">{row.panel || "—"}</td>
                          <td className="px-3 py-2">{row.evaluator || "—"}</td>
                          <td className="px-3 py-2">{row.marks} / {row.maxMarks}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {data?.bestProjectEnabled && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" variant={data.isBestProject ? "secondary" : "primary"}
            disabled={saving || (data.winnerSelected && !data.isBestProject)} onClick={changeAward}>
            {data.isBestProject ? "Remove Best Project Selection" : "Select as Best Project"}
          </Button>
          {data.isBestProject && <span role="status" className="text-sm font-semibold text-green-700">Selected for this review</span>}
          {data.winnerSelected && !data.isBestProject && <p className="text-sm text-slate-600">This review already has a Best Project.</p>}
        </div>
      )}
    </section>
  );
}
