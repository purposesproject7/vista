import { canonicalContext, contextFields, contextValue, readMasterContext } from './academicContext.js';
const sameContext = (left, right, master) => {
  const a = canonicalContext(left, master, { strict: false });
  const b = canonicalContext(right, master, { strict: false });
  return contextFields.every(field => contextValue(a[field]) === contextValue(b[field]));
};
// Teams may mix schools/programmes: members only share the team's academic year.
// The team's own school/programme is the evaluation context for every member.
const sameYear = (left, right, master) =>
  contextValue(canonicalContext({ academicYear: left.academicYear }, master, { strict: false }).academicYear) ===
  contextValue(canonicalContext({ academicYear: right.academicYear }, master, { strict: false }).academicYear);

export async function validateStudentAssignment() {
  if (this.isNew || !this.isModified('academicYear')) return;
  const Project = this.constructor.db.models.Project;
  if (!Project) return;
  const master = await readMasterContext();
  const projects = await Project.collection.find({ students: this._id, status: 'active' }).toArray();
  if (projects.some(project => !sameYear(this, project, master))) throw new Error("Student academic year must match the active project. Move the team through an explicit migration rather than changing one member's year.");
}

export async function validateProjectAssignments() {
  if (![...contextFields, 'students', 'panel', 'reviewPanels'].some(field => this.isModified(field))) return;
  const Student = this.constructor.db.models.Student;
  const Panel = this.constructor.db.models.Panel;
  const session = this.$session();
  const master = await readMasterContext();
  const studentIds = this.students.map(student => student._id || student);
  if (new Set(studentIds.map(String)).size !== studentIds.length) throw new Error('A student cannot occur twice in a project.');
  if (Student && studentIds.length) {
    const students = await Student.collection.find({ _id: { $in: studentIds } }, { session }).toArray();
    if (students.length !== studentIds.length || students.some(student => !sameYear(student, this, master))) throw new Error('Every project member must exist in the same academic year as the project.');
    // Two records of one person (same regNo, other programme) cannot share a team
    if (new Set(students.map(student => contextValue(student.regNo))).size !== students.length) throw new Error('A student cannot occur twice in a project.');
  }
  const panelIds = [this.panel, ...(this.reviewPanels || []).map(assignment => assignment.panel)].filter(Boolean).map(panel => panel._id || panel);
  if (Panel && panelIds.length) {
    const uniqueIds = [...new Map(panelIds.map(id => [String(id), id])).values()];
    const panels = await Panel.collection.find({ _id: { $in: uniqueIds } }, { session }).toArray();
    if (panels.length !== uniqueIds.length || panels.some(panel => !sameContext(panel, this, master))) throw new Error('Project panels must exist in the same school, programme and academic year.');
  }
}
