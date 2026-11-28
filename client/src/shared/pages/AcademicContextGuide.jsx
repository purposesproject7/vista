import React from "react";
import Navbar from "../components/Navbar";

// Static explainer for admins and project coordinators: how school, programme
// and academic year are modelled. Keep in step with docs/academic-context-audit.md.
const Section = ({ title, children }) => (
  <section className="bg-white rounded-2xl border border-gray-200 p-6 shadow-sm">
    <h2 className="text-lg font-bold text-gray-900 mb-3">{title}</h2>
    <div className="space-y-3 text-sm text-gray-700 leading-relaxed">{children}</div>
  </section>
);

const Rule = ({ ok, children }) => (
  <li className="flex gap-2">
    <span className={`shrink-0 font-bold ${ok ? "text-emerald-600" : "text-red-600"}`}>{ok ? "✓" : "✕"}</span>
    <span>{children}</span>
  </li>
);

const AcademicContextGuide = () => (
  <div className="min-h-screen bg-gray-50">
    <Navbar />
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-gray-900">Academic Context Guide</h1>
        <p className="mt-1 text-sm text-gray-600">
          How school, programme and academic year are used across VISTA, and which context decides what.
        </p>
      </header>

      <Section title="1. The three levels">
        <p>
          Every academic record carries a <b>context</b>: <b>School</b> → <b>Programme</b> → <b>Academic Year</b>.
          This includes students, teams, panels, rubrics, marks and requests.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li><b>School</b> (e.g. SCOPE, SMEC) is configured in master data with a code and a name.</li>
          <li><b>Programme</b> (e.g. B.Tech CSE) belongs to exactly one school. The same programme name in two schools counts as two different programmes.</li>
          <li><b>Academic Year</b> (e.g. 2026-27) is configured once. One year is marked current.</li>
          <li>Codes and names are aliases. <i>SCOPE</i> and <i>School of Computer Science and Engineering</i> are the same school. Records are always stored under the canonical name, and matching is exact: <i>B.Tech</i> never matches <i>B.Tech CSE</i>.</li>
        </ul>
        <p>
          A <b>rubric</b> (marking schema: reviews, components, windows, PPT rules) and a programme configuration (team sizes, guide limits) exist per school + programme + year.
        </p>
      </Section>

      <Section title="2. Home context vs evaluation context">
        <div className="grid md:grid-cols-2 gap-4">
          <div className="rounded-xl bg-blue-50 border border-blue-100 p-4">
            <p className="font-bold text-blue-900">Home context (student)</p>
            <p className="mt-1">The student's own school · programme · year, as uploaded.</p>
            <p className="mt-2 text-xs text-blue-800">It decides which coordinator lists, edits and reports on the student.</p>
          </div>
          <div className="rounded-xl bg-emerald-50 border border-emerald-100 p-4">
            <p className="font-bold text-emerald-900">Evaluation context (team)</p>
            <p className="mt-1">The team's school · programme · year. It is set from the guide's school and programme when the team is created.</p>
            <p className="mt-2 text-xs text-emerald-800">It decides the rubric, review windows, PPT rules, the panel, mark records, requests and the faculty dashboard.</p>
          </div>
        </div>
        <p><b>Every member of a team is evaluated on the team's rubric</b>, whatever their home programme.</p>
      </Section>

      <Section title="3. Mixed-programme teams: worked example">
        <p>
          A guide from <b>SCOPE · B.Tech CSE</b> creates a 2026-27 team with two members. One is a SCOPE B.Tech CSE student and the other is an SMEC B.Tech Mechanical student.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>The team's evaluation context is <b>SCOPE · B.Tech CSE · 2026-27</b>.</li>
          <li>Both students are graded on the SCOPE B.Tech CSE rubric, and their marks are stored under that context.</li>
          <li>The team's panel must be a SCOPE · B.Tech CSE · 2026-27 panel.</li>
          <li>The <b>SCOPE CSE coordinator</b> manages the team, its panel, its review windows and any deadline requests.</li>
          <li>The <b>SMEC Mechanical coordinator</b> still lists the Mechanical student under their own students, along with marks from the SCOPE rubric.</li>
        </ul>
      </Section>

      <Section title="4. Rules">
        <ul className="space-y-2">
          <Rule ok>Team members may come from different schools and programmes.</Rule>
          <Rule ok={false}>Team members must all be in the <b>same academic year</b> as the team. Registration numbers are unique only within a year.</Rule>
          <Rule ok={false}>A panel has one evaluation context. Only teams with that same school · programme · year can be assigned to it.</Rule>
          <Rule ok={false}>A guide must belong to the team's school and programme, unless the department-mismatch override is used at creation.</Rule>
          <Rule ok>Panel members may be faculty from any school.</Rule>
          <Rule ok={false}>A student's year cannot be changed while they are in an active team. Move the team instead.</Rule>
        </ul>
      </Section>

      <Section title="5. What faculty see">
        <p>
          The faculty dashboard's <b>Evaluation Context</b> lists only the evaluation contexts where that faculty member actually has teams, for the selected mode (Guide or Panel). It is never simply their own department.
        </p>
        <ul className="list-disc pl-5 space-y-1">
          <li>If all their teams share one context, the fields are shown locked: there is nothing to choose.</li>
          <li>If they evaluate teams in several contexts, they switch between them. For example, a SCOPE faculty member who also sits on an SMEC panel will see SMEC in Panel mode.</li>
          <li>A panel never mixes contexts, so a panel member never has to switch within one panel.</li>
        </ul>
      </Section>

      <Section title="6. Who uses which context">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-gray-500">
                <th className="py-2 pr-4 font-semibold">Feature</th>
                <th className="py-2 font-semibold">Context used</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {[
                ["Student lists, uploads, edits", "Student's home context"],
                ["Reports filtered by programme", "Student's home context (marks resolved on the team's rubric)"],
                ["Rubric, review windows, PPT rules", "Team's evaluation context"],
                ["Mark entry and stored marks", "Team's evaluation context"],
                ["Panels and panel assignment", "Team's evaluation context"],
                ["Faculty deadline / edit requests", "Team's evaluation context"],
                ["Faculty dashboard selector", "Evaluation contexts of the faculty's teams"],
              ].map(([feature, context]) => (
                <tr key={feature}>
                  <td className="py-2 pr-4 text-gray-900">{feature}</td>
                  <td className="py-2">{context}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </main>
  </div>
);

export default AcademicContextGuide;
