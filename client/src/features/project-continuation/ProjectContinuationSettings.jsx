import { useEffect, useId, useState } from "react";
import api from "../../services/api";
import Button from "../../shared/components/Button";
import ContinuationWorkbookImport from "./ContinuationWorkbookImport";

export default function ProjectContinuationSettings({ context, coordinator = false }) {
  const [options, setOptions] = useState(null);
  const [projectId, setProjectId] = useState("");
  const [guideId, setGuideId] = useState("");
  const [panelId, setPanelId] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const controlId = useId();
  const { academicYear, school, program } = context;
  const path = coordinator ? "/coordinator/project-continuations" : "/admin/project-continuations";
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    api.get(path, { params: { academicYear, school, program }, signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setOptions(data.data); })
      .catch(error => {
        if (!controller.signal.aborted) setFeedback({ error: true, message: error.response?.data?.message || "Unable to load continuation options." });
      });
    return () => controller.abort();
  }, [academicYear, school, program, path, revision]);

  const source = options?.projects.find(project => project._id === projectId);
  const selectClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";

  async function handleToggle(allowProjectContinuation) {
    setSaving(true);
    setFeedback(null);
    try {
      await api.put(`${path}/settings`, { ...context, allowProjectContinuation });
      setOptions(previous => ({ ...previous, enabled: allowProjectContinuation }));
      refresh();
    } catch (error) {
      setFeedback({ error: true, message: error.response?.data?.message || "Unable to save the continuation setting." });
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const { data } = await api.post(path, {
        academicYear, school, program, sourceProjectId: projectId, panelId, ...(guideId && { guideId }),
      });
      setProjectId("");
      setGuideId("");
      setPanelId("");
      const { name, academicYear: continuedYear, createdEnrollments } = data.data;
      const enrolmentMessage = createdEnrollments ? ` Enrolled ${createdEnrollments} returning ${createdEnrollments === 1 ? "student" : "students"}.` : "";
      setFeedback({ message: `${name} continued into ${continuedYear}.${enrolmentMessage}` });
      refresh();
    } catch (error) {
      setFeedback({ error: true, message: error.response?.data?.message || "Unable to continue this project." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-6">
      <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
        <input type="checkbox" checked={Boolean(options?.enabled)} disabled={!options || saving} onChange={event => handleToggle(event.target.checked)} />
        Allow projects to continue into this year
      </label>
      {!options && !feedback?.error && <p role="status" className="text-sm">Loading projects, guides and panels…</p>}
      {options?.enabled && (
        <>
          <p className="text-sm text-slate-600">
            Create an active panel for {academicYear}, then continue a project. Returning students are automatically enrolled in their home programmes, and you can keep the current guide.
          </p>
          <section className="space-y-3 rounded-lg border border-slate-200 p-4">
            <h2 className="font-semibold text-slate-900">Continue one project</h2>
            {(!options.projects.length || !options.panels.length) && (
              <p className="text-sm text-slate-700">
                {options.projects.length ? "Create an active panel for this year first." : "There are no earlier projects available to continue."}
              </p>
            )}
            {Boolean(options.projects.length && options.panels.length) && (
              <form className="grid items-end gap-3 md:grid-cols-3" onSubmit={handleSubmit}>
                <div>
                  <label htmlFor={`${controlId}-project`} className="text-sm font-medium">Earlier project</label>
                  <select id={`${controlId}-project`} className={selectClass} value={projectId} required disabled={saving} onChange={event => {
                    setProjectId(event.target.value);
                    setGuideId("");
                  }}>
                    <option value="">Select a project</option>
                    {options.projects.map(project => (
                      <option key={project._id} value={project._id}>{project.name} · {project.academicYear}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${controlId}-guide`} className="text-sm font-medium">Guide</label>
                  <select id={`${controlId}-guide`} className={selectClass} value={guideId} disabled={!source || saving} onChange={event => setGuideId(event.target.value)}>
                    <option value="">Keep {source?.guideFaculty?.name || "the previous guide"}</option>
                    {options.guides.filter(guide => guide._id !== source?.guideFaculty?._id).map(guide => (
                      <option key={guide._id} value={guide._id}>{guide.name} ({guide.employeeId})</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor={`${controlId}-panel`} className="text-sm font-medium">Panel for this year</label>
                  <select id={`${controlId}-panel`} className={selectClass} value={panelId} required disabled={saving} onChange={event => setPanelId(event.target.value)}>
                    <option value="">Select a panel</option>
                    {options.panels.map(panel => <option key={panel._id} value={panel._id}>{panel.panelName}</option>)}
                  </select>
                </div>
                <Button type="submit" size="sm" disabled={!source || !panelId || saving}>{saving ? "Continuing…" : "Continue Project"}</Button>
              </form>
            )}
          </section>
          <ContinuationWorkbookImport options={options} path={path} context={context} onImported={refresh} />
          {options?.continuedProjects.length > 0 && (
            <details className="border-t border-slate-200 pt-3 text-sm">
              <summary className="cursor-pointer font-medium">Projects continued into this year ({options.continuedProjects.length})</summary>
              <ul className="mt-2 space-y-2">
                {options.continuedProjects.map(project => (
                  <li key={project._id}>
                    <strong>{project.name}</strong>{project.continuation?.fromProject?.academicYear &&
                      ` · From ${project.continuation.fromProject.academicYear}`}
                    <div className="text-slate-600">
                      {[project.guideFaculty?.name, project.panel?.panelName, project.status].filter(Boolean).join(" · ")}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {feedback && <p role={feedback.error ? "alert" : "status"} className={`text-sm ${feedback.error ? "text-red-700" : "text-green-700"}`}>{feedback.message}</p>}
    </div>
  );
}
