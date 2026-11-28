export const contextValue = value => String(value ?? '').trim().toLowerCase();
export const sameContextValue = (left, right) => contextValue(left) === contextValue(right);
export const findSchool = (schools, value) => (schools || []).find(s => [s.code, s.name].some(alias => sameContextValue(alias, value)));
export function schoolMatches(left, right, schools) {
  const school = findSchool(schools, right);
  return [right, school?.code, school?.name].filter(Boolean).some(value => sameContextValue(left, value));
}
export const programsForSchool = (programs, school, schools) => (programs || []).filter(p => schoolMatches(p.school, school, schools));
export function normalizeMasterData(data) {
  if (!data?.schools || !data?.programs) return data;
  return { ...data, programs: data.programs.map(p => ({ ...p, school: findSchool(data.schools, p.school)?.code || p.school })) };
}

// Faculty selector options: only the evaluation contexts (the team's school ·
// programme · year, never the faculty's own department) where the faculty has
// teams in the selected role. Each step keeps a valid selection or falls back
// to its first option, so a role switch always lands on a context with teams.
export function facultyContextOptions(projects, schools, selected = {}) {
  const contexts = (projects || []).map(p => {
    const school = findSchool(schools, p.school);
    return { school: school?.code || p.school, schoolLabel: school?.name || p.school, program: p.program, year: p.academicYear };
  });
  const distinct = (list, field, label = field) =>
    [...new Map(list.map(c => [contextValue(c[field]), { value: c[field], label: c[label] }])).values()];
  const pick = (options, wanted) => (options.find(o => sameContextValue(o.value, wanted)) || options[0])?.value || '';

  const schoolOptions = distinct(contexts, 'school', 'schoolLabel');
  const school = pick(schoolOptions, selected.school);
  const inSchool = contexts.filter(c => sameContextValue(c.school, school));
  const programOptions = distinct(inSchool, 'program');
  const program = pick(programOptions, selected.program);
  const yearOptions = distinct(inSchool.filter(c => sameContextValue(c.program, program)), 'year')
    .sort((a, b) => String(b.value).localeCompare(String(a.value)));
  const year = pick(yearOptions, selected.year);
  return { schools: schoolOptions, programs: programOptions, years: yearOptions, resolved: { school, program, year } };
}
