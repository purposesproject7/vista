// src/features/project-coordinator/services/coordinatorApi.js
import api from "../../../services/api";

/**
 * Project Coordinator API Service
 * Handles all API calls for coordinator features with data adapters
 * Backend is the source of truth
 */

// ==================== Data Adapters ====================

/**
 * Adapt backend student data to frontend format
 */
const adaptStudent = (backendStudent) => {
  if (!backendStudent) return null;

  return {
    _id: backendStudent._id,
    id: backendStudent._id,
    regNo: backendStudent.regNo,
    name: backendStudent.name,
    email: backendStudent.emailId,
    emailId: backendStudent.emailId,
    phone: backendStudent.phoneNumber, // Added map locally
    phoneNumber: backendStudent.phoneNumber,
    school: backendStudent.school,
    program: backendStudent.program,
    academicYear: backendStudent.academicYear,
    PAT: backendStudent.PAT || false,
    isActive: backendStudent.isActive !== false,

    // Project Info
    guide: backendStudent.guide,
    panelMember: backendStudent.panelMember,
    projectTitle: backendStudent.projectTitle,
    teammates: backendStudent.teammates || [],

    // Marks & Status
    totalMarks: backendStudent.totalMarks,
    reviewStatuses: backendStudent.reviewStatuses || [],
    approvals: backendStudent.approvals || {},
  };
};

/**
 * Adapt backend faculty data to frontend format
 */
const adaptFaculty = (backendFaculty) => {
  if (!backendFaculty) return null;

  return {
    _id: backendFaculty._id,
    employeeId: backendFaculty.employeeId,
    name: backendFaculty.name,
    email: backendFaculty.emailId,
    emailId: backendFaculty.emailId,
    school: backendFaculty.school,
    department: backendFaculty.department,
    role: backendFaculty.role,
    specialization: backendFaculty.specialization,
    phoneNumber: backendFaculty.phoneNumber,
    isActive: backendFaculty.isActive !== false,
    projects: backendFaculty.projects || [],
  };
};

/**
 * Adapt backend project data to frontend format
 */
const adaptProject = (backendProject) => {
  if (!backendProject) return null;

  return {
    _id: backendProject._id,
    name: backendProject.name,
    type: backendProject.type || "software",
    specialization: backendProject.specialization,
    school: backendProject.school,
    department: backendProject.department,
    academicYear: backendProject.academicYear,
    status: backendProject.status || "active",
    bestProject: backendProject.bestProject || false,
    teamMembers:
      backendProject.students?.map((s) => ({
        _id: s._id,
        regNo: s.regNo,
        name: s.name,
        email: s.emailId,
      })) || [],
    guide: backendProject.guideFaculty
      ? {
        _id: backendProject.guideFaculty._id,
        name: backendProject.guideFaculty.name,
        employeeId: backendProject.guideFaculty.employeeId,
      }
      : null,
    panel: backendProject.panel || null,
    panelId:
      backendProject.panel && typeof backendProject.panel === "object"
        ? backendProject.panel._id
        : backendProject.panel || null,
    createdAt: backendProject.createdAt,
    updatedAt: backendProject.updatedAt,
    id: backendProject._id, // Add id alias
    reviewPanels: backendProject.reviewPanels?.map(rp => ({
      reviewType: rp.reviewType,
      panel: rp.panel ? adaptPanel(rp.panel) : null,
      assignedAt: rp.assignedAt,
      assignedBy: rp.assignedBy,
    })) || [],
    sdgGoal: backendProject.sdgGoal || null,
  };
};

/**
 * Adapt backend panel data to frontend format
 */
const adaptPanel = (backendPanel) => {
  if (!backendPanel) return null;

  return {
    id: backendPanel._id,
    _id: backendPanel._id,
    panelName: backendPanel.panelName, // Added
    panelNumber: backendPanel.panelNumber || backendPanel.panelName.replace(/\D/g, ""), // try to extract number
    venue: backendPanel.venue,
    dateTime: backendPanel.dateTime,
    members:
      backendPanel.members?.map((m) => {
        // Member can be just an ID, or an object with faculty populated, or flat
        const faculty = m.faculty || m;
        return {
          _id: faculty._id,
          id: faculty._id,
          employeeId: faculty.employeeId,
          name: faculty.name || "Unknown",
          email: faculty.emailId,
          specialization: faculty.specialization,
        };
      }) || [],
    faculty: backendPanel.members?.map((m) => { // Added aliases for UI compatibility
      const faculty = m.faculty || m;
      return {
        _id: faculty._id,
        id: faculty._id,
        employeeId: faculty.employeeId,
        name: faculty.name || "Unknown",
        email: faculty.emailId,
        specialization: faculty.specialization,
      };
    }) || [],
    academicYear: backendPanel.academicYear,
    school: backendPanel.school,
    program: backendPanel.program,
    isActive: backendPanel.isActive !== false,
    markingStatus: backendPanel.markingStatus || 'none', // defaults
    teams: backendPanel.projects?.map(p => ({ // UI expects 'teams' for assigned projects
      id: p._id,
      projectTitle: p.name,
      students: p.students || [],
      markingStatus: 'none' // default
    })) || [],
    assignedProjects: backendPanel.assignedProjectsCount || 0,
    maxProjects: backendPanel.maxProjects || 10,
  };
};

// ==================== Student Management APIs ====================

/**
 * Fetch students with filters
 */
export const fetchStudents = async (filters = {}) => {
  const response = await api.get("/coordinator/students", { params: filters });
  if (response.data.success) {
    return {
      success: true,
      students: response.data.data.map(adaptStudent),
    };
  }
  return response.data;
};

/**
 * Get single student details
 */
export const fetchStudentDetails = async (regNo) => {
  const response = await api.get(`/coordinator/student/${regNo}`);
  if (response.data.success) {
    return {
      success: true,
      student: adaptStudent(response.data.data),
    };
  }
  return response.data;
};

/**
 * Create a single student
 */
export const createStudent = async (studentData) => {
  const response = await api.post("/coordinator/student", studentData);
  return response.data;
};

/**
 * Bulk upload students
 */
export const bulkUploadStudents = async (students, { school, program, academicYear } = students[0] || {}) => {
  const response = await api.post("/coordinator/student/bulk", { students, school, program, academicYear });
  return response.data;
};

/**
 * Update student
 */
export const updateStudent = async (regNo, data) => {
  const response = await api.put(`/coordinator/student/${regNo}`, data);
  return response.data;
};

/**
 * Delete student
 */
export const deleteStudent = async (regNo, context) => {
  const response = await api.delete(`/coordinator/student/${regNo}`, { params: context });
  return response.data;
};

// ==================== Faculty Management APIs ====================

/**
 * Fetch faculty with filters
 */
export const fetchFaculty = async (filters = {}) => {
  const response = await api.get("/coordinator/faculty", { params: filters });
  if (response.data.success) {
    return {
      success: true,
      faculty: response.data.data.map(adaptFaculty),
    };
  }
  return response.data;
};

/**
 * Create a single faculty
 */
export const createFaculty = async (facultyData) => {
  const response = await api.post("/coordinator/faculty", facultyData);
  return response.data;
};

/**
 * Bulk create faculty
 */
export const bulkCreateFaculty = async (facultyList) => {
  const response = await api.post("/coordinator/faculty/bulk", {
    faculty: facultyList,
  });
  return response.data;
};

/**
 * Update faculty
 */
export const updateFaculty = async (employeeId, data) => {
  const response = await api.put(`/coordinator/faculty/${employeeId}`, data);
  return response.data;
};

/**
 * Delete faculty
 */
export const deleteFaculty = async (employeeId) => {
  const response = await api.delete(`/coordinator/faculty/${employeeId}`);
  return response.data;
};

// ==================== Project Management APIs ====================

/**
 * Fetch projects with filters
 */
export const fetchProjects = async (filters = {}) => {
  const response = await api.get("/coordinator/projects", { params: filters });
  if (response.data.success) {
    return {
      success: true,
      projects: response.data.data.map(adaptProject),
    };
  }
  return response.data;
};

/**
 * Create a single project
 */
export const createProject = async (projectData, options = {}) => {
  const payload = {
    name: projectData.name,
    students: projectData.teamMembers || [],
    guideFacultyEmpId: projectData.guideFacultyEmpId,
    specialization: projectData.specialization || "",
    type: projectData.type || "software",
    school: projectData.school,
    program: projectData.program || projectData.department,
    department: projectData.department,
    academicYear: projectData.academicYear,
    ignoreDepartmentMismatch: options.ignoreDepartmentMismatch,
  };

  const response = await api.post("/coordinator/projects", payload);
  return response.data;
};

/**
 * Bulk create projects
 */
export const bulkCreateProjects = async (projectsList, options = {}) => {
  const { school, program, academicYear } = options.context || projectsList[0] || {};
  const projects = projectsList.map((project) => ({
    name: project.name,
    students: project.teamMembers || [],
    guideFacultyEmpId: project.guideFacultyEmpId,
    specialization: project.specialization || "",
    type: project.type || "software",
    school: project.school,
    program: project.program || project.department,
    department: project.department,
    academicYear: project.academicYear,
  }));

  const response = await api.post("/coordinator/projects/bulk", { 
    projects,
    school,
    program: program || projectsList[0]?.department,
    academicYear,
    ignoreDepartmentMismatch: options.ignoreDepartmentMismatch
  }, {
    timeout: 120000, // 120s — bulk ops can be slow for large datasets
  });
  return response.data;
};

/**
 * Get project marks
 */
export const fetchProjectMarks = async (projectId) => {
  const response = await api.get(`/coordinator/projects/${projectId}/marks`);
  if (response.data.success) {
    const marks = response.data.data || [];
    const marksByStudent = {};

    marks.forEach((mark) => {
      // Ensure student is populated
      if (mark.student && mark.student.regNo) {
        const regNo = mark.student.regNo;
        if (!marksByStudent[regNo]) marksByStudent[regNo] = [];

        marksByStudent[regNo].push({
          reviewName: mark.reviewType || "Review",
          facultyType: mark.facultyType,
          components: mark.componentMarks || [],
          totalMarks: mark.totalMarks || 0,
          maxTotalMarks: mark.maxTotalMarks || 0,
          isSubmitted: mark.isSubmitted || false,
        });
      }
    });
    return { success: true, marksByStudent };
  }
  return response.data;
};

// ==================== Panel Management APIs ====================

/**
 * Fetch panels with filters
 */
export const fetchPanels = async (filters = {}) => {
  const response = await api.get("/coordinator/panels", { params: filters });
  if (response.data.success) {
    return {
      success: true,
      panels: response.data.data.map(adaptPanel),
    };
  }
  return response.data;
};

/**
 * Create panel
 */
export const createPanel = async (panelData) => {
  const response = await api.post("/coordinator/panels", panelData);
  return response.data;
};

/**
 * Bulk create panels
 */
export const bulkCreatePanels = async (panelsList) => {
  const response = await api.post("/coordinator/panels/bulk", {
    panels: panelsList,
  });
  return response.data;
};

/**
 * Auto create panels
 */
export const autoCreatePanels = async (data) => {
  const response = await api.post("/coordinator/panels/auto-create", data);
  return response.data;
};

/**
 * Delete panel
 */
export const deletePanel = async (panelId) => {
  const response = await api.delete(`/coordinator/panels/${panelId}`);
  return response.data;
};

/**
 * Assign panel to project
 */
export const assignPanelToProject = async ({ projectId, panelId }, context) => {
  const response = await api.post("/coordinator/projects/assign-panel", {
    ...context,
    projectId,
    panelId,
  });
  return response.data;
};

/**
 * Bulk assign panels to projects
 */
export const bulkAssignPanelsToProjects = async (assignments, context) => {
  const response = await api.post("/coordinator/panels/bulk-assign", {
    ...context,
    assignments,
  });
  return response.data;
};

/**
 * Auto assign panels to projects
 */
export const autoAssignPanels = async (filters) => {
  const response = await api.post("/coordinator/panels/auto-assign", filters);
  return response.data;
};

/**
 * Fetch panel summary statistics
 */
export const fetchPanelSummary = async (filters = {}) => {
  const response = await api.get("/coordinator/panels/summary", {
    params: filters,
  });
  return response.data;
};

/**
 * Update panel members only
 */
export const updatePanelMembers = async (panelId, data) => {
  const response = await api.put(`/coordinator/panels/${panelId}/members`, data);
  return response.data;
};

/**
 * Fetch details for multiple faculty members
 */
export const fetchFacultyDetailsBulk = async (employeeIds) => {
  const response = await api.post("/coordinator/faculty/details-bulk", {
    employeeIds,
  });
  return response.data;
};

// ==================== Request Management APIs ====================

/**
 * Fetch requests with filters
 */
export const fetchRequests = async (filters = {}) => {
  const response = await api.get("/coordinator/requests", { params: filters });
  if (response.data.success) {
    return {
      success: true,
      requests: response.data.data,
    };
  }
  return response.data;
};

/**
 * Approve request
 */
export const approveRequest = async (requestId, remarks = "") => {
  const response = await api.put(`/coordinator/requests/${requestId}/status`, {
    status: "approved",
    remarks,
  });
  return response.data;
};

/**
 * Reject request
 */
export const rejectRequest = async (requestId, remarks = "") => {
  const response = await api.put(`/coordinator/requests/${requestId}/status`, {
    status: "rejected",
    remarks,
  });
  return response.data;
};

/**
 * Approve multiple requests
 */
export const approveMultipleRequests = async (requestIds, remarks = "") => {
  const response = await api.post("/coordinator/requests/approve-multiple", {
    requestIds,
    remarks,
  });
  return response.data;
};

// ==================== Master Data APIs ====================

/**
 * Get academic years
 */
export const fetchAcademicYears = async () => {
  const response = await api.get("/coordinator/academic-years");
  return response.data;
};

/**
 * Get departments
 */
export const fetchDepartments = async () => {
  const response = await api.get("/coordinator/departments");
  return response.data;
};

/**
 * Request access to features
 */
export const requestAccess = async (data) => {
  const response = await api.post("/coordinator/request-access", data);
  return response.data;
};

/**
 * Get coordinator profile (includes school, program, academic year)
 */
export const fetchProfile = async () => {
  const response = await api.get("/coordinator/profile");
  return response.data;
};

/**
 * Get faculty master data (schools, programs, academic years)
 */
export const fetchFacultyMasterData = async () => {
  const response = await api.get("/faculty/master-data");
  return response.data;
};

/**
 * Get coordinator permissions
 */
export const fetchPermissions = async () => {
  const response = await api.get("/coordinator/permissions");
  return response.data;
};

// ==================== Report APIs ====================

/**
 * Fetch report data based on type
 */
export const fetchReportData = async (type, filters = {}) => {
  const response = await api.get("/coordinator/reports", {
    params: {
      type,
      ...filters,
    },
  });
  return response.data;
};

// Export all functions
export default {
  // Students
  fetchStudents,
  fetchStudentDetails,
  createStudent,
  bulkUploadStudents,
  updateStudent,
  deleteStudent,

  // Faculty
  fetchFaculty,
  createFaculty,
  bulkCreateFaculty,
  updateFaculty,
  deleteFaculty,

  // Projects
  fetchProjects,
  createProject,
  bulkCreateProjects,
  fetchProjectMarks,

  // Panels
  fetchPanels,
  createPanel,
  bulkCreatePanels,
  autoCreatePanels,
  deletePanel,
  updatePanelMembers,
  assignPanelToProject,
  bulkAssignPanelsToProjects,
  autoAssignPanels,
  fetchPanelSummary,
  fetchFacultyDetailsBulk,

  // Requests
  fetchRequests,
  approveRequest,
  rejectRequest,
  approveMultipleRequests,

  // Master Data
  fetchAcademicYears,
  fetchDepartments,
  requestAccess,
  fetchPermissions,
  fetchProfile,
  fetchFacultyMasterData,
  fetchReportData,
};
