import React, { useEffect, useState } from "react";
import Button from "../../../../shared/components/Button";
import Modal from "../../../../shared/components/Modal";
import Select from "../../../../shared/components/Select";
import { useToast } from "../../../../shared/hooks/useToast";
import { useAdminContext } from "../../context/AdminContext";
import { fetchBestProject, saveBestProject } from "../../services/adminApi";

export default function BestProjectSettings({ department, years, onClose }) {
  const { academicContext } = useAdminContext();
  const { showToast } = useToast();
  const [year, setYear] = useState(() =>
    years.some(item => item.name === academicContext.year) ? academicContext.year : years[0]?.name || ""
  );
  const [config, setConfig] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!year) return;
    let cancelled = false;
    fetchBestProject(department.id, year)
      .then(response => { if (!cancelled) setConfig(response.data); })
      .catch(err => {
        if (!cancelled) setError(err.response?.data?.message || "Failed to load Best Project settings");
      });
    return () => { cancelled = true; };
  }, [department.id, year]);

  const handleSave = async event => {
    event.preventDefault();
    setSaving(true);
    try {
      await saveBestProject(department.id, year, {
        enabled: config.enabled,
        project: config.enabled ? config.project : null,
      });
      showToast("Best Project settings saved", "success");
      onClose();
    } catch (err) {
      setError(err.response?.data?.message || "Failed to save Best Project settings");
    } finally {
      setSaving(false);
    }
  };

  const available = config?.projects.some(project => project._id === config.project);

  return (
    <Modal isOpen onClose={onClose} title={`Best Project · ${department.name}`}>
      <form onSubmit={handleSave} className="space-y-4">
        <Select
          label="Academic year"
          value={year}
          options={years.map(item => ({ value: item.name, label: item.name }))}
          disabled={saving}
          onChange={value => {
            if (value === year) return;
            setConfig(null);
            setError("");
            setYear(value);
          }}
        />
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {year && !config && !error && <p role="status">Loading Best Project settings…</p>}
        {!year && <p>Select an academic year to manage Best Project.</p>}
        {config && (
          <>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={config.enabled}
                disabled={saving}
                onChange={event => setConfig({ ...config, enabled: event.target.checked, project: null })}
              />
              Enable Best Project for this department
            </label>
            {config.enabled && (
              <Select
                label="Winning project"
                value={available ? config.project : ""}
                placeholder="No winner selected"
                options={[{ value: "", label: "No winner selected" }, ...config.projects.map(project => ({
                  value: project._id,
                  label: project.members.length ? `${project.name} (${project.members.join(", ")})` : project.name,
                }))]}
                disabled={saving}
                onChange={value => setConfig({ ...config, project: value || null })}
              />
            )}
            {config.enabled && config.project && !available && (
              <p className="text-sm text-amber-800">The saved project is no longer active in this department.</p>
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={saving || Boolean(config.enabled && config.project && !available)}>
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </>
        )}
      </form>
    </Modal>
  );
}
