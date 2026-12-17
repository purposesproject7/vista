import MarkingSchema from "../models/markingSchema.js";
import { resolveReview, reviewNamesMatch } from "../utils/reviewIdentity.js";
import mongoose from "mongoose";
import Project from "../models/projectSchema.js";
import Student from "../models/studentSchema.js";
import Faculty from "../models/facultySchema.js";
import Panel from "../models/panelSchema.js";
import ProgramConfig from "../models/programConfigSchema.js";
import ReviewBestProject from "../models/reviewBestProjectSchema.js";
import { applyBestProjectSelections } from "./bestProjectService.js";
import { logger } from "../utils/logger.js";
import { readMasterContext, canonicalContext, contextValue, exactContextRegex, isAllContext } from "../utils/academicContext.js";

function requireAcademicTerm(academicYear) {
  if (typeof academicYear !== "string" || !academicYear.trim() || isAllContext(academicYear)) {
    throw Object.assign(new Error("Select an academic term for the project."), { statusCode: 400 });
  }
}

export class ProjectService {
  static async assertProjectsCanMerge(projects) {
    const ids = projects.map(project => project._id);
    if (!ids.length) return;
    const [continued, awarded] = await Promise.all([
      Project.exists({ "continuation.fromProject": { $in: ids } }),
      ReviewBestProject.exists({ project: { $in: ids } }),
    ]);
    if (continued || projects.some(project => project.continuation)) {
      throw new Error("Projects linked across academic years cannot be merged because the original projects are used to reconstruct review history.");
    }
    if (awarded) throw new Error("Clear the review's Best Project selection before merging its winning project.");
  }

  /**
   * Get projects with filters
   */
  static async getProjectList(filters = {}) {
    const query = {};

    if (filters.academicYear) query.academicYear = { $regex: new RegExp(`^${filters.academicYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    if (filters.school) query.school = filters.school;
    if (filters.program) {
      if (Array.isArray(filters.program)) {
        query.program = { $in: filters.program };
      } else {
        query.program = filters.program;
      }
    }
    if (filters.status) query.status = filters.status;
    if (filters.guideFaculty) query.guideFaculty = filters.guideFaculty;
    if (filters.panel) query.panel = filters.panel;

    const projects = await Project.find(query)
      .populate("students", "regNo name emailId")
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        select: "panelName members venue",
        populate: {
          path: "members.faculty",
          select: "name employeeId emailId",
        },
      })
      .populate({
        path: "reviewPanels.panel",
        select: "panelName members venue",
        populate: {
          path: "members.faculty",
          select: "name employeeId emailId",
        },
      })
      .lean();
    return applyBestProjectSelections(projects);
  }

  /**
   * Get guide projects
   */
  static async getGuideProjects(filters = {}) {
    const query = {};
    if (filters.academicYear) query.academicYear = { $regex: new RegExp(`^${filters.academicYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    if (filters.school) query.school = filters.school;
    if (filters.program && filters.program !== 'all') {
      if (Array.isArray(filters.program)) {
        query.program = { $in: filters.program };
      } else {
        query.program = filters.program;
      }
    }

    const projects = await Project.find(query)
      .populate("students", "regNo name")
      .populate("guideFaculty", "name employeeId emailId school program")
      .lean();

    // Group by guide
    const grouped = {};
    projects.forEach((project) => {
      if (!project.guideFaculty) return;

      const guideId = project.guideFaculty._id.toString();
      if (!grouped[guideId]) {
        grouped[guideId] = {
          faculty: project.guideFaculty,
          guidedProjects: [],
        };
      }
      grouped[guideId].guidedProjects.push(project);
    });

    return Object.values(grouped);
  }

  /**
   * Get panel projects
   */
  static async getPanelProjects(filters = {}) {
    const query = {};
    if (filters.academicYear) query.academicYear = { $regex: new RegExp(`^${filters.academicYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    if (filters.school) query.school = filters.school;
    if (filters.program && filters.program !== 'all') {
      if (Array.isArray(filters.program)) {
        query.program = { $in: filters.program };
      } else {
        query.program = filters.program;
      }
    }

    const projects = await Project.find(query)
      .populate("students", "regNo name emailId")
      .populate("guideFaculty", "name employeeId emailId")
      .populate("panel")
      .populate("panel.members.faculty", "name employeeId emailId")
      .populate({
        path: "reviewPanels.panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId emailId"
        }
      })
      .lean();

    // Group by panel
    const grouped = {};
    projects.forEach((project) => {
      // Handle Main Panel
      if (project.panel) {
        const panelId = project.panel._id.toString();
        if (!grouped[panelId]) {
          grouped[panelId] = {
            panelId: project.panel._id,
            members: project.panel.members,
            venue: project.panel.venue,
            school: project.panel.school,
            program: project.panel.program,
            projects: [],
          };
        }
        grouped[panelId].projects.push({ ...project, assignmentType: "Regular" });
      }

      // Handle Review Panels
      if (project.reviewPanels && project.reviewPanels.length > 0) {
        project.reviewPanels.forEach(rp => {
          if (rp.panel) {
            const rpId = rp.panel._id.toString();
            // Initialize group if not exists
            if (!grouped[rpId]) {
              grouped[rpId] = {
                panelId: rp.panel._id,
                members: rp.panel.members,
                venue: rp.panel.venue,
                school: rp.panel.school,
                program: rp.panel.program,
                projects: []
              };
            }

            // Add project if not already present (avoid duplicates if main panel == review panel by ID, but distinct by role)
            const alreadyAdded = grouped[rpId].projects.some(p => p._id.toString() === project._id.toString() && p.assignmentType === "Review");
            if (!alreadyAdded) {
              grouped[rpId].projects.push({ ...project, assignmentType: "Review", reviewType: rp.reviewType });
            }
          }
        });
      }
    });

    return Object.values(grouped);
  }

  /**
   * Get faculty projects (guide + panel)
   */
  static async getFacultyProjects(facultyId, filters = {}) {
    // Base query for filters
    // Use case-insensitive regex for program/school/academicYear to handle
    // mismatches between stored values (e.g. "B.Tech") and query params (e.g. "B.TECH")
    const baseQuery = { status: "active" };
    if (filters.academicYear) {
      baseQuery.academicYear = { $regex: new RegExp(`^${filters.academicYear.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    }
    if (filters.school) {
      baseQuery.school = { $regex: new RegExp(`^${filters.school.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
    }
    if (filters.program && filters.program !== 'All Programs') {
      // Match by either the full program name OR its code (case-insensitive)
      if (Array.isArray(filters.program)) {
        baseQuery.program = { $in: filters.program.map(p => new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')) };
      } else {
        baseQuery.program = { $regex: new RegExp(`^${filters.program.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') };
      }
    }

    // Guide projects
    const guideProjects = await Project.find({
      ...baseQuery,
      guideFaculty: facultyId,
    })
      .populate("students", "name regNo emailId PAT")
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .lean();

    // Panel projects (where faculty is in main panel OR review-specific panel)
    let empId = facultyId;
    if (mongoose.Types.ObjectId.isValid(facultyId)) {
      const faculty = await Faculty.findById(facultyId).select("employeeId");
      if (faculty?.employeeId) empId = faculty.employeeId;
    }

    const panels = await Panel.find({
      $or: [
        { "members.faculty": facultyId },
        { facultyEmployeeIds: empId }
      ],
      isActive: true,
    }).select("_id");

    const panelIds = panels.map((p) => p._id);


    const panelProjects = await Project.find({
      ...baseQuery,
      $or: [
        { panel: { $in: panelIds } },
        { "reviewPanels.panel": { $in: panelIds } }
      ]
    })
      .populate("students", "name regNo emailId PAT")
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .populate({
        path: "reviewPanels.panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .lean();

    await ProjectService.markReviewsLocked([...guideProjects, ...panelProjects]);

    return {
      guideProjects,
      panelProjects,
    };
  }

  /**
   * Sets `reviewsLocked` on each project whose program requires an accepted
   * title & abstract before reviews and whose guide has not accepted it yet.
   * Projects stay in the list (the guide's approval section needs them);
   * review views drop the locked ones.
   */
  static async markReviewsLocked(projects) {
    const configs = await ProgramConfig.find({ requireTitleAbstractApproval: true })
      .select("academicYear school program")
      .lean();
    const master = await readMasterContext();
    const key = context => {
      const canonical = canonicalContext(context, master, { strict: false });
      return `${canonical.academicYear}|${canonical.school}|${canonical.program}`.toLowerCase();
    };
    const gated = new Set(configs.map(key));
    for (const p of projects) {
      p.reviewsLocked =
        gated.has(key(p)) &&
        p.titleAbstractStatus !== "accepted";
    }
  }

  /**
   * Get students assigned to faculty
   */
  static async getFacultyStudents(facultyId) {
    const guideProjects = await Project.find({
      guideFaculty: facultyId,
      status: "active",
    }).select("students");

    const guideStudentIds = guideProjects.flatMap((p) => p.students);

    let empId = facultyId;
    if (mongoose.Types.ObjectId.isValid(facultyId)) {
      const faculty = await Faculty.findById(facultyId).select("employeeId");
      if (faculty?.employeeId) empId = faculty.employeeId;
    }

    const panels = await Panel.find({
      $or: [
        { "members.faculty": facultyId },
        { facultyEmployeeIds: empId }
      ],
      isActive: true,
    }).select("_id");

    const panelIds = panels.map((p) => p._id);


    const panelProjects = await Project.find({
      $or: [
        { panel: { $in: panelIds } },
        { "reviewPanels.panel": { $in: panelIds } }
      ],
      status: "active",
    }).select("students");

    const panelStudentIds = panelProjects.flatMap((p) => p.students);

    const allStudentIds = [
      ...new Set(
        [...guideStudentIds, ...panelStudentIds].map((id) => id.toString())
      ),
    ];

    return await Student.find({
      _id: { $in: allStudentIds },
      isActive: true,
    })
      .select("regNo name emailId reviews PAT")
      .lean();
  }

  /**
   * Get project by ID with full population
   */
  static async getProjectById(projectId) {
    const project = await Project.findById(projectId)
      .populate("students", "name regNo emailId reviews approvals PAT")
      .populate("guideFaculty", "name employeeId emailId")
      .populate({
        path: "panel",
        populate: {
          path: "members.faculty",
          select: "name employeeId",
        },
      })
      .populate({
        path: "reviewPanels.panel",
        select: "panelName members venue",
        populate: {
          path: "members.faculty",
          select: "name employeeId emailId",
        },
      })
      .lean();

    return project;
  }

  /**
   * Of one regNo's records in the team's year, the one to add to the team:
   * the record in the team's own school/programme, else the only one.
   */
  static pickTeamMember(records, context, master) {
    if (records.length <= 1) return records[0] || null;
    const own = records.filter(record => {
      const home = canonicalContext(record, master, { strict: false });
      return contextValue(home.school) === contextValue(context.school) && contextValue(home.program) === contextValue(context.program);
    });
    if (own.length === 1) return own[0];
    throw new Error(`Student ${records[0].regNo} has several records in ${context.academicYear}; add them from the team's own programme or remove the extra record.`);
  }

  /**
   * Get projects by student ID (Reg No)
   */
  static async getProjectsByStudent(regNo) {
    // Every record of this regNo, across schools, programmes and years
    const students = await Student.find({ regNo }).select("_id").lean();
    if (!students.length) {
      throw new Error(`Student with Reg No ${regNo} not found.`);
    }

    return await Project.find({ students: { $in: students.map((s) => s._id) } })
      .populate("students", "name regNo emailId")
      .populate("guideFaculty", "name employeeId")
      .populate("panel")
      .lean();
  }

  /**
   * Get projects by guide faculty ID (Employee ID)
   */
  static async getProjectsByGuide(employeeId) {
    const faculty = await Faculty.findOne({ employeeId });
    if (!faculty) {
      throw new Error(`Faculty with Employee ID ${employeeId} not found.`);
    }

    return await Project.find({
      guideFaculty: faculty._id,
      status: "active",
    })
      .populate("students", "name regNo emailId")
      .populate("guideFaculty", "name employeeId emailId")
      .populate("panel")
      .lean();
  }

  /**
   * Get projects by panel ID
   */
  static async getProjectsByPanel(panelId) {
    return await Project.find({
      panel: panelId,
      status: "active",
    })
      .populate("students", "name regNo emailId")
      .populate("guideFaculty", "name employeeId emailId")
      .populate("panel")
      .lean();
  }

  /**
   * Create multiple projects
   */
  static async bulkCreateProjects(data, createdBy, options = {}) {
    let projectsToCreate = [];
    let ignoreDepartmentMismatch = options.ignoreDepartmentMismatch === true || options.ignoreDepartmentMismatch === "true";

    if (Array.isArray(data)) {
      projectsToCreate = data;
    } else if (
      typeof data === "object" &&
      data !== null &&
      Array.isArray(data.projects)
    ) {
      const { school, program, academicYear, guideFacultyEmpId, projects } =
        data;
      if (data.ignoreDepartmentMismatch !== undefined) {
        ignoreDepartmentMismatch = data.ignoreDepartmentMismatch;
      }
      projectsToCreate = projects.map((p) => ({
        ...p,
        school: p.school || school,
        program: p.program || program,
        academicYear: p.academicYear || academicYear,
        guideFacultyEmpId: p.guideFacultyEmpId || guideFacultyEmpId,
      }));
    } else {
      throw new Error(
        "Invalid input for bulk creation. Expected array of projects or object with projects array."
      );
    }

    const results = {
      total: projectsToCreate.length,
      created: 0,
      failed: 0,
      errors: [],
      projects: [],
    };

    if (projectsToCreate.length === 0) return results;

    const batchMaster = await readMasterContext();
    const groups = new Map();
    for (const row of projectsToCreate) {
      requireAcademicTerm(row.academicYear);
      const context = canonicalContext(row, batchMaster);
      const key = `${context.school}|${context.program}|${context.academicYear}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ ...row, ...context });
    }
    if (groups.size > 1) {
      for (const rows of groups.values()) {
        const group = await this.bulkCreateProjects(rows, createdBy, { ignoreDepartmentMismatch });
        results.created += group.created;
        results.failed += group.failed;
        results.errors.push(...group.errors);
        results.projects.push(...group.projects);
      }
      return results;
    }
    projectsToCreate = [...groups.values()][0];

    // ── Batch prefetch ──────────────────────────────────────────────────────
    // Collect all unique guide employee IDs
    const uniqueGuideEmpIds = [
      ...new Set(
        projectsToCreate.map((p) => p.guideFacultyEmpId ? String(p.guideFacultyEmpId).trim() : null).filter(Boolean)
      ),
    ];

    // Collect all unique student reg numbers across all projects
    const allRegNos = [
      ...new Set(
        projectsToCreate.flatMap((p) => {
          const members = p.students || p.teamMembers || [];
          return members.map(s => contextValue(typeof s === "string" ? s : s?.regNo)).filter(Boolean);
        })
      ),
    ];

    // Use the first project's context to look up program config
    // (all projects in a bulk upload share the same academic context)
    const { academicYear, school, program } = projectsToCreate[0] || {};

    // Run all prefetch queries in parallel
    const [faculties, students, config] =
      await Promise.all([
        Faculty.find({ employeeId: { $in: uniqueGuideEmpIds } }).lean(),
        allRegNos.length
          ? Student.find({ academicYear, regNo: { $in: allRegNos.map(exactContextRegex) } }).lean()
          : Promise.resolve([]),
        ProgramConfig.findOne({ academicYear, school, program }).lean(),
      ]);
    const projectsWithStudents = students.length
      ? await Project.find({ academicYear, students: { $in: students.map(student => student._id) }, status: "active" })
        .select("students name").lean()
      : [];

    // Build fast lookup Maps
    const facultyByEmpId = new Map(
      faculties.map((f) => [String(f.employeeId).trim(), f])
    );
    // A regNo may have several records in one year (one per programme)
    const studentByRegNo = new Map();
    for (const s of students) {
      const key = contextValue(s.regNo);
      studentByRegNo.set(key, [...(studentByRegNo.get(key) || []), s]);
    }

    // Build a set of student _ids already in an active project, mapped to project name
    const studentIdToProjectName = new Map();
    for (const proj of projectsWithStudents) {
      for (const sid of proj.students) {
        studentIdToProjectName.set(sid.toString(), proj.name);
      }
    }

    // Track guide project counts for max-guide-projects validation
    // (start with 0; increment as we successfully create projects this batch)
    const guideProjectCountCache = new Map();
    if (config?.maxProjectsPerGuide) {
      const guideFacultyIds = faculties.map((f) => f._id);
      const counts = await Project.aggregate([
        {
          $match: {
            guideFaculty: { $in: guideFacultyIds },
            status: "active",
            academicYear,
            school,
            program,
          },
        },
        { $group: { _id: "$guideFaculty", count: { $sum: 1 } } },
      ]);
      for (const { _id, count } of counts) {
        guideProjectCountCache.set(_id.toString(), count);
      }
    }
    // ────────────────────────────────────────────────────────────────────────

    for (const [index, projectData] of projectsToCreate.entries()) {
      try {
        const {
          name,
          guideFacultyEmpId,
          academicYear: pYear,
          school: pSchool,
          program: pProgram,
          specialization,
          type,
        } = projectData;

        const students_input = projectData.students || projectData.teamMembers || [];

        // Resolve guide from cache
        const normalizedGuideId = String(guideFacultyEmpId).trim();
        const guide = facultyByEmpId.get(normalizedGuideId);
        if (!guide) {
          throw new Error(
            `Guide faculty with ID ${guideFacultyEmpId} not found.`
          );
        }

        const guideContext = canonicalContext(guide, batchMaster, { strict: false });
        const projectContext = { school: pSchool, program: pProgram, academicYear: pYear };
        if (!ignoreDepartmentMismatch && (guideContext.school !== projectContext.school || !guideContext.program.includes(projectContext.program))) {
          throw new Error("Guide must belong to the same school and program as the project.");
        }

        // Team size validation (use shared config; projects share one academic context)
        if (config) {
          if (students_input.length < config.minTeamSize) {
            throw new Error(
              `Team size (${students_input.length}) is below minimum (${config.minTeamSize}).`
            );
          }
          if (students_input.length > config.maxTeamSize) {
            throw new Error(
              `Team size (${students_input.length}) exceeds maximum (${config.maxTeamSize}).`
            );
          }
        }

        // Max projects per guide validation (using cache)
        if (config?.maxProjectsPerGuide) {
          const currentCount =
            guideProjectCountCache.get(guide._id.toString()) || 0;
          if (currentCount >= config.maxProjectsPerGuide) {
            throw new Error(
              `Guide already has maximum ${config.maxProjectsPerGuide} projects assigned.`
            );
          }
        }

        // Resolve students from cache
        const studentIds = [];
        for (const studentData of students_input) {
          const regNo =
            typeof studentData === "string" ? studentData : studentData?.regNo;
          if (!regNo) throw new Error("Invalid student data. Expected Reg No.");

          const student = ProjectService.pickTeamMember(studentByRegNo.get(contextValue(regNo)) || [], projectContext, batchMaster);
          if (!student) {
            throw new Error(`Student with Reg No ${regNo} is not enrolled in ${pYear}.`);
          }

          // Check if already in an active project
          const conflictProjectName = studentIdToProjectName.get(
            student._id.toString()
          );
          if (conflictProjectName) {
            throw new Error(
              `Student ${regNo} is already assigned to project '${conflictProjectName}'.`
            );
          }

          const studentContext = canonicalContext(student, batchMaster);
          if (studentContext.academicYear !== pYear) throw new Error(`Student ${regNo} does not belong to the project's academic year.`);
          studentIds.push(student._id);
        }

        // Persist the project
        const project = new Project({
          name,
          students: studentIds,
          guideFaculty: guide._id,
          academicYear: pYear,
          school: pSchool,
          program: pProgram,
          specialization,
          type,
          teamSize: students_input.length,
          status: "active",
          history: [
            {
              action: "created",
              performedBy: createdBy,
              performedAt: new Date(),
            },
          ],
        });

        await project.save();

        // Update in-memory caches so subsequent projects in the same batch
        // see this project's students/guide counts correctly
        for (const sid of studentIds) {
          studentIdToProjectName.set(sid.toString(), name);
        }
        const guideKey = guide._id.toString();
        guideProjectCountCache.set(
          guideKey,
          (guideProjectCountCache.get(guideKey) || 0) + 1
        );

        logger.info("project_created", {
          projectId: project._id,
          guide: guide.employeeId,
          studentsCount: students_input.length,
        });

        results.created++;
        results.projects.push(project);
      } catch (error) {
        results.failed++;
        results.errors.push({
          index,
          name: projectData.name,
          guideFacultyEmpId: projectData.guideFacultyEmpId,
          teamMembers: (() => {
            const m = projectData.students || projectData.teamMembers || [];
            return m.map((s) => (typeof s === "string" ? s : s?.regNo));
          })(),
          error: error.message,
        });
      }
    }

    return results;
  }


  /**
   * Create single project
   */
  static async createProject(data, createdBy) {
    const {
      name,
      students,
      guideFacultyEmpId,
      academicYear,
      school,
      program,
      specialization,
      type,
      ignoreDepartmentMismatch,
    } = data;
    requireAcademicTerm(academicYear);

    // Validate guide faculty exists
    const normalizedGuideId = String(guideFacultyEmpId).trim();
    const guide = await Faculty.findOne({ employeeId: normalizedGuideId });
    if (!guide) {
      throw new Error(`Guide faculty with ID ${guideFacultyEmpId} not found.`);
    }

    const master = await readMasterContext();
    const guideContext = canonicalContext(guide, master, { strict: false });
    const projectContext = canonicalContext({ school, program, academicYear }, master);
    const projectSchool = projectContext.school;
    const projectProgram = projectContext.program;
    const projectAcademicYear = projectContext.academicYear;
    if (!ignoreDepartmentMismatch && (guideContext.school !== projectContext.school || !guideContext.program.includes(projectContext.program))) {
      throw new Error("Guide must belong to the same school and program as the project.");
    }

    // Validate specialization match
    /*
    if (guide.specialization !== specialization) {
      throw new Error(
        `Specialization mismatch. Guide specializes in ${guide.specialization}, but project requires ${specialization}.`,
      );
    }
    */

    // Check team size limits
    const config = await ProgramConfig.findOne({
      academicYear: projectAcademicYear,
      school: projectSchool,
      program: projectProgram,
    });

    if (config) {
      if (students.length < config.minTeamSize) {
        throw new Error(
          `Team size (${students.length}) is below minimum (${config.minTeamSize}).`
        );
      }
      if (students.length > config.maxTeamSize) {
        throw new Error(
          `Team size (${students.length}) exceeds maximum (${config.maxTeamSize}).`
        );
      }
    }

    // Check max projects per guide
    if (config?.maxProjectsPerGuide) {
      const guideProjectCount = await Project.countDocuments({
        guideFaculty: guide._id,
        status: "active",
        academicYear: projectAcademicYear,
        school: projectSchool,
        program: projectProgram,
      });

      if (guideProjectCount >= config.maxProjectsPerGuide) {
        throw new Error(
          `Guide already has maximum ${config.maxProjectsPerGuide} projects assigned.`
        );
      }
    }

    // Validate and assign students
    const studentIds = [];
    for (const studentData of students) {
      let regNo;

      if (typeof studentData === "string") {
        regNo = studentData;
      } else if (studentData && studentData.regNo) {
        regNo = studentData.regNo;
      } else {
        throw new Error("Invalid student data. Expected Reg No.");
      }

      // 1. Check if student exists
      let student = ProjectService.pickTeamMember(
        await Student.find({ regNo: exactContextRegex(regNo), academicYear: projectAcademicYear }),
        projectContext,
        master,
      );

      // 2. If valid object provided and student not found, create them
      if (
        !student &&
        typeof studentData === "object" &&
        studentData.name &&
        studentData.emailId
      ) {
        try {
          const newStudentData = {
            ...studentData,
            academicYear: projectAcademicYear,
            school: projectSchool,
            program: projectProgram,
          };
          // Use StudentService to reuse logic (uploadStudents creates/updates)
          // But for a single student creation, direct creation might be cleaner or calling uploadStudents logic
          // Let's create directly here for clarity, or import StudentService if not already imported.
          // imported StudentService in top of file? No. Need to check imports.
          // Assuming we import StudentService. If not, safe default is direct creation.

          student = new Student(newStudentData); // default password set by the model
          await student.save();

          logger.info("student_auto_created_with_project", {
            regNo: student.regNo,
            projectId: null, // Not assigned yet
          });
        } catch (err) {
          throw new Error(
            `Failed to auto-create student ${regNo}: ${err.message}`
          );
        }
      } else if (!student) {
        // Only string provided or incomplete object, and not found
        throw new Error(`Student with Reg No ${regNo} is not enrolled in ${projectAcademicYear}.`);
      }

      // If object provided and student exists, update details?
      // Requirement says: "for the latter we need all the student details needed while creation."
      // It implies we just needed to create if not exists.

      // Check if student is already assigned to an active project
      const existingProject = await Project.findOne({
        students: student._id,
        academicYear: projectAcademicYear,
        status: "active",
      });

      if (existingProject) {
        throw new Error(
          `Student ${regNo} is already assigned to project '${existingProject.name}'.`
        );
      }

      const studentContext = canonicalContext(student, master);
      if (contextValue(studentContext.academicYear) !== contextValue(projectAcademicYear)) throw new Error(`Student ${regNo} does not belong to the project's academic year.`);
      studentIds.push(student._id);
    }

    // Create project
    const project = new Project({
      name,
      students: studentIds,
      guideFaculty: guide._id,
      academicYear: projectAcademicYear,
      school: projectSchool,
      program: projectProgram,
      specialization,
      type,
      teamSize: students.length,
      status: "active",
      history: [
        {
          action: "created",
          performedBy: createdBy,
          performedAt: new Date(),
        },
      ],
    });

    await project.save();

    logger.info("project_created", {
      projectId: project._id,
      guide: guide.employeeId,
      studentsCount: students.length,
    });

    return project;
  }

  /**
   * Update project details
   */
  static async updateProjectDetails(
    projectId,
    projectUpdates,
    studentUpdates,
    updatedBy
  ) {
    const project = await Project.findById(projectId);

    if (!project) {
      throw new Error("Project not found.");
    }

    if (Object.keys(projectUpdates || {}).some(key => key === "continuation" || key.startsWith("continuation."))) {
      throw new Error("Project continuation history can only be set when continuing a project.");
    }

    // ---------- Extract special update fields ----------
    const addStudents = projectUpdates?.addStudents || [];
    const removeStudents = projectUpdates?.removeStudents || [];

    const guideFacultyEmpId = projectUpdates?.guideFacultyEmpId;
    const panelId = projectUpdates?.panelId;
    const reviewPanelsUpdates = projectUpdates?.reviewPanelsUpdates || [];
    const ignoreSpecialization = projectUpdates?.ignoreSpecialization; // Extract flag
    const assignmentScope = projectUpdates?.assignmentScope || 'main';
    const reviewType = projectUpdates?.reviewType;

    // Remove helper keys so they don't get blindly assigned to project doc
    if (projectUpdates) {
      delete projectUpdates.addStudents;
      delete projectUpdates.removeStudents;
      delete projectUpdates.guideFacultyEmpId;
      delete projectUpdates.panelId;
      delete projectUpdates.reviewPanelsUpdates;
      delete projectUpdates.ignoreSpecialization; // Remove flag
      delete projectUpdates.assignmentScope;
      delete projectUpdates.reviewType;

      // Remove empty strings for required fields to prevent validation errors
      if (projectUpdates.specialization === "") delete projectUpdates.specialization;
      if (projectUpdates.name === "") delete projectUpdates.name;
      if (projectUpdates.type === "") delete projectUpdates.type;
      if (projectUpdates.school === "") delete projectUpdates.school;
      if (projectUpdates.program === "") delete projectUpdates.program;
      if (projectUpdates.academicYear === "") delete projectUpdates.academicYear;
      if (projectUpdates.teamSize === "") delete projectUpdates.teamSize;
    }

    // ---------- Update project scalar fields ----------
    if (projectUpdates && Object.keys(projectUpdates).length > 0) {
      Object.assign(project, projectUpdates);

      project.history = project.history || [];
      project.history.push({
        action: "updated",
        changes: Object.keys(projectUpdates),
        performedBy: updatedBy,
        performedAt: new Date(),
      });
    }

    // Ensure arrays exist
    project.students = project.students || [];
    project.history = project.history || [];
    project.reviewPanels = project.reviewPanels || [];

    // ---------- Remove students from project ----------
    if (Array.isArray(removeStudents) && removeStudents.length > 0) {
      const studentsToRemove = await Student.find({
        _id: { $in: project.students },
        regNo: { $in: removeStudents.map(exactContextRegex) },
      }).select("_id regNo");

      const removeIds = new Set(studentsToRemove.map((s) => s._id.toString()));

      project.students = project.students.filter(
        (sid) => !removeIds.has(sid.toString())
      );

      if (studentsToRemove.length > 0) {
        project.history.push({
          action: "team_merged", // or another action name if you prefer
          changes: ["removeStudents"],
          removedRegNos: studentsToRemove.map((s) => s.regNo),
          performedBy: updatedBy,
          performedAt: new Date(),
        });
      }
    }

    // ---------- Add students to project ----------
    let addedStudentsCount = 0;
    if (Array.isArray(addStudents) && addStudents.length > 0) {
      const master = await readMasterContext();
      const context = canonicalContext(project, master);
      requireAcademicTerm(context.academicYear);
      const regNos = addStudents.map((s) =>
        typeof s === "string" ? s : s?.regNo
      ).filter(Boolean);

      const existingStudents = await Student.find({
        academicYear: context.academicYear,
        regNo: { $in: regNos.map(exactContextRegex) },
      });

      for (const item of addStudents) {
        const regNo = typeof item === "string" ? item : item?.regNo;
        if (!regNo) continue;

        const student = this.pickTeamMember(
          existingStudents.filter(record => contextValue(record.regNo) === contextValue(regNo)),
          context,
          master,
        );
        if (!student) throw new Error(`Student with Reg No ${regNo} is not enrolled in ${context.academicYear}.`);

        const studentIdStr = student._id.toString();
        const alreadyInProject = project.students.some(
          (sid) => sid.toString() === studentIdStr
        );
        if (!alreadyInProject) {
          const assigned = await Project.findOne({
            _id: { $ne: project._id }, academicYear: context.academicYear, students: student._id, status: "active",
          }).select("name").lean();
          if (assigned) throw new Error(`Student ${regNo} is already assigned to project '${assigned.name}'.`);
          project.students.push(student._id);
          addedStudentsCount++;
        }

        if (typeof item === "object") {
          Object.assign(student, { ...item, academicYear: student.academicYear });
          await student.save();
        }
      }

      if (addedStudentsCount > 0) {
        project.history.push({
          action: "team_merged",
          changes: ["addStudents"],
          addedCount: addedStudentsCount,
          performedBy: updatedBy,
          performedAt: new Date(),
        });
      }
    }

    // ---------- Guide reassignment ----------
    if (guideFacultyEmpId) {
      const newGuide = await Faculty.findOne({
        employeeId: guideFacultyEmpId.trim().toUpperCase(),
      });

      if (!newGuide) {
        throw new Error("New guide faculty not found.");
      }


      const previousGuide = project.guideFaculty;

      if (
        !previousGuide ||
        previousGuide.toString() !== newGuide._id.toString()
      ) {
        // Check max projects per guide using the LIVE config (same as panel capacity check below)
        const guideConfig = await ProgramConfig.findOne({
          academicYear: project.academicYear,
          school: project.school,
          program: project.program,
        });

        if (guideConfig?.maxProjectsPerGuide) {
          const guideProjectCount = await Project.countDocuments({
            guideFaculty: newGuide._id,
            status: "active",
            academicYear: project.academicYear,
            school: project.school,
            program: project.program,
          });

          if (guideProjectCount >= guideConfig.maxProjectsPerGuide) {
            throw new Error(
              `Guide already has maximum ${guideConfig.maxProjectsPerGuide} projects assigned.`
            );
          }
        }

        project.history.push({
          action: "guide_reassigned",
          previousGuideFaculty: previousGuide || null,
          newGuideFaculty: newGuide._id,
          performedBy: updatedBy,
          performedAt: new Date(),
        });

        project.guideFaculty = newGuide._id;
      }
    }

    // ---------- Main/Review panel reassignment ----------
    if (panelId) {
      if (assignmentScope === 'review') {
        if (!reviewType) {
          throw new Error("Review type is required for review-specific panel assignment.");
        }
        reviewPanelsUpdates.push({ reviewType, panelId });
      } else {
        const newPanel = await Panel.findById(panelId);

        if (!newPanel) {
          throw new Error("Panel not found.");
        }

        // Ensure same academic context
        const master = await readMasterContext();
        const projectContext = canonicalContext(project, master, { strict: false });
        const panelContext = canonicalContext(newPanel, master, { strict: false });
        if (['school', 'program', 'academicYear'].some(field => contextValue(projectContext[field]) !== contextValue(panelContext[field]))) {
          throw new Error(
            "Panel must belong to the same academic context as the project."
          );
        }

        const previousPanel = project.panel;

        if (
          !previousPanel ||
          previousPanel.toString() !== newPanel._id.toString()
        ) {
          // Check capacity using the LIVE config (not the potentially stale panel.maxProjects)
          const panelConfig = await ProgramConfig.findOne({
            academicYear: project.academicYear,
            school: project.school,
            program: project.program,
          });
          const effectiveMax = panelConfig?.maxProjectsPerPanel ?? newPanel.maxProjects ?? 10;

          if (newPanel.assignedProjectsCount >= effectiveMax) {
            throw new Error(
              `Panel has reached maximum capacity (${effectiveMax} projects). Please choose a different panel or increase the limit in Team Settings.`
            );
          }

          // Decrement old panel count and increment new panel count
          if (previousPanel) {
            await Panel.findByIdAndUpdate(previousPanel, {
              $inc: { assignedProjectsCount: -1 },
            });
          }
          newPanel.assignedProjectsCount += 1;
          // Sync maxProjects on the panel doc with live config
          if (newPanel.maxProjects !== effectiveMax) {
            newPanel.maxProjects = effectiveMax;
          }
          await newPanel.save();

          project.history.push({
            action: "panel_reassigned",
            previousPanel: previousPanel || null,
            newPanel: newPanel._id,
            performedBy: updatedBy,
            performedAt: new Date(),
          });

          project.panel = newPanel._id;
        }
      }
    }

    // ---------- Review-specific panel assignments ----------
    if (Array.isArray(reviewPanelsUpdates) && reviewPanelsUpdates.length > 0) {
      for (const update of reviewPanelsUpdates) {
        let { reviewType, panelId: reviewPanelId } = update;
        if (!reviewType || !reviewPanelId) continue;
        const schema = await MarkingSchema.findOne({ school: project.school, program: project.program, academicYear: project.academicYear }).lean();
        const review = schema && resolveReview(schema.reviews, reviewType);
        if (!review) throw new Error('Select a configured review for this academic context.');
        reviewType = review.reviewName;

        const newPanel = await Panel.findById(reviewPanelId);
        if (!newPanel) {
          throw new Error(`Panel not found for reviewType '${reviewType}'.`);
        }

        const master = await readMasterContext();
        const projectContext = canonicalContext(project, master, { strict: false });
        const panelContext = canonicalContext(newPanel, master, { strict: false });
        if (['school', 'program', 'academicYear'].some(field => contextValue(projectContext[field]) !== contextValue(panelContext[field]))) {
          throw new Error(
            `Review panel for '${reviewType}' must be in same academic context as project.`
          );
        }

        const existingIndex = project.reviewPanels.findIndex(
          (rp) => reviewNamesMatch(rp.reviewType, reviewType)
        );

        let previousPanel = null;

        if (existingIndex >= 0) {
          previousPanel = project.reviewPanels[existingIndex].panel;
          project.reviewPanels[existingIndex].reviewType = reviewType;
          project.reviewPanels[existingIndex].panel = newPanel._id;
          project.reviewPanels[existingIndex].assignedAt = new Date();
          project.reviewPanels[existingIndex].assignedBy = updatedBy;
        } else {
          project.reviewPanels.push({
            reviewType,
            panel: newPanel._id,
            assignedAt: new Date(),
            assignedBy: updatedBy,
          });
        }

        project.history.push({
          action: "review_panel_assigned",
          reviewType,
          previousPanel: previousPanel || null,
          newPanel: newPanel._id,
          performedBy: updatedBy,
          performedAt: new Date(),
        });
      }
    }

    // ---------- Keep teamSize in sync ----------
    project.teamSize = project.students.length;

    // Use validateBeforeSave: false if ignoreSpecialization is true
    // This allows bypassing validation errors (like missing specialization on existing doc)
    await project.save({ validateBeforeSave: !ignoreSpecialization });

    // ---------- Update existing student profiles ----------
    let updatedStudents = 0;
    if (studentUpdates && Array.isArray(studentUpdates)) {
      for (const studentData of studentUpdates) {
        const student = await Student.findOne({ regNo: studentData.regNo, academicYear: project.academicYear, _id: { $in: project.students } });

        if (student) {
          Object.assign(student, { ...studentData, academicYear: student.academicYear });
          await student.save();
          updatedStudents++;

          logger.info("student_updated_with_project", {
            studentId: student._id,
            regNo: student.regNo,
            projectId,
          });
        }
      }
    }

    logger.info("project_details_updated", {
      projectId,
      updatedBy,
      studentsUpdated: updatedStudents,
      studentsAdded: addedStudentsCount,
      ignoreSpecialization,
    });

    return {
      project,
      studentsUpdated: updatedStudents,
      studentsAdded: addedStudentsCount,
    };
  }

  /**
   * Delete project
   */
  static async deleteProject(projectId, userId) {
    const project = await Project.findById(projectId);

    if (!project) {
      throw new Error("Project not found");
    }

    // Check if project can be deleted (add your authorization logic here)
    // For example: only guide or admin can delete
    // if (project.guideFaculty.toString() !== userId.toString()) {
    //   throw new Error("Unauthorized");
    // }

    // Mark as inactive instead of hard delete (recommended)
    project.status = "inactive";
    project.history = project.history || [];
    project.history.push({
      action: "deleted",
      performedBy: userId,
      performedAt: new Date(),
    });

    await project.save();

    logger.info("project_deleted", {
      projectId,
      deletedBy: userId,
    });

    return true;
  }

  /**
   * Assign panel to project
   */
  static async assignPanelToProject(projectId, panelId, assignedBy) {
    const [project, panel] = await Promise.all([
      Project.findById(projectId),
      Panel.findById(panelId),
    ]);

    if (!project) {
      throw new Error("Project not found.");
    }

    if (!panel) {
      throw new Error("Panel not found.");
    }

    // Check if panel belongs to same context
    if (
      project.academicYear !== panel.academicYear ||
      project.school !== panel.school ||
      project.program !== panel.program
    ) {
      throw new Error(
        "Panel must belong to the same academic context as the project."
      );
    }

    // Check max projects per panel
    const config = await ProgramConfig.findOne({
      academicYear: project.academicYear,
      school: project.school,
      program: project.program,
    });

    if (config?.maxProjectsPerPanel) {
      const panelProjectCount = await Project.countDocuments({
        panel: panelId,
        status: "active",
      });

      if (panelProjectCount >= config.maxProjectsPerPanel) {
        throw new Error(
          `Panel already has maximum ${config.maxProjectsPerPanel} projects assigned.`
        );
      }
    }

    project.panel = panelId;
    project.history = project.history || [];
    project.history.push({
      action: "panel_assigned",
      panel: panelId,
      performedBy: assignedBy,
      performedAt: new Date(),
    });

    await project.save();

    logger.info("panel_assigned_to_project", {
      projectId,
      panelId,
      assignedBy,
    });

    return project;
  }

  /**
   * Merge multiple projects into one new project
   */
  static async mergeProjects(studentIds, newName, facultyId, panelId = null) {
    // 1. Validate inputs
    if (!studentIds || !Array.isArray(studentIds) || studentIds.length < 1) {
      throw new Error("At least one student is required to form a new team.");
    }

    if (!newName || typeof newName !== "string" || newName.trim().length === 0) {
      throw new Error("New project name is required.");
    }

    // 2. Fetch all students to be merged
    const students = await Student.find({
      _id: { $in: studentIds }
    });

    if (students.length !== studentIds.length) {
      throw new Error("One or more selected students not found.");
    }

    // 3. Find active projects these students belong to
    // We need this to verify ownership and context, and to update them later
    const sourceProjects = await Project.find({
      students: { $in: studentIds },
      status: "active"
    }).populate('students');

    // 4. Verify context (School, Program, Academic Year, Guide)
    // Use the first project found as the context baseline, OR use the faculty's context
    // Since we are creating a NEW project under this faculty, the context should match the Faculty's context/responsibility.
    // However, existing students might be from different "compatible" contexts?
    // User requirement: "guide side team merging feature". Implies Guide is doing it for their own students.

    // Check if Guide owns all source projects (security check)
    // Note: If a student is NOT in a project (free pool), they won't be in `sourceProjects`.
    // But `mergeProjects` typically assumes merging existing teams?
    // "when we add a student, the whole teams gets added... fix that only that student... should be added"
    // So students MIGHT be in existing teams.

    const faculty = await Faculty.findById(facultyId);
    const commonContext = {
      school: null,
      program: null,
      academicYear: null,
    };

    let referenceProject = sourceProjects[0];

    // If no source project (e.g. all fresh students? Unlikely for "merge"), use defaults
    if (!referenceProject) {
      // Fallback if needed, but for "merge" we usually imply existing projects.
      // If we allow creating new team from scratch here, we need academicYear.
      // Let's assume consistent academicYear across selection.
      const studentSample = students[0];
      commonContext.academicYear = studentSample.academicYear;
      commonContext.program = studentSample.program;
      commonContext.school = studentSample.school || faculty.school;
    } else {
      commonContext.academicYear = referenceProject.academicYear;
      commonContext.program = referenceProject.program;
      commonContext.school = referenceProject.school;
      // Verify ownership
      for (const p of sourceProjects) {
        if (p.guideFaculty.toString() !== facultyId.toString()) {
          throw new Error(`Project '${p.name}' is not under your guidance.`);
        }
        if (p.academicYear !== commonContext.academicYear) {
          throw new Error("Cannot merge students from different academic years.");
        }
      }
    }

    await this.assertProjectsCanMerge(sourceProjects);

    // 5. Create the new Merged Project
    // Use unique student IDs (input might have duplicates if UI bug, but Set handles it)
    const uniqueStudentIds = [...new Set(studentIds.map(id => id.toString()))];

    // Resolve panel: prefer explicitly chosen panelId, fallback to reference project's panel
    let resolvedPanelId = null;
    if (panelId) {
      const chosenPanel = await Panel.findById(panelId);
      if (!chosenPanel) {
        throw new Error("Selected panel not found.");
      }
      resolvedPanelId = chosenPanel._id;
    } else if (referenceProject?.panel) {
      resolvedPanelId = referenceProject.panel;
    }

    const newProject = new Project({
      name: newName,
      students: uniqueStudentIds,
      guideFaculty: facultyId,
      academicYear: commonContext.academicYear,
      school: commonContext.school,
      program: (Array.isArray(commonContext.program)) ? commonContext.program[0] : commonContext.program, // Safe fallback
      specialization: referenceProject?.specialization || 'General',
      type: referenceProject?.type || 'software',
      teamSize: uniqueStudentIds.length,
      status: "active",

      // Use chosen panel or inherited panel from reference project
      panel: resolvedPanelId,
      reviewPanels: referenceProject?.reviewPanels || [],

      history: [
        {
          action: "created",
          performedBy: facultyId,
          performedAt: new Date(),
        },
        {
          action: "team_merged",
          performedBy: facultyId,
          performedAt: new Date(),
          reason: `Formed by merging students: ${students.map(s => s.regNo).join(", ")}`
        },
      ],
    });

    await newProject.save();

    // 6. Update Marks references
    const Marks = (await import("../models/marksSchema.js")).default;
    await Marks.updateMany(
      {
        student: { $in: uniqueStudentIds },
        project: { $in: sourceProjects.map(p => p._id) } // Only update marks linked to old projects
      },
      {
        $set: { project: newProject._id },
      }
    );

    // 7. Update Source Projects
    // "the project should only be deleted after creating a new project...
    // when either there are not students in that project... or that project is selected completely"

    // We iterate over source projects and remove the moved students.
    for (const p of sourceProjects) {
      // Filter out students who are moving to the new project
      const remainingStudents = p.students.filter(
        s => !uniqueStudentIds.includes(s._id.toString())
      );

      if (remainingStudents.length === 0) {
        // Project is empty -> Delete/Archive
        await Project.findByIdAndDelete(p._id);
        logger.info("project_deleted_after_exhaustion", {
          projectId: p._id,
          mergedInto: newProject._id,
        });
      } else {
        // Project has leftover students -> Update and Keep
        p.students = remainingStudents;
        p.teamSize = remainingStudents.length;
        p.history.push({
          action: "team_merged", // or "member_removed"
          performedBy: facultyId,
          performedAt: new Date(),
          reason: `Students moved to new project ${newProject.name}`
        });
        await p.save();
        logger.info("project_updated_after_partial_merge", {
          projectId: p._id,
          remainingTeamSize: p.teamSize,
        });
      }
    }

    return newProject;
  }
}
