import Faculty from "../models/facultySchema.js";
import Project from "../models/projectSchema.js";
import { canonicalContext, contextFields, contextValue } from "../utils/academicContext.js";
import { panelForReview } from "../utils/facultyHelpers.js";
import { reviewNamesMatch } from "../utils/reviewIdentity.js";
import { ProjectService } from "./projectService.js";

export const reviewContextKey = (context, master) => {
  const canonical = canonicalContext(context, master, { strict: false });
  return JSON.stringify(contextFields.map(field => contextValue(canonical[field])));
};

const panelFields = "panelName members facultyEmployeeIds isActive dateTime venue";

export async function loadReviewAssignments(filter, schemas, master) {
  const projects = await Project.find({ ...filter, status: "active" })
    .select("school program academicYear name students guideFaculty panel reviewPanels titleAbstractStatus pptApprovals")
    .populate("students", "_id")
    .populate("panel", panelFields)
    .populate("reviewPanels.panel", panelFields)
    .lean();

  if (!projects.length) return [];
  await ProjectService.markReviewsLocked(projects);

  const facultyIds = new Set();
  const employeeIds = new Set();
  for (const project of projects) {
    if (project.guideFaculty) facultyIds.add(String(project.guideFaculty));
    for (const panel of [project.panel, ...(project.reviewPanels || []).map(item => item.panel)]) {
      for (const member of panel?.members || []) {
        if (member.faculty) facultyIds.add(String(member.faculty));
      }
      for (const employeeId of panel?.facultyEmployeeIds || []) employeeIds.add(employeeId);
    }
  }

  const faculty = await Faculty.find({
    isActive: { $ne: false },
    $or: [{ _id: { $in: [...facultyIds] } }, { employeeId: { $in: [...employeeIds] } }],
  }).select("name emailId employeeId").lean();
  const byFacultyId = new Map(faculty.map(item => [String(item._id), item]));
  const byEmployeeId = new Map(faculty.map(item => [item.employeeId, item]));
  const byContext = new Map(schemas.map(schema => [reviewContextKey(schema, master), schema]));

  const assignments = [];
  for (const project of projects) {
    if (!project.students.length) continue;
    const contextKey = reviewContextKey(project, master);
    const schema = byContext.get(contextKey);
    if (!schema) continue;
    for (const review of schema.reviews) {
      if (review.isActive === false) continue;
      const guide = byFacultyId.get(String(project.guideFaculty));
      if (guide && ["guide", "both"].includes(review.facultyType)) {
        assignments.push({ faculty: guide, role: "guide", review, project, contextKey });
      }
      if (!["panel", "both"].includes(review.facultyType)) continue;
      const panel = panelForReview(project, review.reviewName);
      if (!panel || panel.isActive === false) continue;

      const members = new Set([
        ...(panel.members || []).map(member => byFacultyId.get(String(member.faculty))),
        ...(panel.facultyEmployeeIds || []).map(employeeId => byEmployeeId.get(employeeId)),
      ]);
      const approval = project.pptApprovals?.find(item => item.reviewType === review.reviewName) ||
        project.pptApprovals?.find(item => reviewNamesMatch(item.reviewType, review.reviewName));
      const pptPending = review.pptRequired && !approval?.isApproved;
      for (const member of members) {
        if (member) assignments.push({ faculty: member, role: "panel", review, project, panel, pptPending, contextKey });
      }
    }
  }
  return assignments;
}
