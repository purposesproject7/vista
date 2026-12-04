import { reviewNamesMatch } from "../utils/reviewIdentity.js";
import { canonicalContext, readMasterContext } from "../utils/academicContext.js";
import Marks from "../models/marksSchema.js";
import Student from "../models/studentSchema.js";
import Faculty from "../models/facultySchema.js";
import Project from "../models/projectSchema.js";
import {
  assertReviewable,
  getFacultyTypeForProject,
} from "../utils/facultyHelpers.js";
import { logger } from "../utils/logger.js";

export class MarksService {
  /**
   * Submit marks for a student
   */
  static async submitMarks(facultyId, data) {
    const {
      student,
      project,
      reviewType: requestedReviewType,
      componentMarks,
      totalMarks,
      maxTotalMarks,
      remarks,
      pptApproved,
      sdgGoal,
    } = data;

    // Determine faculty type
    const { facultyType, project: projectDoc, review, reviewType, assignedPanel } = await getFacultyTypeForProject(
      facultyId,
      project,
      requestedReviewType,
      data.facultyType
    );

    await assertReviewable(projectDoc);

    // Check for existing marks
    let existingMarks;
    if (facultyType === 'guide') {
      existingMarks = await Marks.findOne({
        student,
        project,
        reviewType,
        facultyType: 'guide',
      });
    } else {
      existingMarks = await Marks.findOne({
        student,
        project,
        reviewType,
        faculty: facultyId,
      });
    }

    if (existingMarks && existingMarks.isSubmitted && String(existingMarks.faculty) === String(facultyId)) {
      throw new Error(
        "Marks already submitted for this review. Use update endpoint."
      );
    }

    // Get student and faculty context
    const [studentDoc, facultyDoc, projectDocFull] = await Promise.all([
      Student.findById(student),
      Faculty.findById(facultyId),
      Project.findById(project)
    ]);

    if (!studentDoc || !facultyDoc || !projectDocFull) {
      throw new Error("Student, Faculty, or Project not found.");
    }

    await this.validateStudentProject(studentDoc, projectDocFull);
    this.validateScores(data, review);

    // --- PPT Approval Check (Panel Only) ---
    if (facultyType === 'panel' && (!review || review.pptRequired)) {
      const pptApproval = projectDocFull.pptApprovals?.find(p => reviewNamesMatch(p.reviewType, reviewType));
      if (!pptApproval || !pptApproval.isApproved) {
        throw new Error(`PPT Approval Pending. Guide must approve the PPT before panel can enter marks.`);
      }
    }

    // A mark belongs to the team's evaluation context (the rubric it was
    // graded on), not the student's home programme or the faculty's.
    const { school, program } = projectDocFull;

    if (!studentDoc.academicYear) {
      throw new Error("Student profile incomplete: Academic Year missing.");
    }

    const panel = facultyType === "panel" ? assignedPanel?._id : undefined;

    // Create or update marks
    let marks;
    if (existingMarks) {
      marks = existingMarks;
      marks.faculty = facultyId;
      marks.panel = panel;
      marks.school = school;
      marks.program = program;
      marks.academicYear = studentDoc.academicYear;
      marks.componentMarks = componentMarks;
      marks.totalMarks = totalMarks;
      marks.maxTotalMarks = maxTotalMarks;
      marks.remarks = remarks;
      marks.isSubmitted = true;
      marks.submittedAt = new Date();
    } else {
      marks = new Marks({
        student,
        project,
        reviewType,
        faculty: facultyId,
        facultyType,
        panel,
        academicYear: studentDoc.academicYear,
        school,
        program,
        componentMarks,
        totalMarks,
        maxTotalMarks,
        remarks,
        isSubmitted: true,
        submittedAt: new Date(),
      });
    }

    try {
      await marks.save();
    } catch (err) {
      // Handle race condition where multiple requests are sent concurrently (e.g. frontend double click)
      if (err.message && (err.message.includes('Guide has already submitted marks') || err.code === 11000)) {
        const query = facultyType === 'guide' 
          ? { student, project, reviewType, facultyType: 'guide' }
          : { student, project, reviewType, faculty: facultyId };
        const existing = await Marks.findOne(query);
        if (existing && String(existing.faculty) === String(facultyId)) {
          // If the exact same mark was already saved by us concurrently, treat as success.
          logger.info("Race condition: duplicate marks submission ignored.", { student, project, facultyId });
          // Note: we don't update PAT or PPT approvals again since the concurrent request already did.
          return existing;
        }
      }
      throw err;
    }

    // Update student marks references and check PAT
    const updateField = facultyType === "guide" ? "guideMarks" : "panelMarks";
    
    const hasPat = await Marks.exists({ student, remarks: /\[PAT\]/i });

    await Student.findByIdAndUpdate(student, {
      $addToSet: { [updateField]: marks._id },
      PAT: !!hasPat
    });

    // If guide is submitting, update PPT approval and SDG goal
    if (facultyType === 'guide') {
      let projectUpdated = false;
      if (pptApproved) {
        const existingApprovalIndex = projectDocFull.pptApprovals.findIndex(
          (a) => reviewNamesMatch(a.reviewType, reviewType)
        );

        if (existingApprovalIndex > -1) {
          projectDocFull.pptApprovals[existingApprovalIndex].isApproved = true;
          projectDocFull.pptApprovals[existingApprovalIndex].approvedBy = facultyId;
          projectDocFull.pptApprovals[existingApprovalIndex].approvedAt = new Date();
        } else {
          projectDocFull.pptApprovals.push({
            reviewType: reviewType,
            isApproved: true,
            approvedBy: facultyId,
            approvedAt: new Date(),
          });
        }
        projectUpdated = true;
      }
      if (sdgGoal) {
        projectDocFull.sdgGoal = sdgGoal;
        projectUpdated = true;
      }
      if (projectUpdated) {
        await projectDocFull.save();
      }
    }

    logger.info("marks_submitted", {
      marksId: marks._id,
      facultyId,
      studentId: student,
      projectId: project,
      reviewType,
      facultyType,
    });

    return marks;
  }

  /**
   * Update marks
   */
  static async updateMarks(marksId, facultyId, updates) {
    const marks = await Marks.findOne({
      _id: marksId,
      faculty: facultyId,
    });

    if (!marks) {
      throw new Error(
        "Marks not found or you don't have permission to update."
      );
    }

    const student = await Student.findById(marks.student).select("school program academicYear");
    if (!student) throw new Error("Student not found.");
    const assignment = await getFacultyTypeForProject(facultyId, marks.project, marks.reviewType, marks.facultyType);
    await assertReviewable(assignment.project);
    await this.validateStudentProject(student, assignment.project);
    this.validateScores({ componentMarks: marks.componentMarks, totalMarks: marks.totalMarks, maxTotalMarks: marks.maxTotalMarks, ...updates }, assignment.review);
    marks.reviewType = assignment.reviewType;
    // The team's evaluation context, as on creation
    marks.school = assignment.project.school;
    marks.program = assignment.project.program;
    marks.academicYear = student.academicYear;

    // Update allowed fields
    if (updates.componentMarks) marks.componentMarks = updates.componentMarks;
    if (updates.totalMarks !== undefined) marks.totalMarks = updates.totalMarks;
    if (updates.maxTotalMarks !== undefined)
      marks.maxTotalMarks = updates.maxTotalMarks;
    if (updates.remarks !== undefined) marks.remarks = updates.remarks;

    marks.isSubmitted = true;
    marks.submittedAt = new Date();

    await marks.save();

    // Recheck PAT global status for this student
    const hasPat = await Marks.exists({ student: marks.student, remarks: /\[PAT\]/i });
    await Student.findByIdAndUpdate(marks.student, { PAT: !!hasPat });

    // Update Project PPT approval and SDG goal if provided by guide
    if (marks.facultyType === 'guide' && (updates.pptApproved || updates.sdgGoal)) {
      const projectDoc = await Project.findById(marks.project);
      if (projectDoc) {
        let projectUpdated = false;
        if (updates.pptApproved) {
          const existingApprovalIndex = projectDoc.pptApprovals.findIndex(
            (a) => reviewNamesMatch(a.reviewType, marks.reviewType)
          );

          if (existingApprovalIndex > -1) {
            projectDoc.pptApprovals[existingApprovalIndex].isApproved = true;
            projectDoc.pptApprovals[existingApprovalIndex].approvedBy = facultyId;
            projectDoc.pptApprovals[existingApprovalIndex].approvedAt = new Date();
          } else {
            projectDoc.pptApprovals.push({
              reviewType: marks.reviewType,
              isApproved: true,
              approvedBy: facultyId,
              approvedAt: new Date(),
            });
          }
          projectUpdated = true;
        }
        if (updates.sdgGoal) {
          projectDoc.sdgGoal = updates.sdgGoal;
          projectUpdated = true;
        }
        if (projectUpdated) {
          await projectDoc.save();
        }
      }
    }

    logger.info("marks_updated", {
      marksId: marks._id,
      facultyId,
    });

    return marks;
  }

  static async validateStudentProject(student, project) {
    if (!project.students.some(value => String(value?._id || value) === String(student._id))) throw new Error("Student does not belong to this project.");
    const master = await readMasterContext();
    // Members may come from other schools/programmes; only the year must match.
    const studentYear = canonicalContext({ academicYear: student.academicYear }, master).academicYear;
    const projectYear = canonicalContext({ academicYear: project.academicYear }, master).academicYear;
    if (studentYear !== projectYear) throw new Error("Student and project academic years do not match.");
  }

  static validateScores(data, review) {
    const components = data.componentMarks;
    if (!Array.isArray(components) || !components.length) throw new Error("Component marks are required.");
    const ids = new Set();
    let total = 0, maximum = 0;
    for (const component of components) {
      const id = String(component.componentId);
      if (ids.has(id)) throw new Error("Duplicate mark component.");
      ids.add(id);
      const score = component.componentTotal, max = component.componentMaxTotal;
      if (!Number.isFinite(score) || !Number.isFinite(max) || score < 0 || max < 0 || score > max) throw new Error("Component marks must be between zero and their maximum.");
      if (review) {
        const configured = review.components.find(value => String(value.componentId) === id);
        if (!configured || max !== configured.maxMarks) throw new Error("Mark components do not match the configured review rubric.");
      }
      total += score; maximum += max;
    }
    if (review && ids.size !== review.components.length) throw new Error("All configured review components must be supplied.");
    if (!Number.isFinite(data.totalMarks) || !Number.isFinite(data.maxTotalMarks) || Math.abs(total - data.totalMarks) > 0.001 || Math.abs(maximum - data.maxTotalMarks) > 0.001) throw new Error("Mark totals must equal the sum of component marks and maxima.");
  }

  /**
   * Get marks submitted by faculty
   */
  static async getMarksByFaculty(facultyId, filters = {}) {
    const query = { faculty: facultyId };

    // Sanitize filters
    if (filters.student) query.student = filters.student;
    if (filters.project) query.project = filters.project;
    if (filters.reviewType) query.reviewType = filters.reviewType;
    if (filters.academicYear) query.academicYear = filters.academicYear;
    if (filters.school) query.school = filters.school;
    if (filters.program) query.program = filters.program;
    if (filters.isSubmitted !== undefined) query.isSubmitted = filters.isSubmitted;

    return await Marks.find(query)
      .populate("student", "name regNo emailId")
      .populate("project", "name")
      .sort({ submittedAt: -1 })
      .lean();
  }
}
