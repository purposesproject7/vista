import mongoose from "mongoose";
import MarkingSchema from "../models/markingSchema.js";
import Marks from "../models/marksSchema.js";
import { canonicalContext, contextFields, isAllContext, readMasterContext } from "../utils/academicContext.js";
import { resolveReview } from "../utils/reviewIdentity.js";
import { EmailService } from "../services/emailService.js";
import { loadReviewAssignments } from "../services/reviewAssignmentsService.js";
import { logger } from "../utils/logger.js";

const markKey = (project, faculty, role, student) => `${project}|${faculty}|${role}|${student}`;

async function getStatus(query, facultyId) {
  const filters = Object.fromEntries(contextFields.map(field => [field, query[field]]));
  if (Object.values(filters).some(value => typeof value !== "string" || !value.trim() || isAllContext(value))) {
    throw Object.assign(new Error("Select a school, department and academic year"), { statusCode: 400 });
  }
  const master = await readMasterContext();
  const context = canonicalContext(filters, master);
  const schema = await MarkingSchema.findOne(context).lean();
  const reviews = (schema?.reviews || []).filter(review => review.isActive !== false).sort((a, b) => a.order - b.order);
  if (!query.review) return { reviews, data: [] };

  const review = typeof query.review === "string" && resolveReview(schema?.reviews, query.review);
  if (!review || review.isActive === false) {
    throw Object.assign(new Error("Select an active review for this department"), { statusCode: 400 });
  }

  let assignments = await loadReviewAssignments(context, [{ ...schema, reviews: [review] }], master);
  if (facultyId) assignments = assignments.filter(item => String(item.faculty._id) === facultyId);

  const marks = await Marks.find({
    project: { $in: [...new Set(assignments.map(item => String(item.project._id)))] },
    isSubmitted: true,
  }).select("student project faculty facultyType reviewType").lean();

  const submitted = new Set();
  for (const mark of marks) {
    // Resolve legacy labels against the full schema so they cannot count for
    // multiple reviews with similar identifiers.
    let actual;
    try {
      actual = resolveReview(schema.reviews, mark.reviewType);
    } catch {
      continue;
    }
    if (actual?.reviewName === review.reviewName) {
      submitted.add(markKey(mark.project, mark.faculty, mark.facultyType, mark.student));
    }
  }

  const status = new Map();
  for (const { faculty, role, project, pptPending } of assignments) {
    const id = String(faculty._id);
    if (!status.has(id)) status.set(id, { faculty, submitted: 0, pending: 0, blocked: 0, teams: [] });
    const row = status.get(id);
    const entered = project.students.filter(student => submitted.has(markKey(project._id, id, role, student._id))).length;
    const remaining = project.students.length - entered;
    const blocker = project.reviewsLocked ? "Title and abstract approval pending" : pptPending ? "PPT approval pending" : null;
    row.submitted += entered;
    if (blocker) row.blocked += remaining;
    else row.pending += remaining;
    row.teams.push({
      project: project.name, projectId: project._id, role, submitted: entered,
      total: project.students.length, blocker: remaining ? blocker : null,
    });
  }

  return {
    reviews,
    review,
    context,
    data: [...status.values()].sort((a, b) => a.faculty.name.localeCompare(b.faculty.name)),
  };
}

export async function getMarksStatus(req, res) {
  const { reviews, data } = await getStatus(req.query);
  res.json({
    success: true,
    reviews: reviews.map(({ reviewName, displayName }) => ({ reviewName, displayName })),
    data,
  });
}

export async function sendMarksAlert(req, res) {
  const { facultyId } = req.params;
  if (!mongoose.isObjectIdOrHexString(facultyId) || !req.query.review) {
    return res.status(400).json({ success: false, message: "Select a faculty member and review" });
  }
  const { data, review, context } = await getStatus(req.query, facultyId);
  const row = data[0];
  if (!row?.pending) {
    return res.status(409).json({ success: false, message: "This faculty member has no pending marks they can submit" });
  }

  const projects = row.teams
    .filter(team => !team.blocker && team.submitted < team.total)
    .map(team => `• ${team.project} (${team.role}) — ${team.total - team.submitted} pending`);
  try {
    await EmailService.sendFacultyEmail(
      row.faculty.emailId,
      `Marks pending for ${review.displayName || review.reviewName}`,
      [
        `Hello ${row.faculty.name},`,
        `Please submit the remaining marks for ${review.displayName || review.reviewName} in ${context.program} (${context.academicYear}).`,
        projects.join("\n"),
        `Open the VISTA faculty portal to review your assignments.${process.env.FRONTEND_URL ? `\n${process.env.FRONTEND_URL}` : ""}`,
      ].join("\n\n"),
    );
  } catch (error) {
    logger.error("marks_alert_failed", { facultyId, error: error.message });
    return res.status(502).json({ success: false, message: "The email could not be sent. Check the mail configuration and try again." });
  }
  res.json({ success: true, message: `Alert sent to ${row.faculty.name}` });
}
