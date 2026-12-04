import express from "express";
import { getProjectReviewOptions, setProjectReviewAward } from "../controllers/projectReviewOptionsController.js";
import * as facultyController from "../controllers/facultyController.js";
import { authenticate } from "../middlewares/auth.js";
import { requireRole } from "../middlewares/rbac.js";
import { broadcastBlockMiddleware } from "../middlewares/broadcastBlock.js";
import { validateRequired } from "../middlewares/validation.js";

const router = express.Router();

router.use(authenticate);
router.use(requireRole("faculty"));

router.get("/profile", facultyController.getProfile);
router.put("/profile", facultyController.updateProfile);
router.get("/master-data", facultyController.getMasterData);
router.get("/component-library", broadcastBlockMiddleware, facultyController.getComponentLibrary);

router.get(
  "/projects",
  broadcastBlockMiddleware,
  facultyController.getAssignedProjects,
);

// ⚠️ POST /projects/merge MUST be before GET /projects/:id
// to prevent Express matching :id = "merge"
router.post(
  "/projects/merge",
  broadcastBlockMiddleware,
  validateRequired(["studentIds", "newName"]),
  facultyController.mergeProjects
);

router.get("/projects/:id/review-options", broadcastBlockMiddleware, getProjectReviewOptions);
router.put("/projects/:id/review-best-project", broadcastBlockMiddleware, setProjectReviewAward);

router.get(
  "/projects/:id",
  broadcastBlockMiddleware,
  facultyController.getProjectDetails,
);

router.get(
  "/reviews",
  broadcastBlockMiddleware,
  facultyController.getFacultyReviews,
);

router.get(
  "/students",
  broadcastBlockMiddleware,
  facultyController.getAssignedStudents,
);

router.get(
  "/marking-schema",
  broadcastBlockMiddleware,
  facultyController.getMarkingSchema,
);

router.post(
  "/marks",
  broadcastBlockMiddleware,
  validateRequired([
    "student",
    "project",
    "reviewType",
    "componentMarks",
    "totalMarks",
    "maxTotalMarks",
  ]),
  facultyController.submitMarks,
);
router.put(
  "/marks/:id",
  broadcastBlockMiddleware,
  facultyController.updateMarks,
);
router.get(
  "/marks",
  broadcastBlockMiddleware,
  facultyController.getSubmittedMarks,
);

router.post(
  "/approvals/ppt",
  broadcastBlockMiddleware,
  validateRequired(["studentId", "reviewType"]),
  facultyController.approvePPT,
);

router.post(
  "/approvals/draft",
  broadcastBlockMiddleware,
  validateRequired(["studentId", "reviewType"]),
  facultyController.approveDraft,
);

router.post(
  "/requests",
  broadcastBlockMiddleware,
  validateRequired([
    "student",
    "project",
    "reviewType",
    "requestType",
    "reason",
  ]),
  facultyController.createRequest,
);

router.get("/requests", broadcastBlockMiddleware, facultyController.getRequests);

router.get(
  "/panels",
  broadcastBlockMiddleware,
  facultyController.getAssignedPanels,
);

router.get("/broadcasts", facultyController.getBroadcasts);

export default router;
