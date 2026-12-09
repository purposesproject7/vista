import Faculty from "../models/facultySchema.js";
import MarkingSchema from "../models/markingSchema.js";
import Marks from "../models/marksSchema.js";
import Panel from "../models/panelSchema.js";
import Project from "../models/projectSchema.js";
import ReviewBestProject from "../models/reviewBestProjectSchema.js";
import Student from "../models/studentSchema.js";
import { contextFields } from "../utils/academicContext.js";
import { assertReviewable, getFacultyTypeForProject, panelForReview } from "../utils/facultyHelpers.js";
import { resolveReview } from "../utils/reviewIdentity.js";

export const reviewOptionError = (message, statusCode) => Object.assign(new Error(message), { statusCode });
const id = value => String(value?._id || value);
const contextOf = project => Object.fromEntries(contextFields.map(field => [field, project[field]]));

export async function assignedReview(facultyId, projectId, reviewType, role) {
  let assignment;
  try {
    assignment = await getFacultyTypeForProject(facultyId, projectId, reviewType, role);
    if (!["active", "completed"].includes(assignment.project.status)) throw new Error("This project is inactive.");
    await assertReviewable(assignment.project);
  } catch (error) {
    throw reviewOptionError(error.message, 403);
  }
  if (!assignment.review) throw reviewOptionError("This review is not configured.", 404);
  return assignment;
}

async function historicalStage(previous, link, studentMap, skipReview) {
  const [rubric, marks, panels, guide] = await Promise.all([
    MarkingSchema.findOne(contextOf(previous)).select("reviews.reviewName reviews.displayName").lean(),
    Marks.find({ project: previous._id, student: { $in: [...studentMap.keys()] }, facultyType: "panel", isSubmitted: true,
      ...(skipReview && { reviewType: { $ne: skipReview } }) })
      .select("student reviewType faculty panel totalMarks maxTotalMarks submittedAt")
      .populate("faculty", "name").populate("panel", "panelName")
      .sort({ submittedAt: 1 }).lean(),
    Panel.find({ _id: { $in: [link.previousPanel, ...(link.previousReviewPanels || []).map(row => row.panel)].filter(Boolean).map(id) } })
      .select("panelName").lean(),
    Faculty.findById(link.previousGuide).select("name").lean(),
  ]);
  const panelNames = new Map(panels.map(panel => [id(panel), panel.panelName]));
  const panelSnapshot = { panel: link.previousPanel, reviewPanels: link.previousReviewPanels };
  return {
    academicYear: previous.academicYear,
    projectName: previous.name,
    guideName: guide?.name,
    panelName: panelNames.get(id(link.previousPanel)),
    marks: marks.map(mark => {
      let review;
      try { review = resolveReview(rubric?.reviews, mark.reviewType); }
      catch { /* Keep the stored label for ambiguous legacy review IDs. */ }
      const student = studentMap.get(id(mark.student));
      return {
        _id: mark._id, studentName: student.name, regNo: student.regNo,
        review: review?.displayName || mark.reviewType,
        panel: mark.panel?.panelName || panelNames.get(id(panelForReview(panelSnapshot, review?.reviewName || mark.reviewType))),
        evaluator: mark.faculty?.name, marks: mark.totalMarks, maxMarks: mark.maxTotalMarks,
      };
    }),
  };
}

// Every submitted panel mark linked to the project: its own earlier reviews plus
// each project it continues from, whatever year or programme that was.
export async function previousPanelMarks(project, reviewType) {
  const learners = await Student.find({ _id: { $in: project.students } }).select("name regNo").lean();
  let studentMap = new Map(learners.map(student => [id(student), student]));
  const own = await historicalStage(project,
    { previousPanel: project.panel, previousReviewPanels: project.reviewPanels, previousGuide: project.guideFaculty },
    studentMap, reviewType);
  const visited = new Set([id(project)]);
  const history = own.marks.length ? [own] : [];
  let link = project.continuation;
  while (link) {
    const key = id(link.fromProject);
    if (visited.has(key)) break;
    visited.add(key);
    const previous = await Project.findById(link.fromProject).select("name school program academicYear continuation").lean();
    if (!previous) break;
    studentMap = new Map(link.students.filter(row => studentMap.has(id(row.student)))
      .map(row => [id(row.previousStudent), studentMap.get(id(row.student))]));
    history.push(await historicalStage(previous, link, studentMap));
    link = previous.continuation;
  }
  return history.reverse();
}

export const awardKey = assignment => ({ rubric: assignment.rubricId, reviewType: assignment.reviewType });

export async function changeReviewAward(assignment, selected, facultyId) {
  if (!assignment.review.bestProjectEnabled) throw reviewOptionError("Best Project is disabled for this review.", 403);
  const key = awardKey(assignment);
  const project = assignment.project._id;
  if (!selected) {
    await ReviewBestProject.deleteOne({ ...key, project });
    return false;
  }

  await ReviewBestProject.init();
  try {
    await ReviewBestProject.updateOne({ ...key, project }, {
      $setOnInsert: { ...contextOf(assignment.project), selectedBy: facultyId },
    }, { upsert: true });
  } catch (error) {
    if (error.code === 11000) {
      if (await ReviewBestProject.exists({ ...key, project })) return true;
      throw reviewOptionError("Another project has already been selected for this review.", 409);
    }
    throw error;
  }
  return true;
}
