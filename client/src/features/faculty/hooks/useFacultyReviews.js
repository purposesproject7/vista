import { useState, useEffect, useCallback } from 'react';
import api from '../../../services/api';
import { reviewNamesMatch } from '../../../shared/utils/reviewHelpers';
import { isDeadlinePassed, isReviewActive } from '../../../shared/utils/dateHelpers';

export const useFacultyReviews = (facultyId, filters = {}) => {
    const [reviews, setReviews] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const [refreshTrigger, setRefreshTrigger] = useState(0);
    const [configuredReviews, setConfiguredReviews] = useState([]);
    const [assignments, setAssignments] = useState({ panel: [], guide: [] });

    const refreshReviews = useCallback(() => {
        setRefreshTrigger(prev => prev + 1);
    }, []);

    useEffect(() => {
        let cancelled = false;
        const controller = new AbortController();
        setReviews([]);
        setConfiguredReviews([]);
        setAssignments({ panel: [], guide: [] });
        setError(null);
        if (!facultyId || !filters.school || !filters.year || !filters.program || filters.program === 'All Programs') {
            setLoading(false);
            return () => controller.abort();
        }
        const fetchReviews = async () => {
            try {
                setLoading(true);

                // Fetch Data in Parallel
                const [schemaRes, projectsRes, marksRes, requestsRes] = await Promise.allSettled([
                    // Only fetch schema if a valid program is selected
                    (filters.program && filters.program !== 'All Programs')
                        ? api.get('/faculty/marking-schema', {
                            signal: controller.signal,
                            params: {
                                academicYear: filters.year,
                                school: filters.school,
                                program: filters.program
                            }
                        })
                        : Promise.resolve({ data: { success: true, data: null } }),

                    api.get('/faculty/projects', {
                        signal: controller.signal,
                        params: {
                            academicYear: filters.year,
                            school: filters.school,
                            program: filters.program === 'All Programs' ? undefined : filters.program
                        }
                    }),

                    api.get('/faculty/marks', { signal: controller.signal, params: { _t: Date.now() } }),

                    api.get('/faculty/requests', { signal: controller.signal, params: { _t: Date.now() } })
                ]);

                if (cancelled) return;
                const dataFrom = result => {
                    if (result.status === 'rejected') throw result.reason;
                    if (result.value?.data?.success === false) throw new Error(result.value.data.message);
                    return result.value.data;
                };
                const { data: rawProjects, facultyId: effectiveFacultyId = facultyId, employeeId: effectiveEmpId = '' } = dataFrom(projectsRes);
                const assignedProjects = Array.isArray(rawProjects)
                    ? rawProjects
                    : [...(rawProjects?.guideProjects || []), ...(rawProjects?.panelProjects || [])];
                const projectsById = new Map();
                for (const project of assignedProjects) {
                    if (!project.status || project.status === 'active') {
                        const id = String(project._id);
                        if (!projectsById.has(id)) projectsById.set(id, project);
                    }
                }
                const projects = [...projectsById.values()];

                // Team rosters are available before grading is configured.
                const panelAssignments = projects.filter(project => {
                    const panel = project.panel;
                    return panel?.members?.some(member => String(member.faculty?._id || member.faculty) === String(effectiveFacultyId))
                        || (effectiveEmpId && panel?.facultyEmployeeIds?.some(id => String(id) === String(effectiveEmpId)));
                }).map(project => ({ ...project, role: 'panel' }));
                const guideAssignments = projects.filter(project =>
                    String(project.guideFaculty?._id || project.guideFaculty) === String(effectiveFacultyId)
                ).map(project => ({ ...project, role: 'guide' }));
                setAssignments({ panel: panelAssignments, guide: guideAssignments });

                const schema = dataFrom(schemaRes).data;
                if (!schema) throw new Error('Reviews are not configured for this programme and academic year.');
                const myRequests = dataFrom(requestsRes).data;
                const markData = dataFrom(marksRes).data;
                const marksList = markData?.student_marks || (Array.isArray(markData) ? markData : []);

                // Transform Data
                setConfiguredReviews((schema.reviews || []).filter(r => r.isActive !== false));
                const adaptedReviews = (schema.reviews || []).filter(r => r.isActive !== false).map(reviewSchema => {
                    const reviewId = reviewSchema.reviewName; // e.g., "Review 1"


                    // Filter teams relevant to this review
                    const relevantTeams = projects.filter(project => {
                        // Held out until the guide accepts the title & abstract (admin setting)
                        if (project.reviewsLocked) return false;

                        // 1. Is faculty the guide?
                        const guideId = String(project.guideFaculty?._id || project.guideFaculty);
                        const isGuide = guideId === String(effectiveFacultyId);

                        // 2. Is faculty in the panel for THIS specific review?
                        const reviewPanelAssignment = project.reviewPanels?.find(rp => reviewNamesMatch(rp.reviewType, reviewId));
                        const assignedPanel = reviewPanelAssignment ? reviewPanelAssignment.panel : project.panel;

                        const panelMembers = assignedPanel?.members || [];
                        const panelEmpIds = assignedPanel?.facultyEmployeeIds || [];

                        const isInPanelMember = panelMembers.some(m => String(m.faculty?._id || m.faculty) === String(effectiveFacultyId));
                        const isInPanelEmp = effectiveEmpId && panelEmpIds.some(eid => String(eid) === String(effectiveEmpId));
                        const isInPanel = assignedPanel?.isActive !== false && (isInPanelMember || isInPanelEmp);

                        // Match against review schema type
                        const canBeGuide = String(reviewSchema.facultyType).toLowerCase() === 'guide' || String(reviewSchema.facultyType).toLowerCase() === 'both';
                        const canBePanel = String(reviewSchema.facultyType).toLowerCase() === 'panel' || String(reviewSchema.facultyType).toLowerCase() === 'both';

                        // Check against Dashboard Role Filter
                        const roleFilter = filters.role?.toLowerCase() || 'all roles';

                        let matches = false;
                        if (roleFilter === 'guide') {
                            matches = isGuide;
                        } else if (roleFilter === 'panel') {
                            matches = isInPanel && canBePanel;
                        } else {
                            matches = (isGuide && canBeGuide) || (isInPanel && canBePanel);
                        }

                        return matches;
                    }).map(project => {
                        // A team is "marked" if every student has a submitted mark entry
                        const projectMarks = marksList.filter(m =>
                            String(m.project?._id || m.project) === String(project._id) &&
                            reviewNamesMatch(m.reviewType, reviewId)
                        );

                        const activeStudents = project.students || [];
                        const isGuideForTeam = String(project.guideFaculty?._id || project.guideFaculty) === String(effectiveFacultyId);
                        const currentRole = filters.role === 'panel' ? 'panel' : (isGuideForTeam ? 'guide' : 'panel');
                        
                        const allStudentsMarked = activeStudents.length > 0 && activeStudents.every(student => {
                            const sId = String(student._id || student);
                            return projectMarks.some(m =>
                                String(m.student?._id || m.student) === sId &&
                                m.isSubmitted &&
                                m.facultyType === currentRole
                            );
                        });

                        const isGuide = String(project.guideFaculty?._id || project.guideFaculty) === String(effectiveFacultyId);

                        const reviewPanelAssignment = project.reviewPanels?.find(rp => reviewNamesMatch(rp.reviewType, reviewId));
                        const isTempPanel = reviewPanelAssignment?.panel?.members?.some(m => String(m.faculty?._id || m.faculty) === String(effectiveFacultyId)) ||
                            (effectiveEmpId && reviewPanelAssignment?.panel?.facultyEmployeeIds?.includes(effectiveEmpId));

                        let roleLabel = 'Guide';
                        if (currentRole === 'panel' && isTempPanel) roleLabel = 'Temporary Panel';
                        else if (currentRole === 'panel') roleLabel = 'Panel';

                        const activePanel = reviewPanelAssignment ? reviewPanelAssignment.panel : project.panel;

                        // Find Request Status
                        // We need to see if ANY student in this team has a pending request for this review?
                        // Or since we now do team-based requests (cascading), checking just one is enough but filtering by project/review is safer.
                        const activeRequest = myRequests.find(r =>
                            String(r.project?._id || r.project) === String(project._id) &&
                            reviewNamesMatch(r.reviewType, reviewId) &&
                            r.requestType === 'mark_edit' // Only care about edit requests
                        );

                        // If multiple exist (legacy), take the latest. Backend sort is descending createdAt, so find() gets latest.
                        const requestStatus = activeRequest ? activeRequest.status : null;

                        return {
                            id: project._id,
                            name: project.name, // Removed "Team " prefix
                            projectTitle: project.name,
                            students: activeStudents.map(s => {
                                const sId = String(s._id || s);
                                    const studentMark = projectMarks.find(m => String(m.student?._id || m.student) === sId && m.facultyType === currentRole);
                                const guideMark = projectMarks.find(m => String(m.student?._id || m.student) === sId && m.facultyType === 'guide');

                                const isGuidePAT = s.PAT || guideMark?.pat || guideMark?.remarks?.includes('[PAT]') || false;

                                return {
                                    student_id: s._id,
                                    student_name: s.name,
                                    roll_no: s.regNo,
                                    email: s.emailId,
                                    profile_image: s.profileImage || null,
                                    existingMarks: studentMark?.componentMarks || [],
                                    existingMeta: {
                                        comment: studentMark?.remarks || '',
                                        isSubmitted: studentMark?.isSubmitted || false,
                                        attendance: studentMark?.attendance || (studentMark?.remarks?.includes('[ABSENT]') ? 'absent' : 'present'),
                                        pat: studentMark?.pat || (studentMark?.remarks?.includes('[PAT]') ? true : false)
                                    },
                                    isGuidePAT: isGuidePAT,
                                    marksId: studentMark?._id, // EXPOSE THE MARKS ID FOR UPDATES
                                    totalMarks: studentMark?.totalMarks || 0,
                                    maxTotalMarks: studentMark?.maxTotalMarks || 0
                                };
                            }),
                            marksEntered: allStudentsMarked,
                            guideId: project.guideFaculty?._id || project.guideFaculty,
                            panelName: activePanel?.panelName || activePanel?.name || 'TBD',
                            venue: isGuide ? null : (activePanel?.venue || 'TBD'),
                            reviewDateTime: activePanel?.dateTime || null,
                            role: currentRole,
                            roleLabel: roleLabel, // "Temporary Panel", "Panel", "Guide"
                            sdgGoal: project.sdgGoal || null,
                            pptApprovals: project.pptApprovals || [], // Pass PPT approvals to UI
                            requestStatus: requestStatus, // 'pending', 'approved', 'rejected' or null
                            activeRequest: activeRequest,
                            isUnlocked: requestStatus === 'approved' // Unlock if request is approved
                        };
                    });


                    // Adapt components/rubrics and generate levels
                    const rubrics = (reviewSchema.components || []).map(comp => {
                        const maxMarks = comp.maxMarks ?? 20;
                        const steps = 5;
                        const levels = [];

                        // Generate appropriate levels (0 to maxMarks)
                        // Heuristic: 0, 25%, 50%, 75%, 100% of Max Marks
                        for (let i = 0; i <= steps; i++) {
                            const val = Math.round((i / steps) * maxMarks * 10) / 10;
                            if (levels.length > 0 && levels[levels.length - 1].score === val) continue;

                            let label = 'Fair';
                            if (i === 0) label = 'Poor';
                            else if (i === steps) label = 'Excellent';
                            else if (i === Math.floor(steps / 2)) label = 'Average';
                            else if (i > Math.floor(steps / 2)) label = 'Good';

                            levels.push({
                                score: val,
                                label: label
                            });
                        }

                        return {
                            rubric_id: comp.componentId || comp._id || comp.name,
                            component_name: comp.name,
                            component_description: comp.description || '',
                            max_marks: maxMarks,
                            sub_components: comp.subComponents?.map(sub => ({
                                sub_id: sub.name,
                                name: sub.name,
                                description: sub.description,
                                max_marks: sub.weight
                            })) || [],
                            levels: levels
                        };
                    });

                    return {
                        id: reviewId,
                        name: reviewSchema.displayName,
                        startDate: reviewSchema.deadline?.from,
                        endDate: reviewSchema.deadline?.to,
                        type: filters.role && filters.role !== 'All Roles' ? filters.role.toLowerCase() : (reviewSchema.facultyType === 'both' ? 'both' : reviewSchema.facultyType),
                        facultyType: reviewSchema.facultyType,
                        pptRequired: reviewSchema.pptRequired || false,
                        showPreviousPanelMarks: reviewSchema.showPreviousPanelMarks || false,
                        bestProjectEnabled: reviewSchema.bestProjectEnabled || false,
                        rubrics: rubrics,
                        teams: relevantTeams
                    };
                }).filter(r => r.teams.length > 0);

                setReviews(adaptedReviews);

                setError(null);
            } catch (err) {
                if (cancelled) return;
                setReviews([]);
                setConfiguredReviews([]);
                setError(err.response?.data?.message || err.message || 'Failed to load reviews. Please retry.');
            } finally {
                if (!cancelled) setLoading(false);
            }
        };

        fetchReviews();
        return () => { cancelled = true; controller.abort(); };
    }, [facultyId, filters.school, filters.program, filters.year, filters.role, refreshTrigger]);

    // ---------------------------------------------------------------------------
    // Section classification is done at TEAM level, not review level.
    // A review with mixed completion will have its teams split across sections:
    //   - Teams with all marks submitted  → Completed
    //   - Teams missing marks (past deadline) → Deadline Passed
    //   - Teams missing marks (within window) → Active
    // ---------------------------------------------------------------------------

    // Active: review window is currently open AND the team still has pending marks.
    // Show all teams within active reviews so the faculty can track full progress.
    const active = reviews
        .filter(r => isReviewActive(r.startDate, r.endDate) && r.teams.some(t => !t.marksEntered))
        .map(r => ({ ...r })); // keep all teams visible in active for progress tracking

    // Deadline Passed: deadline is over AND the team is still missing marks.
    // Marked teams from the same review will appear in Completed instead.
    const deadlinePassed = reviews
        .filter(r => isDeadlinePassed(r.endDate) && r.teams.some(t => !t.marksEntered))
        .map(r => ({
            ...r,
            teams: r.teams.filter(t => !t.marksEntered) // only show the pending teams
        }));

    // Completed: any team whose every student has a submitted mark.
    // Includes:
    //   - All-marked teams from past-deadline reviews (split out of Deadline Passed)
    //   - All-marked teams from active reviews that finished early
    const past = reviews
        .filter(r => r.teams.some(t => t.marksEntered))
        .map(r => ({
            ...r,
            teams: r.teams.filter(t => t.marksEntered) // only show the completed teams
        }));

    return {
        reviews,
        configuredReviews,
        active,
        deadlinePassed,
        past,
        panelAssignments: assignments.panel,
        guideAssignments: assignments.guide,
        loading,
        error,
        refreshReviews
    };
};
