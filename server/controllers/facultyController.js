import { reviewNamesMatch } from "../utils/reviewIdentity.js";
import ComponentLibrary from "../models/componentLibrarySchema.js";
import Faculty from "../models/facultySchema.js";
import Marks from "../models/marksSchema.js";
import Project from "../models/projectSchema.js";
import Panel from "../models/panelSchema.js";
import Student from "../models/studentSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import BroadcastMessage from "../models/broadcastMessageSchema.js";
import Request from "../models/requestSchema.js";
import { ProjectService } from "../services/projectService.js";
import { MarksService } from "../services/marksService.js";
import { ApprovalService } from "../services/approvalService.js";
import ActivityLogService from "../services/activityLogService.js";
import {
  extractPrimaryContext,
  getFacultyTypeForProject,
} from "../utils/facultyHelpers.js";
import { logger } from "../utils/logger.js";
import { audienceOf, activeBroadcastsFilter } from "../utils/broadcastAudience.js";
import MasterData from "../models/masterDataSchema.js";
import { MarkingSchemaService } from "../services/markingSchemaService.js";

/**
 * Get faculty profile
 */
export async function getProfile(req, res) {
  try {
    const faculty = await Faculty.findById(req.user._id).select("-password");

    if (!faculty) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found.",
      });
    }

    res.status(200).json({
      success: true,
      data: faculty,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get master data
 */
export async function getMasterData(req, res) {
  try {
    const masterData = await MasterData.findOne();

    if (!masterData) {
      return res.status(404).json({
        success: false,
        message: "Master data not initialized.",
      });
    }

    res.status(200).json({
      success: true,
      data: masterData,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get academic years
 */
export async function getAcademicYears(req, res) {
  try {
    const masterData = await MasterData.findOne().select("academicYears");

    if (!masterData) {
      return res.status(200).json({ success: true, data: [] });
    }

    const years = masterData.academicYears
      .filter((y) => y.isActive)
      .map((y) => y.year);

    res.status(200).json({
      success: true,
      data: years,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Update faculty profile
 */
export async function updateProfile(req, res) {
  try {
    const updates = req.body;

    // Don't allow updating sensitive fields
    delete updates.password;
    delete updates.role;
    delete updates.employeeId;
    delete updates.emailId;

    const faculty = await Faculty.findByIdAndUpdate(
      req.user._id,
      { $set: updates },
      { new: true, runValidators: true }
    ).select("-password");

    if (!faculty) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found.",
      });
    }

    logger.info("faculty_profile_updated", {
      facultyId: req.user._id,
    });

    res.status(200).json({
      success: true,
      message: "Profile updated successfully.",
      data: faculty,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get marking schema
 */
export async function getMarkingSchema(req, res) {
  try {
    const { school, program, academicYear } = req.query;
    const schema = await MarkingSchemaService.getMarkingSchema(academicYear, school, program);

    if (!schema) {
      return res.status(404).json({
        success: false,
        message: "No marking schema found.",
      });
    }

    res.status(200).json({
      success: true,
      data: schema,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get assigned projects
 */
export async function getAssignedProjects(req, res) {
  try {
    const data = await ProjectService.getFacultyProjects(
      req.user._id,
      req.query
    );

    const faculty = await Faculty.findById(req.user._id).select("employeeId");

    res.status(200).json({
      success: true,
      data,
      facultyId: req.user._id,
      employeeId: faculty?.employeeId,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get project details
 */
export async function getProjectDetails(req, res) {
  try {
    const { id } = req.params;
    const facultyId = req.user._id;

    const project = await Project.findById(id)
      .populate(
        "students",
        "name regNo emailId guideMarks panelMarks approvals PAT"
      )
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .lean();

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    // Verify access
    const isGuide =
      project.guideFaculty?._id.toString() === facultyId.toString();
    const isPanelMember = project.panel?.members?.some(
      (m) => m.faculty._id.toString() === facultyId.toString()
    );

    if (!isGuide && !isPanelMember) {
      return res.status(403).json({
        success: false,
        message: "Access denied.",
      });
    }

    res.status(200).json({
      success: true,
      data: project,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get assigned students
 */
export async function getAssignedStudents(req, res) {
  try {
    const students = await ProjectService.getFacultyStudents(req.user._id);

    res.status(200).json({
      success: true,
      data: students,
      count: students.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Submit marks
 */
export async function submitMarks(req, res) {
  try {
    const marks = await MarksService.submitMarks(req.user._id, req.body);

    res.status(201).json({
      success: true,
      message: "Marks submitted successfully.",
      data: marks,
    });

    // Log Activity
    ActivityLogService.logActivity(
      req.user._id,
      "MARK_ENTRY",
      {
        school: marks.school,
        program: marks.program,
        academicYear: marks.academicYear,
      },
      {
        targetId: marks._id,
        targetModel: "Marks",
        description: `Submitted marks for student ${marks.student}`,
      },
      req
    );
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Update marks
 */
export async function updateMarks(req, res) {
  try {
    const { id } = req.params;
    const marks = await MarksService.updateMarks(id, req.user._id, req.body);

    res.status(200).json({
      success: true,
      message: "Marks updated successfully.",
      data: marks,
    });

    // Log Activity
    ActivityLogService.logActivity(
      req.user._id,
      "MARK_UPDATE",
      {
        school: marks.school,
        program: marks.program,
        academicYear: marks.academicYear,
      },
      {
        targetId: marks._id,
        targetModel: "Marks",
        description: `Updated marks ${id}`,
      },
      req
    );
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get submitted marks
 */
export async function getSubmittedMarks(req, res) {
  try {
    const marks = await MarksService.getMarksByFaculty(req.user._id, req.query);

    res.status(200).json({
      success: true,
      data: marks,
      count: marks.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Approve PPT
 */
export async function approvePPT(req, res) {
  try {
    const { studentId, reviewType, sdgGoal } = req.body;

    // DEBUG LOGGING
    logger.info("DEBUG: approvePPT received", { body: req.body });
    console.log("DEBUG: approvePPT body:", req.body);

    await ApprovalService.approvePPT(req.user._id, studentId, reviewType, sdgGoal);
    const student = await Student.findById(studentId).select("school program academicYear");

    res.status(200).json({
      success: true,
      message: "PPT approved successfully.",
    });

    ActivityLogService.logActivity(
      req.user._id,
      "PPT_APPROVAL",
      {
        school: student.school,
        program: student.program,
        academicYear: student.academicYear,
      },
      {
        targetId: studentId,
        targetModel: "Student",
        description: `Approved PPT for student ${studentId} (${reviewType})`,
      },
      req
    );
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Approve draft
 */
export async function approveDraft(req, res) {
  try {
    const { studentId, reviewType } = req.body;
    await ApprovalService.approveDraft(req.user._id, studentId, reviewType);
    const student = await Student.findById(studentId).select("school program academicYear");

    res.status(200).json({
      success: true,
      message: "Draft approved successfully.",
    });

    ActivityLogService.logActivity(
      req.user._id,
      "DRAFT_APPROVAL",
      {
        school: student.school,
        program: student.program,
        academicYear: student.academicYear,
      },
      {
        targetId: studentId,
        targetModel: "Student",
        description: `Approved Draft for student ${studentId} (${reviewType})`,
      },
      req
    );
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Create request
 */
export async function createRequest(req, res) {
  try {
    const { student, project, reviewType: requestedReviewType, requestType, reason } = req.body;

    // DEBUG LOGGING
    logger.info("DEBUG: createRequest received", { body: req.body });
    console.log("DEBUG: createRequest body:", req.body);

    const facultyId = req.user._id;

    const { facultyType, project: assignedProject, reviewType } = await getFacultyTypeForProject(
      facultyId,
      project,
      requestedReviewType,
      req.body.facultyType
    );

    const [studentDoc] = await Promise.all([Student.findById(student)]);

    if (!studentDoc) {
      return res.status(404).json({
        success: false,
        message: "Student not found.",
      });
    }

    await MarksService.validateStudentProject(studentDoc, assignedProject);
    const request = new Request({
      faculty: facultyId,
      facultyType,
      student,
      project,
      // The team's evaluation context: its coordinator owns the review windows
      academicYear: studentDoc.academicYear,
      school: assignedProject.school,
      program: assignedProject.program,
      reviewType,
      requestType,
      reason,
      status: "pending",
    });

    await request.save();

    logger.info("request_created", {
      requestId: request._id,
      facultyId,
      requestType,
    });

    res.status(201).json({
      success: true,
      message: "Request created successfully.",
      data: request,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get faculty requests
 */
export async function getRequests(req, res) {
  try {
    const requests = await Request.find({ faculty: req.user._id })
      .sort({ createdAt: -1 })
      .lean();

    res.status(200).json({
      success: true,
      data: requests,
      count: requests.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get assigned panels
 */
export async function getAssignedPanels(req, res) {
  try {
    const panels = await Panel.find({
      "members.faculty": req.user._id,
      isActive: true,
    })
      .populate("members.faculty", "name employeeId emailId")
      .lean();

    res.status(200).json({
      success: true,
      data: panels,
      count: panels.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Get broadcasts
 */
export async function getBroadcasts(req, res) {
  try {
    // Notifications are for faculty and coordinators; admins send them.
    if (req.user.role === "admin") {
      return res.status(200).json({ success: true, data: [], count: 0 });
    }

    const audience = await audienceOf(req.user._id, "faculty");
    if (!audience) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found.",
      });
    }

    const broadcasts = await BroadcastMessage.find(await activeBroadcastsFilter(audience))
      .select("title message priority action expiresAt createdAt createdByName")
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    res.status(200).json({
      success: true,
      data: broadcasts,
      count: broadcasts.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}
/**
 * Get unified reviews list for faculty (Guide & Panel)
 */
export async function getFacultyReviews(req, res) {
  try {
    const data = await ProjectService.getFacultyProjects(
      req.user._id,
      req.query
    );

    // Combine and simplify for external pages like GuideReviews/PanelReviews.
    // Teams awaiting title & abstract acceptance are held out of reviews.
    const guideProjects = (data.guideProjects || []).filter((p) => !p.reviewsLocked);
    const panelProjects = (data.panelProjects || []).filter((p) => !p.reviewsLocked);

    // --- FIX: Fetch Approved Requests to determine "Unlocked" status ---
    const approvedRequests = await Request.find({
      faculty: req.user._id,
      status: "approved",
      requestType: "mark_edit"
    }).lean();

    // Helper to check if unlocked
    const isUnlocked = (projectId, reviewType) => {
      return approvedRequests.some(r =>
        r.project.toString() === projectId.toString() &&
        reviewNamesMatch(r.reviewType, reviewType)
      );
    };

    // Attach isUnlocked to guide projects
    const guideReviews = guideProjects.map((p) => {
      const pObj = { ...p, role: "guide" };
      // For guide, we might need to know if specific review is unlocked? 
      // Usually guide can always edit unless strictly locked by deadlines, 
      // but if "locked" by default, they need request? 
      // Current logic usually implies Guide needs request if deadline passed.
      // We will attach a helper or check per review type if possible.
      // But here we return a list of projects. The frontend likely checks 
      // `isUnlocked` on the project object for the *current* review context? 
      // Actually `getFacultyReviews` returns a list of projects. 
      // The frontend `TeamsModal` likely iterates over `review.teams`?
      // Wait, `getFacultyReviews` returns `reviews` which are PROJECTS.
      // The Frontend `Requests` page or `PastReviews` might use this.

      // If the frontend expects `isUnlocked` on the project root for a specific review logic, 
      // it's tricky because this returns *All* projects.

      // However, looking at `TeamsModal.jsx`, it uses `team.isUnlocked`.
      // `team` usually corresponds to a Project in this context (One Team = One Project).
      // So we should attach `approvedRequests` info to the project so frontend can map it.

      pObj.approvedRequests = approvedRequests
        .filter(r => r.project.toString() === p._id.toString())
        .map(r => ({ reviewType: r.reviewType, requestType: r.requestType }));

      // FIX: Explicitly set isUnlocked if there is ANY approved mark_edit request
      // Note: This unlocks the project generally. If review-specific locking is needed, 
      // the frontend must check pObj.approvedRequests against current review.
      // But for "Request Edit" button which usually unlocks the whole row, this is a good start.
      // Better: Check if any approved request matches.
      pObj.isUnlocked = pObj.approvedRequests.some(r => r.requestType === 'mark_edit');

      return pObj;
    });

    const panelReviews = panelProjects.map((p) => {
      const pObj = { ...p, role: "panel" };
      pObj.approvedRequests = approvedRequests
        .filter(r => r.project.toString() === p._id.toString())
        .map(r => ({ reviewType: r.reviewType, requestType: r.requestType }));

      pObj.isUnlocked = pObj.approvedRequests.some(r => r.requestType === 'mark_edit');

      return pObj;
    });

    const reviews = [...guideReviews, ...panelReviews];

    res.status(200).json({
      success: true,
      data: reviews,
      count: reviews.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}
/**
 * Get evaluation context metadata (Schools, Programs, Years)
 */
export async function getEvaluationMetadata(req, res) {
  try {
    const masterData = await MasterData.findOne();

    if (!masterData) {
      return res.status(200).json({
        success: true,
        data: {
          schools: [],
          programs: [],
          years: [],
        },
      });
    }

    const schools = masterData.schools
      .filter((s) => s.isActive)
      .map((s) => ({
        name: s.name,
        code: s.code,
      }));

    const programs = masterData.programs
      .filter((p) => p.isActive)
      .map((p) => ({
        name: p.name,
        code: p.code,
        school: p.school,
      }));

    const years = masterData.academicYears
      .filter((y) => y.isActive)
      .map((y) => y.year);

    res.status(200).json({
      success: true,
      data: {
        schools,
        programs,
        years,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}
/**
 * Merge projects
 */
export async function mergeProjects(req, res) {
  try {
    const { studentIds, newName, panelId } = req.body;

    const newProject = await ProjectService.mergeProjects(
      studentIds,
      newName,
      req.user._id,
      panelId || null
    );

    res.status(200).json({
      success: true,
      message: "Projects merged successfully.",
      data: newProject,
    });

    ActivityLogService.logActivity(
      req.user._id,
      "PROJECT_MERGE",
      {
        school: req.user.school,
        program: req.user.program,
        academicYear: "Unknown",
      },
      {
        description: `Merged projects into ${newProject.name}`,
        targetId: newProject._id,
        targetModel: "Project"
      },
      req
    );
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getComponentLibrary(req, res) {
  try {
    const { school, program, academicYear } = req.query;
    if (!school || !program || !academicYear) return res.status(400).json({ success: false, message: "Select school, programme and academic year." });
    const library = await ComponentLibrary.findOne({ school, program, academicYear }).lean();
    if (!library) return res.status(404).json({ success: false, message: "Component library not configured for this academic context." });
    res.json({ success: true, data: library });
  } catch (error) { res.status(error.statusCode || 500).json({ success: false, message: error.message }); }
}
