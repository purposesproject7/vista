import { resolveReview, reviewNamesMatch } from "../utils/reviewIdentity.js";
import { canonicalContext, contextValue } from "../utils/academicContext.js";
import mongoose from "mongoose";
import { FacultyService } from "../services/facultyService.js";
import { PanelService } from "../services/panelService.js";
import { StudentService } from "../services/studentService.js";
import { ProjectService } from "../services/projectService.js";
import { MarkingSchemaService } from "../services/markingSchemaService.js";
import { ReportService } from "../services/reportService.js";
import { EmailService } from "../services/emailService.js";
import ActivityLogService from "../services/activityLogService.js";
import Faculty from "../models/facultySchema.js";
import Student from "../models/studentSchema.js";
import Project from "../models/projectSchema.js";
import Panel from "../models/panelSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import ComponentLibrary from "../models/componentLibrarySchema.js";
import ProgramConfig from "../models/programConfigSchema.js";
import Request from "../models/requestSchema.js";
import BroadcastMessage from "../models/broadcastMessageSchema.js";
import MasterData from "../models/masterDataSchema.js";
import Marks from "../models/marksSchema.js";
import AccessRequest from "../models/accessRequestSchema.js";
import ProjectCoordinator from "../models/projectCoordinatorSchema.js";
import { logger } from "../utils/logger.js";

/**
 * Helper: Get coordinator context filter
 */
function getCoordinatorContext(req) {
  let targetProgram = req.coordinator.program;

  if (req.coordinators && req.coordinators.length > 0) {
    const authorizedPrograms = req.coordinators.map(c => c.program);
    
    if (req.query.program) {
      const requested = Array.isArray(req.query.program) ? req.query.program : [req.query.program];
      const validRequested = requested.filter(p => 
        authorizedPrograms.some(authP => authP.toLowerCase() === p.toLowerCase())
      );
      
      if (validRequested.length > 0) {
        targetProgram = validRequested;
      } else {
        // Log when requested program doesn't match any authorized program
        logger.warn("[CoordinatorContext] Requested program not in authorized list — falling back to coordinator default", {
          requestedPrograms: requested,
          authorizedPrograms,
          coordinatorId: req.coordinator._id,
          hint: "Coordinator's stored program name may differ from what the frontend sent (case or spelling mismatch).",
        });
      }
    } else if (req.coordinator.isPrimary && authorizedPrograms.length > 1) {
      targetProgram = authorizedPrograms;
    }
  }

  const context = {
    academicYear: req.query.academicYear || req.coordinator.academicYear,
    school: req.coordinator.school,
    program: targetProgram,
  };

  logger.debug("[CoordinatorContext] Resolved context", {
    coordinatorId: req.coordinator._id,
    storedValues: {
      school: req.coordinator.school,
      program: req.coordinator.program,
      academicYear: req.coordinator.academicYear,
    },
    resolvedContext: context,
    queryParams: {
      school: req.query.school,
      program: req.query.program,
      academicYear: req.query.academicYear,
    },
  });

  return context;
}

/**
 * Helper: Verify context ownership
 */
function verifyContext(item, coordinator) {
  const master = coordinator.$locals?.masterContext || {};
  const own = canonicalContext(coordinator, master, { strict: false });
  const candidate = canonicalContext(item, master, { strict: false });
  const programs = Array.isArray(candidate.program) ? candidate.program : [candidate.program];
  return contextValue(candidate.school) === contextValue(own.school) && programs.some(p => contextValue(p) === contextValue(own.program)) &&
    (!item.academicYear || contextValue(candidate.academicYear) === contextValue(own.academicYear));
}

const coordinatorScope = ({ coordinator: { school, program, academicYear } }) => ({ school, program, academicYear });

function uploadMatchesContext(rows, req) {
  const context = coordinatorScope(req);
  return rows.every(row => row && typeof row === "object" && verifyContext({
    school: row.school ?? context.school,
    program: row.program ?? row.department ?? context.program,
    academicYear: row.academicYear ?? context.academicYear,
  }, req.coordinator));
}

// ==================== Profile & Permissions ====================

export async function getProfile(req, res) {
  try {
    // Handle case where user might be coordinator for multiple contexts
    let coordinatorId;
    if (req.coordinator) {
      coordinatorId = req.coordinator._id;
    } else if (req.coordinators && req.coordinators.length > 0) {
      coordinatorId = req.coordinators[0]._id; // Default to first for profile view
    } else {
      return res.status(404).json({
        success: false,
        message: "No active coordinator profile found",
      });
    }

    const coordinator = await ProjectCoordinator.findById(coordinatorId)
      .populate("faculty", "name emailId employeeId")
      .lean();

    res.status(200).json({
      success: true,
      data: {
        ...coordinator,
        // Every active assignment, so the client can offer exactly these
        // programs (values as stored, which the server matches on).
        assignments: (req.coordinators || []).map((c) => ({
          school: c.school,
          program: c.program,
          academicYear: c.academicYear,
          isPrimary: c.isPrimary,
        })),
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getPermissions(req, res) {
  try {
    res.status(200).json({
      success: true,
      data: {
        permissions: req.coordinator.permissions,
        isPrimary: req.coordinator.isPrimary,
        canEdit: req.coordinator.isPrimary, // Only primary can edit
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Faculty Management ====================

export async function createFaculty(req, res) {
  try {
    const context = getCoordinatorContext(req);

    // Ensure faculty is created in coordinator's context
    req.body.academicYear = context.academicYear;
    req.body.school = context.school;
    req.body.program = context.program;

    // Fixes 1 & 2: Enforce role 'faculty', prevent creating coordinators
    // and set default password "Vit<empid>@123"
    req.body.role = "faculty";
    req.body.isProjectCoordinator = false;
    req.body.password = `Vit${req.body.employeeId}@123`;

    const faculty = await FacultyService.createFaculty(req.body, req.user._id);

    logger.info("faculty_created_by_coordinator", {
      facultyId: faculty._id,
      createdBy: req.user._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(201).json({
      success: true,
      message: "Faculty created successfully.",
      data: { _id: faculty._id, employeeId: faculty.employeeId },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function createFacultyBulk(req, res) {
  try {
    const { facultyList } = req.body;

    if (!Array.isArray(facultyList) || facultyList.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Faculty list must be a non-empty array.",
      });
    }

    const results = {
      created: 0,
      errors: 0,
      details: [],
    };

    const context = getCoordinatorContext(req);

    for (let i = 0; i < facultyList.length; i++) {
      try {
        const facultyData = {
          ...facultyList[i],
          // Enforce coordinator context
          school: context.school,
          program: context.program,
          // Enforce role and prevent coordinator creation
          role: "faculty",
          isProjectCoordinator: false,
        };
        // Default password from employeeId if not provided
        if (!facultyData.password) {
          const empId = String(facultyData.employeeId || "").trim();
          facultyData.password = `Vit${empId}@123`;
        }

        await FacultyService.createFaculty(facultyData, req.user._id);
        results.created++;
      } catch (error) {
        results.errors++;
        results.details.push({
          row: i + 1,
          error: error.message,
        });
      }
    }

    res.status(200).json({
      success: true,
      message: `Bulk creation complete: ${results.created} created, ${results.errors} errors.`,
      data: results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getFacultyList(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const filters = { ...req.query, ...context };

    // Support showing all faculties in the school (ignore program filter)
    if (req.query.showAllPrograms === 'true') {
      delete filters.program;
    }
    delete filters.showAllPrograms; // Remove non-DB field

    // Faculty are not bound by academic year, so remove it from filters
    if (filters.academicYear) delete filters.academicYear;

    // Use regex for name search if provided
    if (req.query.name) {
      filters.name = new RegExp(req.query.name, 'i');
    }

    const faculties = await FacultyService.getFacultyList(filters);

    res.status(200).json({
      success: true,
      data: faculties,
      count: faculties.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function updateFaculty(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can edit faculty.",
      });
    }

    const { employeeId } = req.params;
    const faculty = await Faculty.findOne({ employeeId });

    if (!faculty) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found.",
      });
    }

    // Verify context
    if (!verifyContext(faculty, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Faculty not in your program.",
      });
    }

    Object.assign(faculty, req.body);
    await faculty.save();

    logger.info("faculty_updated_by_coordinator", {
      facultyId: faculty._id,
      updatedBy: req.user._id,
    });

    res.status(200).json({
      success: true,
      message: "Faculty updated successfully.",
      data: faculty,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function deleteFaculty(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can delete faculty.",
      });
    }

    const { employeeId } = req.params;
    const faculty = await Faculty.findOne({ employeeId });

    if (!faculty) {
      return res.status(404).json({
        success: false,
        message: "Faculty not found.",
      });
    }

    // Verify context
    if (!verifyContext(faculty, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Faculty not in your program.",
      });
    }

    // Check if faculty is guide for any active projects
    const projectCount = await Project.countDocuments({
      guideFaculty: faculty._id,
      status: "active",
    });

    if (projectCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete faculty. They are guide for ${projectCount} active projects.`,
      });
    }

    await Faculty.findByIdAndDelete(faculty._id);

    logger.info("faculty_deleted_by_coordinator", {
      facultyId: faculty._id,
      deletedBy: req.user._id,
    });

    res.status(200).json({
      success: true,
      message: "Faculty deleted successfully.",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Request Management ====================

export async function getRequests(req, res) {
  try {
    // 1. Get Context from Middleware (Source of Truth)
    const coordinator = req.coordinator;

    // DEBUG: Log Raw Inputs
    console.log("DEBUG: getRequests [Unfiltered] query:", JSON.stringify(req.query, null, 2));
    console.log("DEBUG: getRequests [Coordinator] context:", JSON.stringify({
      id: coordinator._id,
      school: coordinator.school,
      program: coordinator.program,
      academicYear: coordinator.academicYear
    }, null, 2));

    // 2. Disable Caching (Critical for debugging 304s)
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // 3. Construct Filters EXPLICITLY (Do not spread req.query)
    const filters = {
      school: coordinator.school,
      program: coordinator.program,
      academicYear: coordinator.academicYear,
    };

    // 4. Handle Optional Filters
    const { status, category } = req.query;

    if (status && status !== 'All' && status !== '') {
      filters.status = status;
    }

    if (category && category !== 'All' && category !== '') {
      const typeMap = {
        'Marks': 'mark_edit',
        'Attendance': 'attendance_condonation',
        'Extension': 'deadline_extension',
      };

      if (typeMap[category]) {
        filters.requestType = typeMap[category];
      } else if (category === 'guide' || category === 'panel') {
        filters.facultyType = category;
      } else {
        filters.requestType = category;
      }
    }

    console.log("DEBUG: getRequests [Final Mongoose Filter]:", JSON.stringify(filters, null, 2));

    const requests = await Request.find(filters)
      .populate("student", "name regNo emailId")
      .populate("faculty", "name employeeId")
      .populate("project", "name")
      .sort({ createdAt: -1 })
      .lean();

    console.log(`DEBUG: Found ${requests.length} requests matching criteria.`);

    // Transform for frontend
    const transformedRequests = requests.map((req) => ({
      _id: req._id,
      id: req._id,
      facultyId: req.faculty?._id,
      faculty: req.faculty,
      facultyName: req.faculty?.name || "Unknown Faculty",
      studentId: req.student?._id,
      student: req.student,
      studentName: req.student?.name || "Unknown Student",
      category: req.requestType,
      facultyType: req.facultyType, // EXPOSE FACULTY TYPE
      projectTitle: req.project?.name || "Unknown Project",
      message: req.reason,
      status: req.status,
      date: req.createdAt,
      school: req.school,
      program: req.program,
      approvalReason: req.remarks,
      rejectionReason: req.remarks,
    }));

    res.status(200).json({
      success: true,
      data: transformedRequests,
      count: transformedRequests.length,
    });
  } catch (error) {
    console.error("ERROR in getRequests:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function handleRequest(req, res) {
  try {
    const { id } = req.params;
    const { status, remarks } = req.body;

    if (!["approved", "rejected"].includes(status)) {
      return res.status(400).json({
        success: false,
        message: "Invalid status. Must be 'approved' or 'rejected'.",
      });
    }

    const request = await Request.findById(id);
    if (!request) {
      return res.status(404).json({
        success: false,
        message: "Request not found.",
      });
    }

    // Verify context
    if (!verifyContext(request, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Request not in your program.",
      });
    }

    // --- CASCADING UPDATE START ---
    // If we are approving/rejecting a mark_edit request, apply to ALL pending requests
    // for this Project + ReviewType. This satisfies the "One Project One Request" mental model.
    let updatedCount = 0;

    // Define query for "sibling" requests (same project, review, type, and currently pending)
    // We include the original request ID in this update as well for simplicity
    const siblingQuery = {
      project: request.project,
      reviewType: request.reviewType,
      requestType: request.requestType,
      status: "pending",
      // Ensure we stay within authorized context
      school: req.coordinator.school,
      program: req.coordinator.program
    };

    const updatePayload = {
      status: status,
      remarks: remarks,
      processedBy: req.user._id,
      processedAt: new Date()
    };

    const updateResult = await Request.updateMany(siblingQuery, { $set: updatePayload });
    updatedCount = updateResult.modifiedCount;

    // If for some reason the original request wasn't pending (e.g. race condition), ensure strict update on it
    if (request.status !== 'pending') {
      request.status = status;
      request.remarks = remarks;
      request.processedBy = req.user._id;
      request.processedAt = new Date();
      await request.save();
    }
    // --- CASCADING UPDATE END ---

    logger.info("request_handled_cascaded", {
      originalRequestId: request._id,
      status,
      processedBy: req.user._id,
      affectedCount: updatedCount
    });

    res.status(200).json({
      success: true,
      message: `Request ${status} successfully. (${updatedCount} requests updated)`,
      data: request,
    });

    ActivityLogService.logActivity(
      req.user._id,
      "REQUEST_HANDLED",
      {
        school: req.coordinator.school,
        program: req.coordinator.program,
        academicYear: req.coordinator.academicYear,
      },
      {
        targetId: request._id,
        targetModel: "Request",
        description: `Request ${status}: ${request.requestType} for Team (Cascaded to ${updatedCount} students)`,
      },
      req
    );
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function approveMultipleRequests(req, res) {
  try {
    const { requestIds, remarks } = req.body;

    if (!Array.isArray(requestIds) || requestIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "requestIds array is required.",
      });
    }

    const context = getCoordinatorContext(req);

    const result = await Request.updateMany(
      {
        _id: { $in: requestIds },
        school: context.school,
        program: context.program,
        status: "pending",
      },
      {
        $set: {
          status: "approved",
          remarks: remarks || "Approved by coordinator",
          processedBy: req.user._id,
          processedAt: new Date(),
        },
      }
    );

    logger.info("bulk_requests_approved", {
      matchCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: `${result.modifiedCount} requests approved successfully.`,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Student Management ====================

/**
 * Get student list (project coordinator)
 */
export async function getStudentList(req, res) {
  try {
    const coordinator = req.coordinator; // From requireProjectCoordinator middleware

    const context = getCoordinatorContext(req);

    const filters = {
      academicYear: context.academicYear,
      school: context.school,
      program: context.program,
      regNo: req.query.regNo,
      name: req.query.name,
      specialization: req.query.specialization,
    };

    const students = await StudentService.getStudentList(filters);

    res.status(200).json({
      success: true,
      count: students.length,
      data: students,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// A regNo may have records in several contexts; coordinators act on the one in theirs

/**
 * Get student by registration number (project coordinator)
 */
export async function getStudentByRegNo(req, res) {
  try {
    const student = await StudentService.getStudentByRegNo(req.params.regNo, coordinatorScope(req));

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // Verify student belongs to coordinator's program
    const coordinator = req.coordinator;
    if (
      student.school !== coordinator.school ||
      student.program !== coordinator.program ||
      student.academicYear !== coordinator.academicYear
    ) {
      return res.status(403).json({
        success: false,
        message: "You can only view students from your program",
      });
    }

    res.status(200).json({
      success: true,
      data: student,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Create individual student (project coordinator)
 */
export async function createStudent(req, res) {
  try {
    const coordinator = req.coordinator;
    const { regNo, name, emailId, phoneNumber } = req.body;

    // Check if student already exists
    const existing = await StudentService.getStudentByRegNo(regNo, coordinatorScope(req));
    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Student with registration number ${regNo} already exists`,
      });
    }

    // Use bulk upload with single student
    const result = await StudentService.uploadStudents(
      [{ regNo, name, emailId, phoneNumber }],
      coordinator.academicYear,
      coordinator.school,
      coordinator.program,
      req.user._id
    );

    if (result.created === 1) {
      const student = await StudentService.getStudentByRegNo(regNo, coordinatorScope(req));

      res.status(201).json({
        success: true,
        message: "Student created successfully",
        data: student,
      });
    } else {
      res.status(400).json({
        success: false,
        message: result.details[0]?.error || "Failed to create student",
      });
    }
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Bulk upload students (project coordinator)
 */
export async function uploadStudents(req, res) {
  try {
    const coordinator = req.coordinator;
    const { students } = req.body;

    if (!Array.isArray(students) || students.length === 0) {
      return res.status(400).json({
        success: false,
        message: "students array is required and cannot be empty",
      });
    }

    if (!uploadMatchesContext(students, req)) {
      return res.status(400).json({ success: false, message: "Every student row must match the selected school, programme and academic term." });
    }
    const result = await StudentService.uploadStudents(
      students,
      coordinator.academicYear,
      coordinator.school,
      coordinator.program,
      req.user._id
    );

    res.status(200).json({
      success: true,
      message: `Bulk upload completed. Created: ${result.created}, Updated: ${result.updated}, Errors: ${result.errors}`,
      data: result,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Update student (project coordinator)
 */
export async function updateStudent(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can update students.",
      });
    }

    const coordinator = req.coordinator;
    const student = await StudentService.getStudentByRegNo(req.params.regNo, coordinatorScope(req));

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // Verify student belongs to coordinator's program
    if (
      student.school !== coordinator.school ||
      student.program !== coordinator.program ||
      student.academicYear !== coordinator.academicYear
    ) {
      return res.status(403).json({
        success: false,
        message: "You can only update students from your program",
      });
    }

    const updatedStudent = await StudentService.updateStudent(
      req.params.regNo,
      req.body,
      req.user._id, coordinatorScope(req)
    );

    res.status(200).json({
      success: true,
      message: "Student updated successfully",
      data: updatedStudent,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Delete student (project coordinator)
 */
export async function deleteStudent(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can delete students.",
      });
    }

    const coordinator = req.coordinator;
    const student = await StudentService.getStudentByRegNo(req.params.regNo, coordinatorScope(req));

    if (!student) {
      return res.status(404).json({
        success: false,
        message: "Student not found",
      });
    }

    // Verify student belongs to coordinator's program
    if (
      student.school !== coordinator.school ||
      student.program !== coordinator.program ||
      student.academicYear !== coordinator.academicYear
    ) {
      return res.status(403).json({
        success: false,
        message: "You can only delete students from your program",
      });
    }

    await StudentService.deleteStudent(req.params.regNo, req.user._id, coordinatorScope(req));

    res.status(200).json({
      success: true,
      message: "Student deleted successfully",
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Project Management ====================

export async function getProjectList(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const filters = { ...req.query, ...context };
    if (req.query.academicYear) filters.academicYear = req.query.academicYear;

    const projects = await ProjectService.getProjectList(filters);

    res.status(200).json({
      success: true,
      data: projects,
      count: projects.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function createProject(req, res) {
  try {
    const context = coordinatorScope(req);

    // Apply context
    req.body.academicYear = context.academicYear;
    req.body.school = context.school;
    req.body.program = context.program;

    // Validate guide faculty exists and belongs to same dept
    const normalizedGuideId = req.body.guideFacultyEmpId ? String(req.body.guideFacultyEmpId).trim() : null;
    const guide = await Faculty.findOne({
      employeeId: normalizedGuideId,
    });

    if (!guide) {
      return res.status(404).json({
        success: false,
        message: "Guide faculty not found.",
      });
    }


    // Validate specialization match
    /*
    if (guide.specialization !== req.body.specialization) {
      return res.status(400).json({
        success: false,
        message: `Specialization mismatch. Guide specializes in ${guide.specialization}, but project requires ${req.body.specialization}.`,
      });
    }
    */

    const project = await ProjectService.createProject(req.body, req.user._id);

    logger.info("project_created_by_coordinator", {
      projectId: project._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(201).json({
      success: true,
      message: "Project created successfully.",
      data: project,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function createProjectsBulk(req, res) {
  try {
    const { projects, ignoreDepartmentMismatch } = req.body;

    if (!Array.isArray(projects) || projects.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Projects array is required and cannot be empty.",
      });
    }

    const context = coordinatorScope(req);
    if (!uploadMatchesContext(projects, req)) {
      return res.status(400).json({ success: false, message: "Every project row must match the selected school, programme and academic term." });
    }

    const enrichedProjects = projects.map(project => ({ ...project, ...context }));

    const result = await ProjectService.bulkCreateProjects(enrichedProjects, req.user._id, {
      ignoreDepartmentMismatch: ignoreDepartmentMismatch === true || ignoreDepartmentMismatch === "true"
    });

    // Send response immediately — don't block on email notifications
    res.status(200).json({
      success: true,
      message: `Bulk creation complete: ${result.created} created, ${result.failed} errors.`,
      data: result,
    });

    // Fire-and-forget: send email notifications to guides for failed projects
    // This runs AFTER the response has been sent to the client
    if (result.errors && result.errors.length > 0) {
      const uploaderEmail = req.user.emailId;
      const uploaderName = req.user.name;

      // Use an async IIFE so errors don't crash the process
      (async () => {
        try {
          const emailResults = { sent: 0, failed: 0 };

          // Group errors by guide faculty employee ID
          const errorsByGuide = {};
          for (const error of result.errors) {
            const guideEmpId = error.guideFacultyEmpId;
            if (guideEmpId) {
              if (!errorsByGuide[guideEmpId]) {
                errorsByGuide[guideEmpId] = [];
              }
              errorsByGuide[guideEmpId].push(error);
            }
          }

          // Fetch all guides in one query instead of one-by-one
          const guideEmpIds = Object.keys(errorsByGuide);
          const guides = await Faculty.find({ employeeId: { $in: guideEmpIds } }).lean();
          const guideByEmpId = new Map(guides.map(g => [g.employeeId, g]));

          for (const [guideEmpId, errors] of Object.entries(errorsByGuide)) {
            try {
              const guide = guideByEmpId.get(guideEmpId);
              if (guide && guide.emailId) {
                const uploadContext = {
                  school: context.school,
                  program: context.program,
                  year: context.academicYear,
                };

                const emailSent = await EmailService.sendProjectUploadErrorNotification(
                  guide.emailId,
                  guide.name,
                  uploaderEmail,
                  uploaderName,
                  errors,
                  uploadContext
                );

                if (emailSent) emailResults.sent++;
                else emailResults.failed++;
              }
            } catch (emailError) {
              logger.error("bulk_upload_email_notification_error", {
                guideEmpId,
                error: emailError.message,
              });
              emailResults.failed++;
            }
          }

          logger.info("bulk_upload_email_notifications_sent", {
            totalErrors: result.errors.length,
            emailsSent: emailResults.sent,
            emailsFailed: emailResults.failed,
          });
        } catch (bgError) {
          logger.error("bulk_upload_background_email_error", {
            error: bgError.message,
          });
        }
      })();
    }
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function updateProject(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can edit projects.",
      });
    }

    const { id } = req.params;
    const project = await Project.findById(id);

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!verifyContext(project, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Project not in your program.",
      });
    }

    const updated = await ProjectService.updateProjectDetails(
      id,
      req.body,
      null,
      req.user._id
    );

    res.status(200).json({
      success: true,
      message: "Project updated successfully.",
      data: updated.project,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function deleteProject(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can delete projects.",
      });
    }

    const { id } = req.params;
    await ProjectService.deleteProject(id, req.user._id);

    res.status(200).json({
      success: true,
      message: "Project deleted successfully.",
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Guide Assignment ====================

export async function assignGuide(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can assign guides.",
      });
    }

    const { projectId } = req.params;
    const { guideFacultyEmpId } = req.body;

    const project = await Project.findById(projectId);
    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!verifyContext(project, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Project not in your program.",
      });
    }

    // Validate guide faculty
    const normalizedGuideId = guideFacultyEmpId ? String(guideFacultyEmpId).trim() : null;
    const guide = await Faculty.findOne({ employeeId: normalizedGuideId });

    if (!guide) {
      return res.status(404).json({
        success: false,
        message: "Guide faculty not found in database.",
      });
    }


    // Validate specialization match
    /*
    if (guide.specialization !== project.specialization) {
      return res.status(400).json({
        success: false,
        message: `Specialization mismatch blocked. Guide specializes in ${guide.specialization}, but project requires ${project.specialization}.`,
      });
    }
    */

    // Check max projects per guide
    const config = await ProgramConfig.findOne(getCoordinatorContext(req));
    if (config?.maxProjectsPerGuide) {
      const projectCount = await Project.countDocuments({
        guideFaculty: guide._id,
        status: "active",
        ...getCoordinatorContext(req),
      });

      if (projectCount >= config.maxProjectsPerGuide) {
        return res.status(400).json({
          success: false,
          message: `Guide already has maximum ${config.maxProjectsPerGuide} projects assigned.`,
        });
      }
    }

    project.guideFaculty = guide._id;
    await project.save();

    logger.info("guide_assigned_by_coordinator", {
      projectId,
      guideFacultyId: guide._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Guide assigned successfully.",
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function reassignGuide(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can reassign guides.",
      });
    }

    const { projectId } = req.params;
    const { newGuideFacultyEmpId, reason } = req.body;

    const project = await Project.findById(projectId);
    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!verifyContext(project, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Project not in your program.",
      });
    }

    // Validate new guide
    const newGuide = await Faculty.findOne({
      employeeId: newGuideFacultyEmpId,
    });

    if (!newGuide) {
      return res.status(404).json({
        success: false,
        message: "New guide faculty not found in database.",
      });
    }


    // Validate specialization match
    /*
    if (newGuide.specialization !== project.specialization) {
      return res.status(400).json({
        success: false,
        message: `Specialization mismatch blocked. New guide specializes in ${newGuide.specialization}, but project requires ${project.specialization}.`,
      });
    }
    */

    // Check max projects per guide using LIVE config (same as assignGuide)
    const config = await ProgramConfig.findOne(getCoordinatorContext(req));
    if (config?.maxProjectsPerGuide) {
      const projectCount = await Project.countDocuments({
        guideFaculty: newGuide._id,
        status: "active",
        ...getCoordinatorContext(req),
      });

      if (projectCount >= config.maxProjectsPerGuide) {
        return res.status(400).json({
          success: false,
          message: `Guide already has the maximum allowed projects (${config.maxProjectsPerGuide}). Please increase the limit in Team Settings or choose a different guide.`,
        });
      }
    }

    const oldGuideFacultyId = project.guideFaculty;

    // A continued project must keep its ID so the other years can resolve its marks.
    if (project.continuation || await Project.exists({ "continuation.fromProject": project._id })) {
      project.guideFaculty = newGuide._id;
      project.history.push({
        action: "guide_reassigned", previousGuideFaculty: oldGuideFacultyId, newGuideFaculty: newGuide._id,
        reason, performedBy: req.user._id,
      });
      await project.save();
      return res.json({ success: true, message: "Guide reassigned successfully.", data: {
        oldProjectId: project._id, newProjectId: project._id, newGuideName: newGuide.name,
      } });
    }

    // Mark current project as inactive
    project.status = "inactive";
    project.history = project.history || [];
    project.history.push({
      action: "guide_reassigned",
      previousGuideFaculty: oldGuideFacultyId,
      newGuideFaculty: newGuide._id,
      reason,
      performedBy: req.user._id,
      performedAt: new Date(),
    });
    await project.save();

    // Create new active project
    const newProject = new Project({
      ...project.toObject(),
      _id: new mongoose.Types.ObjectId(),
      guideFaculty: newGuide._id,
      status: "active",
      previousProjectId: project._id,
      history: [
        {
          action: "created_from_reassignment",
          previousProject: project._id,
          previousGuide: oldGuideFacultyId,
          currentGuide: newGuide._id,
          reason,
          performedBy: req.user._id,
          performedAt: new Date(),
        },
      ],
    });

    await newProject.save();

    logger.info("guide_reassigned_by_coordinator", {
      oldProjectId: projectId,
      newProjectId: newProject._id,
      oldGuide: oldGuideFacultyId,
      newGuide: newGuide._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message:
        "Guide reassigned successfully. Old project marked inactive, new project created.",
      data: {
        oldProjectId: project._id,
        newProjectId: newProject._id,
        newGuideName: newGuide.name,
      },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Panel Management ====================

export async function createPanel(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const { memberEmployeeIds, venue, dateTime } = req.body;

    // Validate all panel members exist and belong to dept
    const members = await Faculty.find({
      employeeId: { $in: memberEmployeeIds },
    });

    if (members.length !== memberEmployeeIds.length) {
      return res.status(404).json({
        success: false,
        message: "One or more faculty members not found in database.",
      });
    }

    // Verify all members are from same dept
    const invalidMembers = members.filter(
      (m) => !verifyContext(m, req.coordinator)
    );
    if (invalidMembers.length > 0) {
      return res.status(400).json({
        success: false,
        message: "All panel members must be from the same program.",
        invalidMembers: invalidMembers.map((m) => m.employeeId),
      });
    }

    req.body.academicYear = context.academicYear;
    req.body.school = context.school;
    req.body.program = context.program;

    const panel = await PanelService.createPanel(req.body, req.user._id);

    logger.info("panel_created_by_coordinator", {
      panelId: panel._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(201).json({
      success: true,
      message: "Panel created successfully.",
      data: panel,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function autoCreatePanels(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const { panelSize, facultyList, venue } = req.body;

    const result = await PanelService.autoCreatePanels(
      context.academicYear,
      context.school,
      context.program,
      panelSize || null,
      req.user._id,
      facultyList,
      venue
    );

    res.status(200).json({
      success: true,
      message: `Auto-created ${result.panelsCreated} panels.`,
      data: result,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function createPanelsBulk(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const { panels } = req.body;

    if (!Array.isArray(panels) || panels.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Panels array is required and cannot be empty",
      });
    }

    const results = {
      created: 0,
      errors: 0,
      details: [],
    };

    for (let i = 0; i < panels.length; i++) {
      try {
        const panelData = {
          ...panels[i],
          academicYear: context.academicYear,
          school: context.school,
          program: context.program,
        };
        await PanelService.createPanel(panelData, req.user._id);
        results.created++;
      } catch (error) {
        results.errors++;
        results.details.push({
          row: i + 1,
          error: error.message,
        });
      }
    }

    res.status(200).json({
      success: true,
      message: `Bulk creation complete: ${results.created} panels created, ${results.errors} errors.`,
      data: results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getPanelList(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const filters = { ...req.query, ...context };
    if (req.query.academicYear) filters.academicYear = req.query.academicYear;

    const panels = await PanelService.getPanelList(filters);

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

export async function updatePanelMembers(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can edit panels.",
      });
    }

    const { id } = req.params;
    const { memberEmployeeIds } = req.body;

    const panel = await Panel.findById(id);
    if (!panel) {
      return res.status(404).json({
        success: false,
        message: "Panel not found.",
      });
    }

    if (!verifyContext(panel, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Panel not in your program.",
      });
    }

    // Validate new members
    const members = await Faculty.find({
      employeeId: { $in: memberEmployeeIds },
    });

    if (members.length !== memberEmployeeIds.length) {
      return res.status(404).json({
        success: false,
        message: "One or more faculty members not found in database.",
      });
    }

    const invalidMembers = members.filter(
      (m) => !verifyContext(m, req.coordinator)
    );
    if (invalidMembers.length > 0) {
      return res.status(400).json({
        success: false,
        message: "All panel members must be from the same program.",
      });
    }

    // Update panel members (not creating new panel)
    panel.members = members.map((m) => ({
      faculty: m._id,
    }));

    panel.history = panel.history || [];
    panel.history.push({
      action: "members_updated",
      performedBy: req.user._id,
      performedAt: new Date(),
    });

    await panel.save();

    logger.info("panel_members_updated_by_coordinator", {
      panelId: id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Panel members updated successfully.",
      data: panel,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function deletePanel(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can delete panels.",
      });
    }

    const { id } = req.params;
    const panel = await Panel.findById(id);

    if (!panel) {
      return res.status(404).json({
        success: false,
        message: "Panel not found.",
      });
    }

    if (!verifyContext(panel, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Panel not in your program.",
      });
    }

    // Check if panel assigned to any projects
    const projectCount = await Project.countDocuments({ panel: id });
    if (projectCount > 0) {
      return res.status(400).json({
        success: false,
        message: `Cannot delete panel. It is assigned to ${projectCount} projects.`,
      });
    }

    await Panel.findByIdAndDelete(id);

    logger.info("panel_deleted_by_coordinator", {
      panelId: id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Panel deleted successfully.",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getPanelSummary(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const panels = await Panel.find({
      ...context,
      isActive: true,
    }).populate("members.faculty", "name employeeId");

    const totalProjects = await Project.countDocuments({
      ...context,
    });

    const assignedProjects = await Project.countDocuments({
      ...context,
      panel: { $ne: null },
    });

    const totalPanels = panels.length;

    const facultySet = new Set();
    panels.forEach((p) => {
      p.members.forEach((m) => {
        if (m.faculty) facultySet.add(m.faculty._id.toString());
      });
    });

    const avgFacultyPerPanel =
      totalPanels > 0
        ? (
          panels.reduce((sum, p) => sum + p.members.length, 0) / totalPanels
        ).toFixed(1)
        : 0;

    const avgProjectsPerPanel =
      totalPanels > 0 ? (assignedProjects / totalPanels).toFixed(1) : 0;

    res.status(200).json({
      success: true,
      data: {
        totalPanels,
        totalFaculty: facultySet.size,
        totalProjects,
        assignedProjects,
        avgFacultyPerPanel,
        avgProjectsPerPanel,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getFacultyDetailsBulk(req, res) {
  try {
    const { employeeIds } = req.body;
    const context = getCoordinatorContext(req);

    if (!Array.isArray(employeeIds) || employeeIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: "employeeIds array is required",
      });
    }

    // Only fetch faculty from same context/school?
    // Usually fetching details allows cross-department if necessary, but strictly usually
    // we only want valid faculty. Let's keep it scoped to context for safety or at least school.
    // However, existing admin implementation didn't restrict.
    // For coordinator, we should probably restrict to their school/dept or just check existence.
    // Let's rely on Faculty find.
    const faculty = await Faculty.find({
      employeeId: { $in: employeeIds },
      role: "faculty",
      // Restrict to same school is reasonable, maybe same dept too.
      // Let's stick to context to prevent unauthorized lookups.
      school: context.school,
      // program: context.program // Maybe optional if inter-disciplinary? Safest to include.
    }).select("name employeeId emailId school program specialization");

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

// ==================== Panel Assignment ====================

export async function assignPanel(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can assign panels.",
      });
    }

    const { projectId, panelId } = req.body;

    // 1. Verify existence and context ownership
    const [project, panel] = await Promise.all([
      Project.findById(projectId),
      Panel.findById(panelId),
    ]);

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!panel) {
      return res.status(404).json({
        success: false,
        message: "Panel not found.",
      });
    }

    if (
      !verifyContext(project, req.coordinator) ||
      !verifyContext(panel, req.coordinator)
    ) {
      return res.status(403).json({
        success: false,
        message: "Project and panel must be in your program.",
      });
    }

    // Validate specialization match
    if (
      panel.specializations &&
      panel.specializations.length > 0 &&
      !panel.specializations.includes(project.specialization)
    ) {
      return res.status(400).json({
        success: false,
        message: `Specialization mismatch blocked. Panel specializes in [${panel.specializations.join(
          ", "
        )}], but project requires ${project.specialization}.`,
      });
    }

    // 2. Use service to perform assignment (handles capacity, counts, etc.)
    await PanelService.assignPanelToProject(panelId, projectId, req.user._id);

    res.status(200).json({
      success: true,
      message: "Panel assigned to project successfully.",
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function bulkAssignPanels(req, res) {
  try {
    const { assignments } = req.body;
    if (!Array.isArray(assignments) || assignments.length === 0) {
      return res.status(400).json({ success: false, message: "No assignments provided." });
    }

    const result = await PanelService.bulkAssignPanelsToProjects(assignments, req.user._id, req.coordinator);

    res.status(200).json({
      success: true,
      message: `Bulk assignment completed. ${result.assignedCount} assigned, ${result.errors} failed.`,
      data: result
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message || "Failed to bulk assign panels."
    });
  }
}

export async function assignReviewPanel(req, res) {
  try {
    let { projectId, reviewType, panelId, memberEmployeeIds } = req.body;
    const context = getCoordinatorContext(req);

    let targetPanelId = panelId;

    // Case 1: Create Temp Panel (Change Faculty)
    if (memberEmployeeIds && memberEmployeeIds.length > 0) {
      const newPanel = await PanelService.createPanel(
        {
          memberEmployeeIds,
          academicYear: context.academicYear,
          school: context.school,
          program: context.program,
          venue: "TBD (Review Panel)",
          specializations: [], // Temp panel
          type: "temporary",
        },
        req.user._id
      );
      targetPanelId = newPanel._id;
    } else if (!targetPanelId) {
      return res.status(400).json({
        success: false,
        message:
          "Either panelId or memberEmployeeIds must be provided for review panel assignment.",
      });
    }

    const [project, panel] = await Promise.all([
      Project.findById(projectId),
      Panel.findById(targetPanelId),
    ]);

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!panel) {
      return res.status(404).json({
        success: false,
        message: "Panel not found.",
      });
    }

    if (
      !verifyContext(project, req.coordinator) ||
      !verifyContext(panel, req.coordinator)
    ) {
      return res.status(403).json({
        success: false,
        message: "Project and panel must be in your program.",
      });
    }

    // Specialization check skipped for manual review panel assignment as per requirement
    /*
    if (
      panel.specializations &&
      panel.specializations.length > 0 &&
      !panel.specializations.includes(project.specialization)
    ) {
      return res.status(400).json({
        success: false,
        message: `Specialization mismatch blocked. Panel specializes in [${panel.specializations.join(", ")}], but project requires ${project.specialization}.`,
      });
    }
    */

    // Validate review type exists in marking schema
    const schema = await MarkingSchema.findOne(getCoordinatorContext(req));
    const validReview = schema && resolveReview(schema.reviews, reviewType);

    if (!validReview) {
      return res.status(400).json({
        success: false,
        message: `Invalid review type: ${reviewType}`,
        validReviews: schema?.reviews.map((r) => r.reviewName) || [],
      });
    }

    reviewType = validReview.reviewName;

    // Update or add review panel
    project.reviewPanels = project.reviewPanels || [];
    const existingIdx = project.reviewPanels.findIndex(
      (rp) => reviewNamesMatch(rp.reviewType, reviewType)
    );

    if (existingIdx >= 0) {
      project.reviewPanels[existingIdx].reviewType = reviewType;
      project.reviewPanels[existingIdx].panel = targetPanelId;
      project.reviewPanels[existingIdx].assignedBy = req.user._id;
      project.reviewPanels[existingIdx].assignedAt = new Date();
    } else {
      project.reviewPanels.push({
        reviewType,
        panel: targetPanelId,
        assignedBy: req.user._id,
        assignedAt: new Date(),
      });
    }

    await project.save();

    logger.info("review_panel_assigned_by_coordinator", {
      projectId,
      reviewType,
      panelId: targetPanelId,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: `Panel assigned to ${reviewType} successfully.`,
      data: { projectId, reviewType, panelId: targetPanelId },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function autoAssignPanels(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const { buffer } = req.body;

    const result = await PanelService.autoAssignPanels(
      context.academicYear,
      context.school,
      context.program,
      buffer || 0,
      req.user._id
    );

    res.status(200).json({
      success: true,
      message: `Auto-assigned panels to ${result.projectsAssigned} projects.`,
      data: result,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function reassignPanel(req, res) {
  try {
    const { projectId, panelId, memberEmployeeIds, reason, scope, reviewType, ignoreSpecialization } = req.body;
    const { academicYear, school, program } = req.coordinator;

    if (!projectId) {
      return res
        .status(400)
        .json({ success: false, message: "Project ID is required." });
    }
    if (!reason) {
      return res
        .status(400)
        .json({ success: false, message: "Reason is required." });
    }

    const project = await Project.findById(projectId).select("school program academicYear").lean();
    if (!project || !verifyContext(project, req.coordinator)) {
      return res.status(403).json({ success: false, message: "Project not in your programme and academic year." });
    }

    let targetPanelId = panelId;

    // Case 1: Create Temp Panel (Change Faculty)
    if (memberEmployeeIds && memberEmployeeIds.length > 0) {
      // Create a new panel
      const newPanel = await PanelService.createPanel(
        {
          memberEmployeeIds,
          academicYear,
          school,
          program,
          venue: "TBD (Reassignment)",
          specializations: [], // Temp panel, skip strict specialization
          type: "temporary",
        },
        req.user._id
      );

      targetPanelId = newPanel._id;
    }
    // Case 2: Existing Panel
    else if (!targetPanelId) {
      return res.status(400).json({
        success: false,
        message:
          "Either panelId (for existing panel) or memberEmployeeIds (for new panel) must be provided.",
      });
    }

    // Perform reassignment
    // Perform reassignment using updateProjectDetails to support scope and reviewType reviews
    const updates = {
      panelId: targetPanelId,
      assignmentScope: scope,
      reviewType: reviewType,
      ignoreSpecialization: ignoreSpecialization
    };

    // Pass reason if supported or just for logging? modify updateProjectDetails if needed later
    // For now we use the robust update function
    await ProjectService.updateProjectDetails(
      projectId,
      updates,
      null, // No student updates
      req.user._id
    );

    res.status(200).json({
      success: true,
      message: "Panel reassigned successfully.",
      data: { projectId, newPanelId: targetPanelId },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Team Operations ====================

export async function mergeTeams(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can merge teams.",
      });
    }

    const { projectId1, projectId2, reason } = req.body;

    const [project1, project2] = await Promise.all([
      Project.findById(projectId1).populate("students"),
      Project.findById(projectId2).populate("students"),
    ]);

    if (!project1 || !project2) {
      return res.status(404).json({
        success: false,
        message: "One or both projects not found.",
      });
    }

    if (
      !verifyContext(project1, req.coordinator) ||
      !verifyContext(project2, req.coordinator)
    ) {
      return res.status(403).json({
        success: false,
        message: "Both projects must be in your program.",
      });
    }

    await ProjectService.assertProjectsCanMerge([project1, project2]);
    // Check team size limits
    const config = await ProgramConfig.findOne(getCoordinatorContext(req));
    const mergedSize = project1.students.length + project2.students.length;

    if (config && mergedSize > config.maxTeamSize) {
      return res.status(400).json({
        success: false,
        message: `Merged team size (${mergedSize}) exceeds maximum (${config.maxTeamSize}).`,
      });
    }

    // Merge students
    project1.students.push(...project2.students);
    project1.teamSize = mergedSize;
    project1.history = project1.history || [];
    project1.history.push({
      action: "team_merged",
      mergedWithProject: project2._id,
      reason,
      performedBy: req.user._id,
      performedAt: new Date(),
    });

    // Deactivate project2
    project2.status = "inactive";
    project2.history = project2.history || [];
    project2.history.push({
      action: "merged_into_another_project",
      mergedIntoProject: project1._id,
      reason,
      performedBy: req.user._id,
      performedAt: new Date(),
    });

    await Promise.all([project1.save(), project2.save()]);

    logger.info("teams_merged_by_coordinator", {
      project1: projectId1,
      project2: projectId2,
      newTeamSize: mergedSize,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Teams merged successfully.",
      data: {
        mergedProjectId: project1._id,
        inactiveProjectId: project2._id,
        newTeamSize: mergedSize,
      },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function splitTeam(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can split teams.",
      });
    }

    const { projectId, studentIds, reason } = req.body;

    const project = await Project.findById(projectId).populate("students");

    if (!project) {
      return res.status(404).json({
        success: false,
        message: "Project not found.",
      });
    }

    if (!verifyContext(project, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Project not in your program.",
      });
    }

    // Validate team sizes after split
    const config = await ProgramConfig.findOne(getCoordinatorContext(req));
    const remainingSize = project.students.length - studentIds.length;

    if (config) {
      if (
        studentIds.length < config.minTeamSize ||
        studentIds.length > config.maxTeamSize
      ) {
        return res.status(400).json({
          success: false,
          message: `New team size (${studentIds.length}) must be between ${config.minTeamSize} and ${config.maxTeamSize}.`,
        });
      }

      if (
        remainingSize < config.minTeamSize ||
        remainingSize > config.maxTeamSize
      ) {
        return res.status(400).json({
          success: false,
          message: `Remaining team size (${remainingSize}) must be between ${config.minTeamSize} and ${config.maxTeamSize}.`,
        });
      }
    }

    // Remove students from original project
    project.students = project.students.filter(
      (s) => !studentIds.includes(s._id.toString())
    );
    project.teamSize = remainingSize;
    project.history = project.history || [];
    project.history.push({
      action: "team_split",
      studentsRemoved: studentIds,
      reason,
      performedBy: req.user._id,
      performedAt: new Date(),
    });

    await project.save();

    logger.info("team_split_by_coordinator", {
      originalProject: projectId,
      studentsRemoved: studentIds.length,
      remainingSize,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message:
        "Team split successfully. Create a new project for the removed students.",
      data: {
        originalProjectId: project._id,
        remainingTeamSize: remainingSize,
        removedStudentIds: studentIds,
      },
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Marking Schema & Components ====================

export async function getMarkingSchema(req, res) {
  try {
    const { school, program, academicYear } = req.coordinator;
    const context = { school, program, academicYear };
    const schema = await MarkingSchema.findOne(context).lean();

    if (!schema) {
      return res.status(404).json({
        success: false,
        message: "Marking schema not found for your program.",
      });
    }

    res.status(200).json({
      success: true,
      data: schema,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function saveMarkingSchema(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can manage marking schema.",
      });
    }

    const { school, program, academicYear } = req.coordinator;
    const context = { school, program, academicYear };
    const { reviews } = req.body;

    const schema = await MarkingSchemaService.createOrUpdateMarkingSchema({ ...req.body, ...context, reviews }, req.user._id);

    logger.info("marking_schema_updated_by_coordinator", {
      schemaId: schema._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Marking schema saved successfully.",
      data: schema,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function updateMarkingSchemaDeadlines(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can update deadlines.",
      });
    }

    const { id } = req.params;
    const { deadlines } = req.body; // { reviewName: { from, to }, ... }

    const schema = await MarkingSchema.findById(id);

    if (!schema) {
      return res.status(404).json({
        success: false,
        message: "Marking schema not found.",
      });
    }

    if (!verifyContext(schema, req.coordinator)) {
      return res.status(403).json({
        success: false,
        message: "Not authorized to update this marking schema.",
      });
    }

    // Update deadlines
    schema.reviews.forEach((review) => {
      if (deadlines[review.reviewName]) {
        review.deadline = deadlines[review.reviewName];
      }
    });

    await schema.save();

    logger.info("marking_schema_deadlines_updated_by_coordinator", {
      schemaId: id,
      coordinatorId: req.coordinator._id,
    });

    res.status(200).json({
      success: true,
      message: "Deadlines updated successfully.",
      data: schema,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getComponentLibrary(req, res) {
  try {
    const { school, program, academicYear } = req.coordinator;
    const context = { school, program, academicYear };
    const library = await ComponentLibrary.findOne(context).lean();

    if (!library) {
      return res.status(404).json({
        success: false,
        message: "Component library not found.",
      });
    }

    res.status(200).json({
      success: true,
      data: library,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Program Config ====================

export async function getProgramConfig(req, res) {
  try {
    const context = getCoordinatorContext(req);
    const config = await ProgramConfig.findOne(context).lean();

    if (!config) {
      return res.status(404).json({
        success: false,
        message: "Program configuration not found.",
      });
    }

    res.status(200).json({
      success: true,
      data: config,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Broadcasts ====================

export async function getBroadcasts(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const broadcasts = await BroadcastMessage.find({
      $or: [{ targetSchools: { $size: 0 } }, { targetSchools: context.school }],
      $and: [
        {
          $or: [
            { targetPrograms: { $size: 0 } },
            { targetPrograms: context.program },
          ],
        },
      ],
    })
      .sort({ createdAt: -1 })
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

export async function createBroadcast(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const broadcast = new BroadcastMessage({
      ...req.body,
      targetSchools: [context.school],
      targetPrograms: [context.program],
      createdBy: req.user._id,
    });

    await broadcast.save();

    logger.info("broadcast_created_by_coordinator", {
      broadcastId: broadcast._id,
      coordinatorId: req.coordinator._id,
    });

    res.status(201).json({
      success: true,
      message: "Broadcast created successfully.",
      data: broadcast,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function updateBroadcast(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can update broadcasts.",
      });
    }

    const { id } = req.params;

    const broadcast = await BroadcastMessage.findById(id);

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found.",
      });
    }

    // Removed check for createdBy since only primary can edit now
    // if (broadcast.createdBy.toString() !== req.user._id.toString()) { ... }

    Object.assign(broadcast, req.body);
    await broadcast.save();

    res.status(200).json({
      success: true,
      message: "Broadcast updated successfully.",
      data: broadcast,
    });
  } catch (error) {
    res.status(400).json({
      success: false,
      message: error.message,
    });
  }
}

export async function deleteBroadcast(req, res) {
  try {
    if (!req.coordinator.isPrimary) {
      return res.status(403).json({
        success: false,
        message: "Only primary coordinator can delete broadcasts.",
      });
    }

    const { id } = req.params;

    const broadcast = await BroadcastMessage.findById(id);

    if (!broadcast) {
      return res.status(404).json({
        success: false,
        message: "Broadcast not found.",
      });
    }

    // Removed check for createdBy since only primary can delete now
    // if (broadcast.createdBy.toString() !== req.user._id.toString()) { ... }

    await BroadcastMessage.findByIdAndDelete(id);

    res.status(200).json({
      success: true,
      message: "Broadcast deleted successfully.",
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Reports ====================

export async function getOverviewReport(req, res) {
  try {
    const filters = await ReportService._resolveProgramFilter(getCoordinatorContext(req));
    const context = ReportService._buildMatchQuery(filters);
    const facultyQuery = await ReportService._buildFacultyQuery(filters);

    const [totalProjects, totalStudents, totalFaculty, totalPanels] =
      await Promise.all([
        Project.countDocuments({ ...context, status: "active" }),
        Student.countDocuments(context),
        Faculty.countDocuments(facultyQuery),
        Panel.countDocuments({ ...context, isActive: true }),
      ]);

    res.status(200).json({
      success: true,
      data: {
        totalProjects,
        totalStudents,
        totalFaculty,
        totalPanels,
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getProjectsReport(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const projects = await Project.find({ ...context, status: "active" })
      .populate("students", "regNo name")
      .populate("guideFaculty", "name employeeId")
      .populate("panel")
      .lean();

    res.status(200).json({
      success: true,
      data: projects,
      count: projects.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getMarksReport(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const students = await Student.find(context)
      .select("regNo name reviews")
      .lean();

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

export async function getPanelsReport(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const panels = await Panel.find({ ...context, isActive: true })
      .populate("members.faculty", "name employeeId")
      .lean();

    const panelsWithProjects = await Promise.all(
      panels.map(async (panel) => {
        const projectCount = await Project.countDocuments({ panel: panel._id });
        return { ...panel, projectCount };
      })
    );

    res.status(200).json({
      success: true,
      data: panelsWithProjects,
      count: panelsWithProjects.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

// ==================== Master Data & Marks ====================

export async function getAcademicYears(req, res) {
  try {
    const masterData = await MasterData.findOne().select("academicYears");
    if (!masterData) {
      return res.status(200).json({ success: true, data: [] });
    }

    // Filter active years only or all? Usually all for history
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

export async function getPrograms(req, res) {
  try {
    const { school } = req.coordinator;

    const masterData = await MasterData.findOne().lean();
    if (!masterData) {
      return res.status(200).json({ success: true, data: [] });
    }

    const programs = masterData.programs
      ? masterData.programs
        .filter(p => contextValue(canonicalContext({ school: p.school }, masterData, { strict: false }).school) === contextValue(canonicalContext({ school }, masterData, { strict: false }).school))
        .map((p) => ({ name: p.name, code: p.code }))
      : [];

    res.status(200).json({
      success: true,
      data: programs,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getProjectMarks(req, res) {
  try {
    const { id } = req.params; // project ID
    const context = getCoordinatorContext(req);

    const project = await Project.findById(id);
    if (!project) {
      return res
        .status(404)
        .json({ success: false, message: "Project not found" });
    }

    if (!verifyContext(project, req.coordinator)) {
      return res
        .status(403)
        .json({ success: false, message: "Project not in your program" });
    }

    const marks = await Marks.find({ project: id })
      .populate("faculty", "name employeeId")
      .populate("student", "regNo name")
      .sort({ student: 1, reviewType: 1 })
      .lean();

    // Group by student and Review Type
    const byStudentReview = {};

    marks.forEach((mark) => {
      if (!mark.student) return; // robustness check
      const studentId = mark.student._id.toString();
      const reviewType = mark.reviewType;
      const key = `${studentId}-${reviewType}`;

      if (!byStudentReview[key]) {
        byStudentReview[key] = {
          student: mark.student,
          reviewType: reviewType,
          guideExposed: null,
          panelMarksList: [],
        };
      }

      if (mark.facultyType === 'guide') {
        byStudentReview[key].guideExposed = {
          faculty: mark.faculty,
          totalMarks: mark.totalMarks,
          maxTotalMarks: mark.maxTotalMarks,
          isSubmitted: mark.isSubmitted,
          componentMarks: mark.componentMarks
        };
      } else if (mark.facultyType === 'panel') {
        byStudentReview[key].panelMarksList.push({
          faculty: mark.faculty,
          totalMarks: mark.totalMarks,
          maxTotalMarks: mark.maxTotalMarks,
          isSubmitted: mark.isSubmitted,
          componentMarks: mark.componentMarks
        });
      }
    });

    const results = [];
    Object.values(byStudentReview).forEach(group => {
      // Add Guide Marks
      if (group.guideExposed) {
        results.push({
          student: group.student,
          reviewType: group.reviewType,
          facultyType: 'guide',
          faculty: group.guideExposed.faculty,
          totalMarks: group.guideExposed.totalMarks,
          maxTotalMarks: group.guideExposed.maxTotalMarks,
          isSubmitted: group.guideExposed.isSubmitted,
          componentMarks: group.guideExposed.componentMarks
        });
      }

      // Add Panel Marks (Aggregated)
      if (group.panelMarksList.length > 0) {
        const submittedPanelMarks = group.panelMarksList.filter(m => m.isSubmitted);
        let panelAvg = 0;
        let panelMax = group.panelMarksList[0].maxTotalMarks;
        let isPanelSubmitted = false;
        let averagedComponents = [];

        if (submittedPanelMarks.length > 0) {
          isPanelSubmitted = true;
          const sum = submittedPanelMarks.reduce((acc, curr) => acc + curr.totalMarks, 0);
          panelAvg = sum / submittedPanelMarks.length;
          panelMax = submittedPanelMarks[0].maxTotalMarks;

          // Average Components
          if (submittedPanelMarks[0].componentMarks && submittedPanelMarks[0].componentMarks.length > 0) {
            averagedComponents = submittedPanelMarks[0].componentMarks.map(refComp => {
              const compName = refComp.componentName;
              let compSum = 0;
              submittedPanelMarks.forEach(memberMark => {
                const memberComp = memberMark.componentMarks?.find(c => c.componentName === compName);
                if (memberComp) {
                  compSum += (memberComp.componentTotal || 0);
                }
              });
              const compAvg = compSum / submittedPanelMarks.length;
              return {
                ...refComp,
                marks: parseFloat(compAvg.toFixed(2)),
                componentTotal: parseFloat(compAvg.toFixed(2)),
                subComponents: []
              };
            });
          }
        }

        results.push({
          student: group.student,
          reviewType: group.reviewType,
          facultyType: 'panel',
          faculty: { name: "Panel Average" },
          totalMarks: isPanelSubmitted ? parseFloat(panelAvg.toFixed(2)) : 0,
          maxTotalMarks: isPanelSubmitted ? panelMax : (group.panelMarksList[0]?.maxTotalMarks || 100),
          isSubmitted: isPanelSubmitted,
          componentMarks: averagedComponents
        });
      }
    });

    res.status(200).json({
      success: true,
      data: results,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getFacultyWorkloadReport(req, res) {
  try {
    const filters = await ReportService._resolveProgramFilter(getCoordinatorContext(req));
    const context = ReportService._buildMatchQuery(filters);
    const facultyQuery = await ReportService._buildFacultyQuery(filters);

    const faculty = await Faculty.find(facultyQuery)
      .select("name employeeId")
      .lean();

    const workload = await Promise.all(
      faculty.map(async (f) => {
        const [asGuide, asPanelMember] = await Promise.all([
          Project.countDocuments({ ...context, guideFaculty: f._id, status: "active" }),
          Panel.countDocuments({ ...context, "members.faculty": f._id, isActive: true }),
        ]);

        return {
          ...f,
          projectsAsGuide: asGuide,
          panelsAsMember: asPanelMember,
        };
      })
    );

    res.status(200).json({
      success: true,
      data: workload,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getReportData(req, res) {
  try {
    const { type } = req.query;
    const context = getCoordinatorContext(req);

    // Map 'program' to 'programme' for ReportService compatibility
    // ReportService._buildMatchQuery expects 'programme', not 'program'
    const filters = {
      ...req.query,
      school: context.school,
      programme: context.program,  // Note: changing 'program' to 'programme'
      year: context.academicYear
    };

    console.log(`[COORDINATOR REPORT] Generating report ${type} for context:`, filters);

    const reportData = await ReportService.generateReport(type, filters);

    res.status(200).json({
      success: true,
      data: reportData,
    });
  } catch (error) {
    console.error("Report generation error:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

export async function getStudentPerformanceReport(req, res) {
  try {
    const context = getCoordinatorContext(req);

    const students = await Student.find(context)
      .select("regNo name reviews PAT requiresContribution contributionType")
      .lean();

    // Process to calculate totals
    const performance = students.map((student) => {
      let processedReviews = {};
      if (student.reviews instanceof Map) {
        processedReviews = Object.fromEntries(student.reviews);
      } else {
        processedReviews = student.reviews || {};
      }

      let totalMarks = 0;
      Object.values(processedReviews).forEach((review) => {
        if (review.marks) {
          Object.values(review.marks).forEach((mark) => {
            totalMarks += Number(mark) || 0;
          });
        }
      });

      return {
        regNo: student.regNo,
        name: student.name,
        totalMarks,
        PAT: student.PAT,
        requiresContribution: student.requiresContribution,
        contributionType: student.contributionType,
        reviews: processedReviews,
      };
    });

    res.status(200).json({
      success: true,
      data: performance,
      count: performance.length,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
}

/**
 * Request access to restricted features
 * @route POST /api/coordinator/request-access
 */
export const requestAccess = async (req, res) => {
  try {
    const { reason, featureName, priority } = req.body;
    const coordinatorId = req.user._id;
    const coordinatorContext = req.coordinator || {
      school: req.user?.school || "Unknown",
      program: Array.isArray(req.user?.program)
        ? req.user.program[0] || "Unknown"
        : req.user?.program || "Unknown",
    };

    const normalizedProgram = Array.isArray(coordinatorContext.program)
      ? coordinatorContext.program[0] || "Unknown"
      : coordinatorContext.program || "Unknown";

    // Create a new Access Request record using the actual coordinator assignment context.
    const newRequest = await AccessRequest.create({
      featureName,
      reason,
      priority: priority || "medium",
      requiredDeadline: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      requestedBy: coordinatorId,
      school: coordinatorContext.school || "Unknown",
      program: normalizedProgram,
      status: "pending",
    });

    console.log(
      `Access requested by ${coordinatorId} for ${featureName}: ${reason}`
    );

    res.status(200).json({
      success: true,
      message: "Access request submitted successfully",
      data: newRequest,
    });
  } catch (error) {
    console.error("Error requesting access:", error);
    res.status(500).json({
      success: false,
      message: "Failed to submit access request",
      error: error.message,
    });
  }
};
