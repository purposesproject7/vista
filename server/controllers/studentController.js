import { reviewNamesMatch } from "../utils/reviewIdentity.js";
import Student from "../models/studentSchema.js";
import Project from "../models/projectSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import BroadcastMessage from "../models/broadcastMessageSchema.js";
import { StudentService } from "../services/studentService.js";
import { TitleAbstractService } from "../services/titleAbstractService.js";
import { logger } from "../utils/logger.js";
import { audienceOf, activeBroadcastsFilter } from "../utils/broadcastAudience.js";

/**
 * Get student profile
 */
export async function getProfile(req, res) {
  try {
    const { regNo } = req.params;

    const student = await StudentService.getStudentByRegNo(regNo, StudentService.contextOf(req.user));

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found.",
      });
    }

    res.status(200).json({
      success: true,
      data: student,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching student profile.",
    });
  }
}

/**
 * Get student's project
 */
export async function getProject(req, res) {
  try {
    const { regNo } = req.params;

    const student = await Student.findOne({ _id: req.user._id, regNo }).select("_id");

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found.",
      });
    }

    const project = await Project.findOne({ students: student._id })
      .populate("students", "name regNo emailId")
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .populate("reviewPanels.panel", "panelName venue dateTime")
      .lean();

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "No project found for this student.",
      });
    }

    project.reviewSchedule = await reviewScheduleFor(project);

    res.status(200).json({
      success: true,
      data: project,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching student project.",
    });
  }
}

/**
 * The team's reviews in order, with when and where each happens. Panel
 * reviews use the panel assigned to that review (else the main panel); guide
 * reviews have no venue or slot, only the review window.
 */
async function reviewScheduleFor(project) {
  const schema = await MarkingSchema.findOne({
    academicYear: project.academicYear,
    school: project.school,
    program: project.program,
  }).lean();

  return (schema?.reviews || [])
    .filter((r) => r.isActive !== false)
    .sort((a, b) => a.order - b.order)
    .map((r) => {
      const panel =
        r.facultyType === "guide"
          ? null
          : project.reviewPanels?.find((rp) => reviewNamesMatch(rp.reviewType, r.reviewName))?.panel || project.panel;
      return {
        reviewName: r.reviewName,
        displayName: r.displayName,
        facultyType: r.facultyType,
        window: r.deadline,
        venue: panel?.venue || null,
        dateTime: panel?.dateTime || null,
        panelName: panel?.panelName || null,
      };
    });
}

/**
 * Get student marks
 */
export async function getMarks(req, res) {
  try {
    const { regNo } = req.params;

    const student = await Student.findOne({ _id: req.user._id, regNo })
      .populate("guideMarks")
      .populate("panelMarks")
      .lean();

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found.",
      });
    }

    // Process reviews Map
    let processedReviews = {};
    if (student.reviews) {
      if (student.reviews instanceof Map) {
        processedReviews = Object.fromEntries(student.reviews);
      } else if (typeof student.reviews === "object") {
        processedReviews = { ...student.reviews };
      }
    }

    res.status(200).json({
      success: true,
      data: {
        regNo: student.regNo,
        name: student.name,
        reviews: processedReviews,
        guideMarks: student.guideMarks || [],
        panelMarks: student.panelMarks || [],
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching student marks.",
    });
  }
}

/**
 * Get student approvals
 */
export async function getApprovals(req, res) {
  try {
    const { regNo } = req.params;

    const student = await Student.findOne({ _id: req.user._id, regNo }).lean();

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found.",
      });
    }

    // Process approvals Map
    let processedApprovals = {};
    if (student.approvals) {
      if (student.approvals instanceof Map) {
        processedApprovals = Object.fromEntries(student.approvals);
      } else if (typeof student.approvals === "object") {
        processedApprovals = { ...student.approvals };
      }
    }

    res.status(200).json({
      success: true,
      data: {
        regNo: student.regNo,
        name: student.name,
        approvals: processedApprovals,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Error fetching student approvals.",
    });
  }
}

/**
 * Submit the logged-in student's proposed title/abstract for their project
 */
export async function submitTitleAbstract(req, res) {
  try {
    const { title, abstract } = req.body;

    const result = await TitleAbstractService.submitTitleAbstract(
      req.user._id,
      { title, abstract }
    );

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Error submitting title/abstract.",
    });
  }
}

/**
 * Get the title/abstract workflow status for the logged-in student's project
 */
export async function getTitleAbstractStatus(req, res) {
  try {
    const result = await TitleAbstractService.getStatus(req.user._id);

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      message: error.message || "Error fetching title/abstract status.",
    });
  }
}

/**
 * Get broadcast messages for students
 */
export async function getBroadcasts(req, res) {
  try {
    // From the student's own record, never the query: a client-chosen school
    // or program would show other cohorts' (or faculty-only) broadcasts.
    const audience = await audienceOf(req.user._id, "student");
    if (!audience) {
      return res.status(404).json({ success: false, message: "Student not found." });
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
      message: "Error fetching broadcasts.",
    });
  }
}
