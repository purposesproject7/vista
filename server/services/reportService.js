import BestProject from "../models/bestProjectSchema.js";
import ReviewBestProject from "../models/reviewBestProjectSchema.js";
import MarkingSchema from "../models/markingSchema.js";
import { panelForReview } from "../utils/facultyHelpers.js";
import { resolveReview, reviewNamesMatch } from "../utils/reviewIdentity.js";
import { canonicalContext, contextFields, contextValue, contextError, readMasterContext } from "../utils/academicContext.js";
import Student from "../models/studentSchema.js";
import Faculty from "../models/facultySchema.js";
import Project from "../models/projectSchema.js";
import Marks from "../models/marksSchema.js";
import Panel from "../models/panelSchema.js";
import MasterData from "../models/masterDataSchema.js";
import ActivityLogService from "./activityLogService.js";

function averagePanelMarks(panelMarks) {
    if (!panelMarks.size) return null;
    return [...panelMarks.values()].reduce((sum, marks) => sum + marks, 0) / panelMarks.size;
}

export class ReportService {
    /**
     * Main entry point to generate reports based on type works
     */
    static async generateReport(type, filters = {}) {
        filters = await this._resolveProgramFilter(filters);

        switch (type) {
            case "best-projects":
                return this.generateBestProjectsReport(filters);
            case "master-report":
                return this.generateMasterReport(filters);
            case "student-marks-range":
                return this.generateMarksRangeReport(filters);
            case "panel-marks-entry":
                return this.generatePanelStatusReport(filters);
            case "guide-student-list":
                return this.generateGuideStudentReport(filters);
            case "comprehensive-marks":
                return this.generateComprehensiveMarksReport(filters);
            case "faculty-workload":
                return this.generateFacultyWorkloadReport(filters);
            case "pending-marks":
                return this.generatePendingMarksReport(filters);
            case "marks-distribution":
                return this.generateMarksDistributionReport(filters);
            case "student-complete-details":
                return this.generateStudentCompleteReport(filters);
            case "faculty-time-sheet":
                return this.generateTimeSheetReport(filters);
            case "team-details":
                return this.generateTeamDetailsReport(filters);
            case "ppt-approval-status":
                return this.generatePPTApprovalReport(filters);
            default:
                throw new Error("Invalid report type");
        }
    }

    static async generateBestProjectsReport(filters) {
        const context = this._buildMatchQuery(filters);
        const [departmentAwards, reviewAwards] = await Promise.all([
            BestProject.find({ enabled: true, project: { $ne: null } }).select("project createdAt updatedAt").lean(),
            ReviewBestProject.find(context).populate("selectedBy", "name").lean(),
        ]);
        const nominations = [...departmentAwards, ...reviewAwards];
        const projects = await Project.find({
            ...context, _id: { $in: nominations.map(award => award.project) },
            status: { $in: ["active", "completed"] },
        }).select("name school program academicYear guideFaculty students")
            .populate("guideFaculty", "name").populate("students", "name regNo").lean();
        const schemas = await MarkingSchema.find({ _id: { $in: reviewAwards.map(award => award.rubric) } })
            .select("reviews.reviewName reviews.displayName").lean();
        const byProject = new Map(projects.map(project => [String(project._id), project]));
        const byRubric = new Map(schemas.map(schema => [String(schema._id), schema.reviews]));

        return nominations.flatMap(award => {
            const project = byProject.get(String(award.project));
            if (!project) return [];
            const review = byRubric.get(String(award.rubric))?.find(row => row.reviewName === award.reviewType);
            return [{
                School: project.school,
                Programme: project.program,
                "Academic Year": project.academicYear,
                Award: award.reviewType ? "Review Best Project" : "Department Best Project",
                Review: review?.displayName || award.reviewType || "",
                Project: project.name,
                Guide: project.guideFaculty?.name || "",
                Students: project.students.map(student => `${student.name} (${student.regNo})`).join(", "),
                "Selected By": award.selectedBy?.name || "",
                "Selected On": (award.reviewType ? award.createdAt : award.updatedAt)?.toISOString() || "",
            }];
        }).sort((left, right) => left.Programme.localeCompare(right.Programme) || left.Project.localeCompare(right.Project));
    }

    /**
     * 1. Master Report - All Data
     * Fetches data from multiple collections
     */
    static async generateMasterReport(filters) {
        // Determine query context if filters exist (e.g. for specific year)
        const baseQuery = this._buildMatchQuery(filters);
        const marksQuery = await this._buildMarksQuery(filters);
        const facultyQuery = await this._buildFacultyQuery(filters);

        const [students, faculty, projects, marks, panels] = await Promise.all([
            Student.find(baseQuery).select("-password -passwordResetToken -passwordResetExpires").lean(),
            Faculty.find(facultyQuery).select("-password").lean(),
            Project.find(baseQuery).populate("guideFaculty", "-password").populate("panel").lean(),
            Marks.find(marksQuery)
                .populate("student", "name regNo school program academicYear")
                .populate("project", "name")
                .sort({ submittedAt: 1, updatedAt: 1, _id: 1 }).lean(),
            Panel.find(baseQuery).populate("members.faculty", "name employeeId isActive").lean(),
        ]);

        const formattedStudents = await this._masterStudentRows(students, marks);

        const formattedMarks = marks.map(m => {
            const markObj = { ...m };
            for (const field of ["school", "program", "academicYear"]) {
                markObj[field] = m.student?.[field] ?? m[field];
            }
            markObj.studentName = m.student?.name || "Unknown";
            markObj.studentRegNo = m.student?.regNo || "Unknown";
            markObj.projectName = m.project?.name || "Unknown";
            markObj.studentId = m.student?._id || m.student;
            markObj.projectId = m.project?._id || m.project;
            
            // Delete the populated objects to avoid [object Object] in Excel
            delete markObj.student;
            delete markObj.project;

            // Handle componentMarks to be readable in Excel
            if (markObj.componentMarks) {
                markObj.componentsDetail = markObj.componentMarks.map(c => `${c.componentName}: ${c.componentTotal ?? c.marks}/${c.componentMaxTotal ?? c.maxMarks}`).join(", ");
                delete markObj.componentMarks;
            }

            return markObj;
        });

        const facultyByEmployeeId = await this._panelFacultyByEmployeeId(panels);
        const formattedPanels = panels.map(panel => {
            const roster = this._panelRoster(panel, facultyByEmployeeId);
            return {
                ...panel,
                facultyEmployeeIds: roster.map(member => member.employeeId).filter(Boolean).join(", "),
                members: roster.map(member => member.name && member.employeeId
                    ? `${member.name} (${member.employeeId})`
                    : member.name || member.employeeId).join(", "),
                specializations: (panel.specializations || []).join(", "),
            };
        });

        return {
            students: formattedStudents,
            faculty,
            projects,
            marks: formattedMarks,
            panels: formattedPanels,
        };
    }

    static async _masterStudentRows(students, marks) {
        const submitted = marks.filter(mark => mark.isSubmitted && mark.student)
            .map(mark => ({ ...mark }));
        // Keep the detailed Marks sheet's review IDs as stored.
        await this._normalizeReviewIds(submitted, students);

        const reviewsByStudent = new Map();
        for (const mark of submitted) {
            const studentId = String(mark.student._id);
            if (!reviewsByStudent.has(studentId)) reviewsByStudent.set(studentId, new Map());
            const reviews = reviewsByStudent.get(studentId);
            const key = JSON.stringify([mark.project?._id || mark.project, mark.reviewType]);
            if (!reviews.has(key)) reviews.set(key, { guide: null, panel: new Map() });
            const review = reviews.get(key);
            if (mark.facultyType === "guide") review.guide = mark.totalMarks;
            else if (mark.facultyType === "panel") review.panel.set(String(mark.faculty), mark.totalMarks);
        }

        return students.map(student => {
            let guideMarks = null;
            let panelMarks = null;
            const reviews = reviewsByStudent.get(String(student._id));
            for (const { guide, panel } of reviews?.values() || []) {
                if (guide !== null) guideMarks = (guideMarks ?? 0) + guide;
                const panelAverage = averagePanelMarks(panel);
                if (panelAverage !== null) panelMarks = (panelMarks ?? 0) + panelAverage;
            }
            return {
                ...student,
                guideMarks: guideMarks === null ? null : Number(guideMarks.toFixed(2)),
                panelMarks: panelMarks === null ? null : Number(panelMarks.toFixed(2)),
            };
        });
    }

    static async _panelFacultyByEmployeeId(panels) {
        const employeeIds = [...new Set(panels.flatMap(panel => [
            ...(panel.facultyEmployeeIds || []),
            ...(panel.members || []).map(member => member.facultyEmployeeId),
        ]).filter(Boolean))];
        const faculty = employeeIds.length
            ? await Faculty.find({ employeeId: { $in: employeeIds } }).select("name employeeId isActive").lean()
            : [];
        return new Map(faculty.map(member => [member.employeeId, member]));
    }

    static _panelRoster(panel, facultyByEmployeeId) {
        const roster = new Map();
        for (const member of panel.members || []) {
            const employeeId = member.faculty?.employeeId || member.facultyEmployeeId;
            const faculty = member.faculty || facultyByEmployeeId.get(employeeId);
            if (faculty || employeeId) roster.set(employeeId || String(faculty._id), faculty || { employeeId });
        }
        for (const employeeId of panel.facultyEmployeeIds || []) {
            if (employeeId && !roster.has(employeeId)) {
                roster.set(employeeId, facultyByEmployeeId.get(employeeId) || { employeeId });
            }
        }
        return [...roster.values()];
    }

    /**
     * 2. Students by Marks Range
     */
    static async generateMarksRangeReport(filters) {
        const { minMarks, maxMarks, ...queryFilters } = filters;
        const min = parseFloat(minMarks) || 0;
        const max = parseFloat(maxMarks) || 100;

        const query = await this._buildMarksQuery(queryFilters);

        // Fetch all marks matching the criteria
        const marks = await Marks.find(query)
            .populate("student", "name regNo")
            .populate("faculty", "name")
            .populate("project", "name")
            .lean();

        await this._normalizeReviewIds(marks);

        // 1. Group marks by student
        const studentMarksMap = {};
        marks.forEach(m => {
            if (!m.student) return;
            const sid = m.student._id.toString();
            if (!studentMarksMap[sid]) {
                studentMarksMap[sid] = {
                    student: m.student,
                    project: m.project,
                    reviews: {}
                };
            }
            if (!studentMarksMap[sid].reviews[m.reviewType]) {
                studentMarksMap[sid].reviews[m.reviewType] = [];
            }
            studentMarksMap[sid].reviews[m.reviewType].push(m);
        });

        const results = [];

        // 2. Calculate Effective Score for each student
        Object.values(studentMarksMap).forEach(data => {
            let totalObtained = 0;
            // let totalMax = 0;

            // Iterate reviews (e.g., Review 1, Review 2, PPT)
            Object.values(data.reviews).forEach(reviewMarks => {
                // reviewMarks is array of Mark docs for ONE review type
                // Separate Guide vs Panel
                const guideMarkParam = reviewMarks.find(r => r.facultyType === 'guide' && r.isSubmitted);
                const panelMarksParam = reviewMarks.filter(r => r.facultyType === 'panel' && r.isSubmitted);

                let guideScore = guideMarkParam ? (guideMarkParam.totalMarks || 0) : 0;
                // let guideMax = guideMarkParam ? (guideMarkParam.maxTotalMarks || 100) : 100;

                let panelScore = 0;
                // let panelMax = 0;
                if (panelMarksParam.length > 0) {
                    const validForAvg = panelMarksParam;
                    const pSum = validForAvg.reduce((sum, m) => sum + (m.totalMarks || 0), 0);
                    panelScore = pSum / validForAvg.length; // Average
                    // panelMax = panelMarksParam[0].maxTotalMarks || 100;
                }

                // Total for this review
                totalObtained += (guideScore + panelScore);

                // if(guideMarkParam) totalMax += guideMax;
                // if(panelMarksParam.length > 0) totalMax += panelMax;
            });

            // 3. Filter by Range
            if (totalObtained >= min && totalObtained <= max) {
                results.push({
                    regNo: data.student.regNo,
                    studentName: data.student.name,
                    projectName: data.project?.name,
                    marks: parseFloat(totalObtained.toFixed(2)),
                    facultyName: "Aggregated",
                    facultyType: "Mixed"
                });
            }
        });

        return results;
    }

    /**
     * 3. Panel Marks Entry Status
     */
    static async generatePanelStatusReport(filters) {
        const query = this._buildMatchQuery(filters);
        if (filters.panelId) query._id = filters.panelId;
        const panels = await Panel.find(query).populate("members.faculty", "name employeeId isActive").lean();
        const facultyByEmployeeId = await this._panelFacultyByEmployeeId(panels);
        const results = [];
        for (const panel of panels) {
            const context = { school: panel.school, program: panel.program, academicYear: panel.academicYear };
            const [projects, schema] = await Promise.all([
                Project.find({
                    ...context, status: { $in: ["active", "completed"] },
                    $or: [{ panel: panel._id }, { "reviewPanels.panel": panel._id }],
                }).select("students panel reviewPanels").lean(),
                MarkingSchema.findOne(context).lean(),
            ]);
            const roster = this._panelRoster(panel, facultyByEmployeeId);
            const facultyIds = roster.filter(member => member._id).map(member => member._id);
            const panelId = String(panel._id);
            // Legacy panels without a rubric had one evaluation per assigned student and evaluator.
            const reviewNames = schema
                ? schema.reviews.filter(review => review.isActive !== false && ["panel", "both"].includes(review.facultyType))
                    .map(review => review.reviewName)
                : [""];
            const projectsInScope = new Set();
            const studentsInScope = new Set();
            const expected = new Map();
            let projectReviewAssignments = 0;
            let studentReviewAssignments = 0;
            const submissionKey = (project, student, review, faculty) => JSON.stringify([project, student, review, faculty]);

            for (const project of projects) {
                const studentIds = new Set(project.students.map(String));
                for (const review of reviewNames) {
                    const assigned = review ? panelForReview(project, review) : project.panel;
                    if (String(assigned) !== panelId) continue;
                    projectsInScope.add(String(project._id));
                    projectReviewAssignments++;
                    studentReviewAssignments += studentIds.size;
                    for (const studentId of studentIds) {
                        studentsInScope.add(studentId);
                        for (const faculty of facultyIds) {
                            expected.set(submissionKey(project._id, studentId, review, faculty), studentId);
                        }
                    }
                }
            }

            const marks = expected.size ? await Marks.find({
                project: { $in: [...projectsInScope] },
                student: { $in: [...studentsInScope] },
                faculty: { $in: facultyIds },
                facultyType: "panel",
                isSubmitted: true,
            }).select("project student reviewType faculty").lean() : [];
            const submitted = new Set();
            for (const mark of marks) {
                const review = schema ? resolveReview(schema.reviews, mark.reviewType)?.reviewName : "";
                const key = submissionKey(mark.project, mark.student, review, mark.faculty);
                if (expected.has(key)) submitted.add(key);
            }

            const pendingStudents = new Set();
            for (const [key, student] of expected) {
                if (!submitted.has(key)) pendingStudents.add(student);
            }
            const pending = expected.size - submitted.size;
            results.push({
                panelName: panel.panelName,
                members: roster.map(member => member.name || member.employeeId).join(", "),
                panelMemberCount: facultyIds.length,
                totalProjects: projectsInScope.size,
                totalStudents: studentsInScope.size,
                projectReviewAssignments,
                studentReviewAssignments,
                expectedProjectEvaluations: facultyIds.length * projectReviewAssignments,
                expectedSubmissions: expected.size,
                marksSubmitted: submitted.size,
                pending,
                studentsWithPendingMarks: pendingStudents.size,
                status: !expected.size ? "No assignments" : pending ? "Pending" : "Completed",
            });
        }
        return results;
    }

    /**
     * 4. Guide-wise Student List
     */
    static async generateGuideStudentReport(filters) {
        const query = this._buildMatchQuery(filters);
        if (filters.guideId) {
            // Look up faculty _id if guideId is provided (assuming it's formatted properly)
            // If it's a string ID from frontend
            query.guideFaculty = filters.guideId;
        }

        const projects = await Project.find(query)
            .populate("guideFaculty", "name email department")
            .populate("students", "name regNo emailId")
            .lean();

        const flattened = [];
        projects.forEach(p => {
            p.students.forEach(s => {
                flattened.push({
                    guideName: p.guideFaculty?.name || "Unassigned",
                    guideEmail: p.guideFaculty?.email,
                    projectTitle: p.name,
                    studentName: s.name,
                    regNo: s.regNo,
                    email: s.emailId
                });
            });
        });

        return flattened.sort((a, b) => a.guideName.localeCompare(b.guideName));
    }

    /**
     * 5. Comprehensive Marks Report
     */
    static async generateComprehensiveMarksReport(filters) {
        const students = await Student.find(this._buildMatchQuery(filters))
            .select("regNo name school program academicYear").sort({ regNo: 1 }).lean();
        if (!students.length) return [];

        const studentIds = students.map(student => student._id);
        const [projects, marks] = await Promise.all([
            Project.find({ students: { $in: studentIds }, status: { $in: ["active", "completed"] } })
                .select("name students school program academicYear guideFaculty panel reviewPanels")
                .sort({ status: 1, updatedAt: -1, _id: 1 })
                .populate("guideFaculty", "name")
                .populate("panel", "panelName")
                .populate("reviewPanels.panel", "panelName")
                .lean(),
            Marks.find({ student: { $in: studentIds }, isSubmitted: true })
                .select("student project reviewType faculty facultyType totalMarks")
                .sort({ submittedAt: 1, updatedAt: 1, _id: 1 }).lean(),
        ]);

        const projectByStudent = new Map();
        for (const project of projects) {
            for (const student of project.students) {
                const studentId = String(student);
                if (!projectByStudent.has(studentId)) projectByStudent.set(studentId, project);
            }
        }
        const marksByStudent = new Map();
        for (const mark of marks) {
            const studentId = String(mark.student);
            const project = projectByStudent.get(studentId);
            if (project && String(mark.project) !== String(project._id)) continue;
            if (!marksByStudent.has(studentId)) marksByStudent.set(studentId, []);
            marksByStudent.get(studentId).push(mark);
        }
        const schemaFor = await this._reviewSchemaLookup(students.map(student =>
            projectByStudent.get(String(student._id)) || student
        ));
        const results = [];

        for (const student of students) {
            const studentId = String(student._id);
            const project = projectByStudent.get(studentId);
            const schema = schemaFor(project || student);
            const rows = new Map();
            const addReview = (id, review) => {
                if (!rows.has(id)) rows.set(id, { review, guide: null, panel: new Map() });
                return rows.get(id);
            };
            const activeReviews = (schema?.reviews || []).filter(review => review.isActive !== false)
                .sort((left, right) => left.order - right.order);
            for (const review of activeReviews) addReview(review.reviewName, review);
            for (const mark of marksByStudent.get(studentId) || []) {
                const review = resolveReview(schema?.reviews, mark.reviewType);
                const row = addReview(review?.reviewName || mark.reviewType, review);
                if (mark.facultyType === "guide") row.guide = mark.totalMarks;
                else if (mark.facultyType === "panel") row.panel.set(String(mark.faculty), mark.totalMarks);
            }
            if (!rows.size) addReview("N/A");

            for (const [reviewType, { review, guide, panel }] of rows) {
                const expectsGuide = review?.facultyType !== "panel";
                const expectsPanel = review?.facultyType !== "guide";
                const panelAverage = averagePanelMarks(panel);
                const assignedPanel = project && (reviewType === "N/A" ? project.panel : panelForReview(project, reviewType));
                results.push({
                    regNo: student.regNo,
                    name: student.name,
                    projectTitle: project?.name || "Not Assigned",
                    guideName: project?.guideFaculty?.name || "Unassigned",
                    panelName: expectsPanel ? assignedPanel?.panelName || "Unassigned" : "N/A",
                    reviewType,
                    reviewName: review?.displayName || reviewType,
                    guideMarks: guide ?? (expectsGuide ? "Pending" : "N/A"),
                    panelMarks: panelAverage === null ? (expectsPanel ? "Pending" : "N/A") : Number(panelAverage.toFixed(2)),
                    "Evaluated By (Count)": panel.size || "N/A",
                    total: Number(((guide ?? 0) + (panelAverage ?? 0)).toFixed(2)),
                });
            }
        }
        return results;
    }

    /**
     * 6. Faculty Workload Report
     */
    static async generateFacultyWorkloadReport(filters) {
        const facultyQuery = await this._buildFacultyQuery(filters);
        const facultyList = await Faculty.find(facultyQuery).lean();
        const results = [];

        const projectPanelQuery = this._buildMatchQuery(filters);

        for (const f of facultyList) {
            // Count projects as Guide
            const guideCount = await Project.countDocuments({
                ...projectPanelQuery,
                guideFaculty: f._id,
                status: "active"
            });

            // Count panels they are part of
            const panelCount = await Panel.countDocuments({
                ...projectPanelQuery,
                $or: [{ "members.faculty": f._id }, { facultyEmployeeIds: f.employeeId }]
            });

            results.push({
                name: f.name,
                email: f.emailId,
                designation: f.designation,
                projectsGuided: guideCount,
                panelsAssigned: panelCount,
                totalWorkload: guideCount + panelCount // Simple metric
            });
        }

        return results.sort((a, b) => b.totalWorkload - a.totalWorkload);
    }

    /**
     * 7. Pending Marks Report
     */
    static async generatePendingMarksReport(filters) {
        const statusFilter = filters.status || 'both-pending';
        const query = this._buildMatchQuery(filters);
        delete query.status; // Remove status from mongo query

        const students = await Student.find(query).lean();
        const studentIds = students.map(s => s._id);

        const [projects, marks] = await Promise.all([
            Project.find({ students: { $in: studentIds } }).populate("guideFaculty").populate("panel").lean(),
            Marks.find({ student: { $in: studentIds } }).lean()
        ]);

        const projectsByStudentId = {};
        for (const p of projects) {
            for (const sId of p.students) {
                projectsByStudentId[sId.toString()] = p;
            }
        }

        const marksByStudentId = {};
        for (const m of marks) {
            const sId = m.student.toString();
            if (!marksByStudentId[sId]) marksByStudentId[sId] = [];
            marksByStudentId[sId].push(m);
        }

        const results = [];

        for (const student of students) {
            const studentStrId = student._id.toString();
            const project = projectsByStudentId[studentStrId];
            if (!project) continue;

            const studentMarks = marksByStudentId[studentStrId] || [];
            const hasGuideMark = studentMarks.some(m => m.facultyType === 'guide' && m.isSubmitted);
            const hasPanelMark = studentMarks.some(m => m.facultyType === 'panel' && m.isSubmitted);

            let status = '';
            if (!hasGuideMark && !hasPanelMark) status = 'Both Pending';
            else if (!hasGuideMark) status = 'Guide Pending';
            else if (!hasPanelMark) status = 'Panel Pending';
            else status = 'Complete';

            // Filter based on requested status
            if (statusFilter === 'guide-pending' && hasGuideMark) continue;
            if (statusFilter === 'panel-pending' && hasPanelMark) continue;
            if (statusFilter === 'both-pending' && (hasGuideMark || hasPanelMark)) continue;
            if (statusFilter === 'complete' && status !== 'Complete') continue;

            if (status !== 'Complete') {
                results.push({
                    regNo: student.regNo,
                    name: student.name,
                    projectTitle: project.name,
                    guide: project.guideFaculty?.name,
                    panel: project.panel?.panelName,
                    pendingStatus: status
                });
            }
        }

        return results;
    }

    /**
     * 8. Marks Distribution Analysis
     */
    static async generateMarksDistributionReport(filters) {
        const query = await this._buildMarksQuery(filters);
        // Historical marks may carry the faculty's programme. Scope through
        // their students so those records are included in the correct report.
        const marks = await Marks.find(query).lean();

        await this._normalizeReviewIds(marks);

        // Group by student to get effective total score
        const studentScores = {};
        marks.forEach(m => {
            const sid = m.student.toString();
            if (!studentScores[sid]) studentScores[sid] = { reviews: {} };

            if (!studentScores[sid].reviews[m.reviewType]) studentScores[sid].reviews[m.reviewType] = [];
            studentScores[sid].reviews[m.reviewType].push(m);
        });

        let totalStudentsProcessed = 0;
        const distribution = {
            '0-40%': 0,
            '41-60%': 0,
            '61-80%': 0,
            '81-90%': 0,
            '91-100%': 0
        };

        Object.values(studentScores).forEach(studentData => {
            let totalObtained = 0;
            let grandMax = 0;

            Object.values(studentData.reviews).forEach(reviewMarks => {
                const guideMarkParam = reviewMarks.find(r => r.facultyType === 'guide' && r.isSubmitted);
                const panelMarksParam = reviewMarks.filter(r => r.facultyType === 'panel' && r.isSubmitted);

                let guideScore = guideMarkParam ? (guideMarkParam.totalMarks || 0) : 0;
                let guideMax = guideMarkParam ? (guideMarkParam.maxTotalMarks || 100) : 100;

                let panelScore = 0;
                let panelMax = 0;
                if (panelMarksParam.length > 0) {
                    const validForAvg = panelMarksParam;
                    const pSum = validForAvg.reduce((sum, m) => sum + (m.totalMarks || 0), 0);
                    panelScore = pSum / validForAvg.length;
                    panelMax = validForAvg[0].maxTotalMarks || 100;
                }

                totalObtained += (guideScore + panelScore);
                if (guideMarkParam) grandMax += guideMax;
                if (panelMarksParam.length > 0) grandMax += panelMax;
            });

            if (grandMax > 0) {
                totalStudentsProcessed++;
                const percentage = (totalObtained / grandMax) * 100;

                if (percentage <= 40) distribution['0-40%']++;
                else if (percentage <= 60) distribution['41-60%']++;
                else if (percentage <= 80) distribution['61-80%']++;
                else if (percentage <= 90) distribution['81-90%']++;
                else distribution['91-100%']++;
            }
        });

        // Transform for table
        return Object.entries(distribution).map(([range, count]) => ({
            range,
            count,
            percentageOfStudents: totalStudentsProcessed ? ((count / totalStudentsProcessed) * 100).toFixed(2) + '%' : '0%'
        }));
    }

    /**
     * 9. Student Complete Details
     */
    static async generateStudentCompleteReport(filters) {
        return this.generateComprehensiveMarksReport(filters);
        // Similar to comprehensive but maybe with more contact info?
        // Reusing comprehensive for now as it covers the basics (Reg, Name, Project, Marks)
    }

    static async _normalizeReviewIds(marks, studentRows = []) {
        if (!marks.length) return;
        if (!studentRows.length) {
            const ids = marks.map(mark => mark.student?._id || mark.student).filter(Boolean);
            studentRows = await Student.find({ _id: { $in: ids } }).select('school program academicYear').lean();
        }
        const students = new Map(studentRows.map(student => [String(student._id), student]));
        // A mark is graded on its team's rubric (the evaluation context), which may
        // belong to another programme than the student's. No team: home context.
        const projectIds = [...new Set(marks.map(mark => String(mark.project?._id || mark.project || '')).filter(Boolean))];
        const projects = new Map((projectIds.length ? await Project.find({ _id: { $in: projectIds } }).select('school program academicYear').lean() : [])
            .map(project => [String(project._id), project]));
        const evaluationContext = mark => projects.get(String(mark.project?._id || mark.project)) || students.get(String(mark.student?._id || mark.student));
        const schemaFor = await this._reviewSchemaLookup(marks.map(evaluationContext).filter(Boolean));
        for (const mark of marks) {
            const context = evaluationContext(mark);
            const schema = context && schemaFor(context);
            if (schema) mark.reviewType = resolveReview(schema.reviews, mark.reviewType)?.reviewName || mark.reviewType;
        }
    }

    static async _reviewSchemaLookup(records) {
        const master = await readMasterContext();
        const key = record => {
            const context = canonicalContext(record, master, { strict: false });
            return contextFields.map(field => contextValue(context[field])).join('|');
        };
        const contexts = new Set(records.map(key));
        const schemas = new Map();
        for (const schema of await MarkingSchema.find({}).lean()) {
            const schemaKey = key(schema);
            if (!contexts.has(schemaKey)) continue;
            if (schemas.has(schemaKey)) throw contextError('Conflicting marking schemas exist for this report context.');
            schemas.set(schemaKey, schema);
        }
        return record => schemas.get(key(record));
    }

    static async _buildMarksQuery(filters) {
        const context = this._buildMatchQuery(filters);
        if (Object.keys(context).length === 0) return {};
        const students = await Student.find(context).select("_id").lean();
        return { student: { $in: students.map(student => student._id) } };
    }

    static async _buildFacultyQuery(filters) {
        const context = this._buildMatchQuery(filters);
        if (Object.keys(context).length === 0) return {};
        const [projects, panels] = await Promise.all([
            Project.find(context).select("guideFaculty").lean(),
            Panel.find(context).select("members.faculty facultyEmployeeIds").lean(),
        ]);
        const assignedIds = [
            ...projects.map(project => project.guideFaculty),
            ...panels.flatMap(panel => (panel.members || []).map(member => member.faculty)),
        ].filter(Boolean);
        const profileContext = { ...context };
        delete profileContext.academicYear;
        const employeeIds = panels.flatMap(panel => panel.facultyEmployeeIds || []);
        const assignments = { $or: [{ _id: { $in: assignedIds } }, { employeeId: { $in: employeeIds } }] };
        // Profiles do not have an academic year. An assignment proves that a
        // faculty member belongs in the selected programme even if their
        // profile lists IDP or a different school.
        return Object.keys(profileContext).length
            ? { $or: [profileContext, assignments] }
            : assignments;
    }

    // Helper to standardise filters
    static _buildMatchQuery(filters) {
        const query = {};

        if (filters.school) {
            if (Array.isArray(filters.school)) {
                query.school = { $in: filters.school.map(value => this._exactMatchRegex(value)) };
            } else {
                query.school = this._exactMatchRegex(filters.school);
            }
        }

        const programValue = filters.programme ?? filters.program;
        if (programValue) {
            if (Array.isArray(programValue)) {
                query.program = { $in: programValue.map(value => this._exactMatchRegex(value)) };
            } else {
                query.program = this._exactMatchRegex(programValue);
            }
        }

        const yearValue = filters.year ?? filters.academicYear;
        if (yearValue) {
            query.academicYear = this._exactMatchRegex(yearValue);
        }

        return query;
    }

    static async _resolveProgramFilter(filters) {
        const selectedPrograms = filters.programme ?? filters.program;
        if (!selectedPrograms && !filters.school) return filters;

        const selectedValues = (Array.isArray(selectedPrograms) ? selectedPrograms : [selectedPrograms || ""])
            .map(value => String(value).trim())
            .filter(Boolean);

        const masterData = await MasterData.findOne().select("schools programs").lean();
        if (!masterData) return filters;

        const selectedSchools = filters.school
            ? (Array.isArray(filters.school) ? filters.school : [filters.school])
                .map(value => String(value).trim().toLowerCase())
            : [];
        const schoolValues = new Set(selectedSchools);
        for (const school of masterData.schools || []) {
            if (selectedSchools.includes(String(school.code).trim().toLowerCase()) ||
                selectedSchools.includes(String(school.name).trim().toLowerCase())) {
                schoolValues.add(String(school.code).trim().toLowerCase());
                schoolValues.add(String(school.name).trim().toLowerCase());
            }
        }

        const matchingPrograms = (masterData.programs || []).filter(program => {
            const matchesProgram = selectedValues.some(value =>
                [program.name, program.code].some(candidate =>
                    String(candidate).trim().toLowerCase() === value.toLowerCase()
                )
            );
            const matchesSchool = schoolValues.size === 0 ||
                schoolValues.has(String(program.school).trim().toLowerCase());
            return matchesProgram && matchesSchool;
        });

        const programValues = new Set(selectedValues);
        for (const program of matchingPrograms) {
            programValues.add(String(program.name).trim());
            programValues.add(String(program.code).trim());
        }

        return {
            ...filters,
            ...(schoolValues.size ? { school: [...schoolValues] } : {}),
            ...(programValues.size ? { programme: [...programValues] } : {}),
        };
    }

    static _exactMatchRegex(value) {
        const escaped = String(value).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return new RegExp(`^\\s*${escaped}\\s*$`, "i");
    }

    /**
     * 10. Faculty Time Sheet
     */
    static async generateTimeSheetReport(filters) {
        const logs = await ActivityLogService.getTimeSheetData(filters);

        // Calculate summary stats
        const totalActions = logs.length;
        const uniqueFaculty = new Set(logs.map(l => l.employeeId)).size;
        const loginCount = logs.filter(l => l.action === 'LOGIN').length;
        const marksEntryCount = logs.filter(l => l.action === 'MARK_ENTRY' || l.action === 'MARK_UPDATE').length;

        const summary = [
            { Metric: 'Total Recorded Actions', Value: totalActions },
            { Metric: 'Unique Faculty Active', Value: uniqueFaculty },
            { Metric: 'Total Logins', Value: loginCount },
            { Metric: 'Marks Entry/Updates', Value: marksEntryCount },
            { Metric: 'Generated At', Value: new Date().toLocaleString() }
        ];

        return {
            summary,
            logs
        };
    }

    /**
     * 11. Team Details Report
     */
    static async generateTeamDetailsReport(filters) {
        const query = this._buildMatchQuery(filters);

        // Fetch projects with all necessary populates
        // We need students, guide, and panel members
        const projects = await Project.find(query)
            .populate('students', 'name regNo emailId phoneNumber')
            .populate('guideFaculty', 'name email employeeId')
            .populate({
                path: 'panel',
                select: 'panelName members',
                populate: {
                    path: 'members.faculty',
                    select: 'name employeeId'
                }
            })
            .lean();

        // Sort by Project Name
        projects.sort((a, b) => a.name.localeCompare(b.name));

        const results = [];

        for (const p of projects) {
            // Format panel info
            let panelMembersList = [];
            if (p.panel?.members && p.panel.members.length > 0) {
                panelMembersList = p.panel.members
                    .map(m => m.faculty?.name)
                    .filter(Boolean);
            }
            const panelMembersStr = panelMembersList.join(", ") || "Unassigned";

            const panelName = p.panel?.panelName || (p.panel ? "Unnamed Panel" : "Unassigned");

            // Format Students - Create a string list
            // For Excel, newline works well in a cell if wrap text is on. Or comma.
            const studentDetails = p.students.map(s => `${s.name} (${s.regNo})`).join(", ");
            const studentCount = p.students.length;

            const sdgGoalsStr = p.sdgGoal ? p.sdgGoal : "None";

            results.push({
                "Project Title": p.name,
                "Status": p.status,
                "Academic Year": p.academicYear,
                "Program": p.program,
                "Guide Name": p.guideFaculty?.name || "Unassigned",
                "Guide EmpID": p.guideFaculty?.employeeId || "N/A",
                "Panel Name": panelName,
                "Panel Members": panelMembersStr,
                "Student Count": studentCount,
                "Students": studentDetails,
                "SDG Goals": sdgGoalsStr
            });
        }

        return results;
    }

    /**
     * 12. PPT Approval Status Report
     * Lists every project with its PPT approval status per review type.
     * Useful for verifying which projects have had their PPT approved by the guide
     * before a panel review session.
     */
    static async generatePPTApprovalReport(filters) {
        const query = this._buildMatchQuery(filters);

        const projects = await Project.find(query)
            .populate('students', 'name regNo')
            .populate('guideFaculty', 'name employeeId')
            .populate({
                path: 'panel',
                select: 'panelName members',
                populate: {
                    path: 'members.faculty',
                    select: 'name'
                }
            })
            .populate('pptApprovals.approvedBy', 'name employeeId')
            .lean();

        const results = [];

        for (const project of projects) {
            // Collect all review types referenced in pptApprovals
            // If a project has no pptApprovals array we still want one row per project.
            const approvals = project.pptApprovals && project.pptApprovals.length > 0
                ? project.pptApprovals
                : [{ reviewType: 'N/A', isApproved: false, approvedBy: null, approvedAt: null }];

            const studentNames = (project.students || []).map(s => `${s.name} (${s.regNo})`).join(', ');
            const panelName = project.panel?.panelName || 'Unassigned';
            const panelMembers = (project.panel?.members || [])
                .map(m => m.faculty?.name)
                .filter(Boolean)
                .join(', ') || 'Unassigned';

            for (const approval of approvals) {
                results.push({
                    'Project Title': project.name,
                    'Students': studentNames,
                    'Academic Year': project.academicYear,
                    'Program': project.program,
                    'School': project.school,
                    'Guide Name': project.guideFaculty?.name || 'Unassigned',
                    'Guide EmpID': project.guideFaculty?.employeeId || 'N/A',
                    'Panel Name': panelName,
                    'Panel Members': panelMembers,
                    'Review Type': approval.reviewType,
                    'PPT Approved by Guide': approval.isApproved ? 'Yes' : 'No',
                    'Approved By': approval.approvedBy?.name || (approval.isApproved ? 'Unknown' : 'Pending'),
                    'Approved At': approval.approvedAt
                        ? new Date(approval.approvedAt).toLocaleString()
                        : 'N/A',
                });
            }
        }

        // Sort by Project Title then Review Type
        results.sort((a, b) => {
            const titleCmp = a['Project Title'].localeCompare(b['Project Title']);
            if (titleCmp !== 0) return titleCmp;
            return a['Review Type'].localeCompare(b['Review Type']);
        });

        return results;
    }
}
