import React, { useEffect, useState } from "react";
import AdminTabs from "../components/shared/AdminTabs";
import Navbar from "../../../shared/components/Navbar";
import Button from "../../../shared/components/Button";
import { useAuth } from "../../../shared/hooks/useAuth";
import { useAdminContext } from "../context/AdminContext";
import { fetchMasterData, fetchMarksStatus, sendMarksAlert } from "../services/adminApi";

const sameValue = (left, right) => String(left || "").trim().toLowerCase() === String(right || "").trim().toLowerCase();

export default function MarksStatus() {
  const { user, isSudoAdmin } = useAuth();
  const sudo = isSudoAdmin();
  const { academicContext } = useAdminContext();
  const [master, setMaster] = useState(null);
  const [scope, setScope] = useState({ school: "", program: "", academicYear: "" });
  const [review, setReview] = useState("");
  const [reviews, setReviews] = useState([]);
  const [rows, setRows] = useState([]);
  const [pendingOnly, setPendingOnly] = useState(false);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(null);
  const [feedback, setFeedback] = useState(null);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    fetchMasterData().then(({ data }) => {
      if (cancelled) return;
      const schools = data.schools.filter(school => school.isActive !== false && (
        sudo || [school.code, school.name].some(alias => sameValue(alias, user?.school))
      ));
      const recentSchool = schools.find(school => [school.code, school.name].some(alias => sameValue(alias, academicContext.school)));
      const school = (recentSchool || schools[0])?.code || "";
      const programs = data.programs.filter(program => program.isActive !== false);
      const years = data.academicYears.filter(year => year.isActive !== false);
      const program = programs.find(item => item.school === school &&
        [item.name, item.code].some(alias => sameValue(alias, academicContext.program)));
      setMaster({ schools, programs, years });
      setLoading(Boolean(school && program && years.length));
      setScope({
        school,
        program: program?.name || "",
        academicYear: years.find(item => item.year === academicContext.year)?.year ||
          (years.find(item => item.isCurrent) || years[0])?.year || "",
      });
    }).catch(error => {
      if (!cancelled) setFeedback({ error: true, text: error.response?.data?.message || "Failed to load academic data" });
    });
    return () => { cancelled = true; };
  }, [academicContext, sudo, user?.school]);

  const { school, program, academicYear } = scope;
  useEffect(() => {
    if (!school || !program || !academicYear) return;
    const controller = new AbortController();
    fetchMarksStatus({ school, program, academicYear, review }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setReviews(result.reviews);
        setRows(result.data);
        if (!review && result.reviews.length) setReview(result.reviews[0].reviewName);
        else setLoading(false);
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        setFeedback({ error: true, text: error.response?.data?.message || "Failed to load marks status" });
        setLoading(false);
      });
    return () => controller.abort();
  }, [school, program, academicYear, review, refresh]);

  const changeScope = (field, value) => {
    const next = { ...scope, [field]: value, ...(field === "school" ? { program: "" } : {}) };
    setScope(next);
    setReviews([]);
    setRows([]);
    setReview("");
    setFeedback(null);
    setLoading(Boolean(next.school && next.program && next.academicYear));
  };

  const alertFaculty = async row => {
    const id = row.faculty._id;
    setSending(id);
    setFeedback(null);
    try {
      const result = await sendMarksAlert(id, { ...scope, review });
      setFeedback({ text: result.message });
    } catch (error) {
      setFeedback({ error: true, text: error.response?.data?.message || "Failed to send alert" });
    } finally {
      setSending(null);
      setRefresh(value => value + 1);
    }
  };

  const visibleRows = pendingOnly ? rows.filter(row => row.pending > 0) : rows;
  const selectClass = "mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm";
  const canLoad = Boolean(school && program && academicYear);

  return (
    <div className="min-h-screen bg-gray-50">
      <Navbar />
      <AdminTabs />
      <main className="mx-auto max-w-7xl space-y-4 px-4 py-6">
        <h1 className="text-2xl font-bold text-gray-900">Marks Status</h1>
        <div className="grid gap-4 rounded-lg bg-white p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
          <label className="text-sm font-medium">School
            <select className={selectClass} value={school} disabled={!master || Boolean(sending)} onChange={event => changeScope("school", event.target.value)}>
              <option value="">Select school</option>
              {master?.schools.map(item => <option key={item.code} value={item.code}>{item.name}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Department
            <select className={selectClass} value={program} disabled={!school || Boolean(sending)} onChange={event => changeScope("program", event.target.value)}>
              <option value="">Select department</option>
              {master?.programs.filter(item => item.school === school).map(item => <option key={item.code} value={item.name}>{item.name}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Academic year
            <select className={selectClass} value={academicYear} disabled={!master || Boolean(sending)} onChange={event => changeScope("academicYear", event.target.value)}>
              <option value="">Select academic year</option>
              {master?.years.map(item => <option key={item.year}>{item.year}</option>)}
            </select>
          </label>
          <label className="text-sm font-medium">Review
            <select className={selectClass} value={review} disabled={!reviews.length || Boolean(sending)} onChange={event => {
              setReview(event.target.value);
              setRows([]);
              setFeedback(null);
              setLoading(true);
            }}>
              {!reviews.length && <option value="">Select review</option>}
              {reviews.map(item => <option key={item.reviewName} value={item.reviewName}>{item.displayName}</option>)}
            </select>
          </label>
        </div>

        {feedback && (
          <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "text-red-700" : "text-green-700"}>
            {feedback.text}
          </p>
        )}
        {master && !canLoad && <p className="text-gray-600">Select a school, department and academic year to check marks.</p>}
        {canLoad && loading && <p role="status">Loading marks status…</p>}
        {canLoad && !loading && !feedback?.error && !reviews.length && <p>No reviews configured for this department and year.</p>}
        {review && !loading && (
          <section className="overflow-hidden rounded-lg bg-white shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3 p-4">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={pendingOnly} onChange={event => setPendingOnly(event.target.checked)} />
                Show only faculty with pending marks
              </label>
              <Button size="sm" variant="secondary" disabled={Boolean(sending)} onClick={() => {
                setFeedback(null);
                setLoading(true);
                setRefresh(value => value + 1);
              }}>Refresh</Button>
            </div>
            {visibleRows.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-y border-gray-200 bg-gray-50 text-gray-700">
                    <tr>
                      {["Faculty", "Submitted", "Pending", "Awaiting approval", "Assignments", "Action"].map(label => (
                        <th scope="col" key={label} className="px-4 py-3 font-semibold">{label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {visibleRows.map(row => (
                      <tr key={row.faculty._id}>
                        <th scope="row" className="px-4 py-3 align-top font-medium">
                          {row.faculty.name}
                          <div className="text-xs font-normal text-gray-500">{row.faculty.employeeId}</div>
                        </th>
                        <td className="px-4 py-3 align-top text-green-700">{row.submitted}</td>
                        <td className="px-4 py-3 align-top text-red-700">{row.pending}</td>
                        <td className="px-4 py-3 align-top text-amber-800">{row.blocked}</td>
                        <td className="min-w-48 px-4 py-3 align-top">
                          <details>
                            <summary className="cursor-pointer">{row.teams.length} assignment{row.teams.length === 1 ? "" : "s"}</summary>
                            <ul className="mt-2 space-y-1 text-xs text-gray-600">
                              {row.teams.map(team => (
                                <li key={`${team.projectId}-${team.role}`}>
                                  {team.project} ({team.role}) · {team.submitted}/{team.total}
                                  {team.blocker && <div className="text-amber-800">{team.blocker}</div>}
                                </li>
                              ))}
                            </ul>
                          </details>
                        </td>
                        <td className="px-4 py-3 align-top">
                          {row.pending > 0 && (
                            <Button size="sm" variant="secondary" onClick={() => alertFaculty(row)} disabled={Boolean(sending)}>
                              {sending === row.faculty._id ? "Sending…" : "Send alert"}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="px-4 pb-4 text-gray-600">{pendingOnly ? "No faculty have pending marks." : "No faculty assignments found for this review."}</p>}
          </section>
        )}
      </main>
    </div>
  );
}
