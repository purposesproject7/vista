import mongoose from "mongoose";
import ReviewBestProject from "../models/reviewBestProjectSchema.js";
import { assignedReview, awardKey, changeReviewAward, previousPanelMarks, reviewOptionError } from "../services/projectReviewOptionsService.js";

function readAssignment(req) {
  const { reviewType, facultyType } = req.query;
  if (!mongoose.isObjectIdOrHexString(req.params.id) || typeof reviewType !== "string" || !reviewType.trim() ||
    !["guide", "panel"].includes(facultyType)) {
    throw reviewOptionError("Select a project, review and evaluator role.", 400);
  }
  return assignedReview(req.user._id, req.params.id, reviewType, facultyType);
}

export async function getProjectReviewOptions(req, res) {
  const assignment = await readAssignment(req);
  const showHistory = assignment.facultyType === "panel" && assignment.review.showPreviousPanelMarks;
  const bestProjectEnabled = Boolean(assignment.review.bestProjectEnabled);
  const [history, winner] = await Promise.all([
    showHistory ? previousPanelMarks(assignment.project, assignment.reviewType) : null,
    bestProjectEnabled ? ReviewBestProject.findOne(awardKey(assignment)).select("project").lean() : null,
  ]);
  res.json({ success: true, data: {
    history,
    bestProjectEnabled,
    isBestProject: String(winner?.project) === req.params.id,
    winnerSelected: Boolean(winner),
  } });
}

export async function setProjectReviewAward(req, res) {
  if (typeof req.body?.selected !== "boolean") throw reviewOptionError("Specify whether this project is selected.", 400);
  const assignment = await readAssignment(req);
  const isBestProject = await changeReviewAward(assignment, req.body.selected, req.user._id);
  res.json({ success: true, data: { isBestProject } });
}
