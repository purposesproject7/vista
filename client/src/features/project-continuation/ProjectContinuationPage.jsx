import { useEffect, useState } from "react";
import Navbar from "../../shared/components/Navbar";
import { useAuth } from "../../shared/hooks/useAuth";
import AdminTabs from "../admin/components/shared/AdminTabs";
import { useAdminContext } from "../admin/context/AdminContext";
import { fetchMasterData } from "../admin/services/adminApi";
import AcademicFilterSelector from "../project-coordinator/components/shared/AcademicFilterSelector";
import CoordinatorTabs from "../project-coordinator/components/shared/CoordinatorTabs";
import ProjectContinuationSettings from "./ProjectContinuationSettings";

const same = (left, right) => String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();
const selectClass = "mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";

function AdminContinuation() {
  const { user, isSudoAdmin } = useAuth();
  const sudo = isSudoAdmin();
  const { academicContext } = useAdminContext();
  const [catalog, setCatalog] = useState(null);
  const [context, setContext] = useState({ school: "", program: "", academicYear: "" });
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    fetchMasterData().then(({ data }) => {
      if (cancelled) return;
      const schools = data.schools.filter(school => school.isActive !== false &&
        (sudo || [school.code, school.name].some(value => same(value, user?.school))));
      const programs = data.programs.filter(program => program.isActive !== false);
      const years = data.academicYears.filter(year => year.isActive !== false);
      const school = (schools.find(item => [item.code, item.name].some(value => same(value, academicContext.school))) || schools[0])?.code || "";
      const program = programs.find(item => item.school === school && [item.code, item.name].some(value => same(value, academicContext.program)))?.name || "";
      const academicYear = (years.find(item => same(item.year, academicContext.year)) || years.find(item => item.isCurrent) || years[0])?.year || "";
      setCatalog({ schools, programs, years });
      setContext({ school, program, academicYear });
    }).catch(error => {
      if (!cancelled) setError(error.response?.data?.message || "Unable to load academic contexts.");
    });
    return () => { cancelled = true; };
  }, [user?.school, sudo, academicContext]);

  const update = (field, value) => setContext(previous => ({ ...previous, ...(field === "school" && { program: "" }), [field]: value }));
  const selected = context.school && context.program && context.academicYear;
  return (
    <>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {!catalog && !error && <p role="status" className="text-sm text-slate-600">Loading academic contexts…</p>}
      {catalog && (
        <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-3">
          <div>
            <label htmlFor="continuation-school" className="text-sm font-medium">School</label>
            <select id="continuation-school" className={selectClass} value={context.school} onChange={event => update("school", event.target.value)}>
              <option value="">Select a school</option>
              {catalog.schools.map(school => <option key={school.code} value={school.code}>{school.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="continuation-program" className="text-sm font-medium">Programme</label>
            <select id="continuation-program" className={selectClass} value={context.program} onChange={event => update("program", event.target.value)}>
              <option value="">Select a programme</option>
              {catalog.programs.filter(item => item.school === context.school).map(program => <option key={program.code}>{program.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="continuation-year" className="text-sm font-medium">Target academic year</label>
            <select id="continuation-year" className={selectClass} value={context.academicYear} onChange={event => update("academicYear", event.target.value)}>
              <option value="">Select an academic year</option>
              {catalog.years.map(item => <option key={item.year}>{item.year}</option>)}
            </select>
          </div>
        </div>
      )}
      {selected && <ProjectContinuationSettings key={JSON.stringify(context)} context={context} />}
    </>
  );
}

function CoordinatorContinuation() {
  const [selection, setSelection] = useState(null);
  const context = selection && { school: selection.school, program: selection.program, academicYear: selection.year };
  return (
    <>
      <AcademicFilterSelector onFilterComplete={setSelection} onFilterIncomplete={setSelection} />
      {context && <ProjectContinuationSettings key={JSON.stringify(context)} context={context} coordinator />}
    </>
  );
}

export default function ProjectContinuationPage({ coordinator = false }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      {coordinator ? <CoordinatorTabs /> : <AdminTabs />}
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6">
        <h1 className="text-2xl font-bold text-slate-900">Project Continuation</h1>
        {coordinator ? <CoordinatorContinuation /> : <AdminContinuation />}
      </main>
    </div>
  );
}
