import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as XLSX from 'xlsx';
import { buildReportWorkbook } from '../src/shared/utils/reportExport.js';

function exportedSheet(type, data, name = 'Report Data') {
    const workbook = buildReportWorkbook(type, data);
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' });
    return XLSX.read(bytes).Sheets[name];
}

test('student marks workbooks show one review column using the rubric display name', () => {
    const rows = [
        { regNo: 'TEST01', reviewType: 'review_2_8420', reviewName: 'Review 2 · Progress', guideMarks: 'Pending', panelMarks: 'Pending' },
        { regNo: 'TEST02', reviewType: 'Review I', reviewName: '', guideMarks: 0, panelMarks: 'N/A' },
    ];
    for (const type of ['comprehensive-marks', 'student-complete-details']) {
        const sheet = exportedSheet(type, rows);
        assert.deepEqual(XLSX.utils.sheet_to_json(sheet), [
            { regNo: 'TEST01', Review: 'Review 2 · Progress', 'Guide Marks': 'Pending', 'Panel Marks (average of submitted panel scores)': 'Pending' },
            { regNo: 'TEST02', Review: 'Review I', 'Guide Marks': 0, 'Panel Marks (average of submitted panel scores)': 'N/A' },
        ]);
    }
});

test('master student mark totals have explanatory headings and remain numeric', () => {
    const sheet = exportedSheet('master-report', {
        students: [
            { regNo: 'TEST01', guideMarks: 0, panelMarks: 24 },
            { regNo: 'TEST02', guideMarks: null, panelMarks: null },
        ],
    }, 'Students');
    assert.deepEqual(XLSX.utils.sheet_to_json(sheet), [
        { regNo: 'TEST01', 'Guide Marks (sum of review scores)': 0, 'Panel Marks (sum of per-review averages)': 24 },
        { regNo: 'TEST02' },
    ]);
});

test('panel workbook labels project workloads and student-level submissions with their formulas', () => {
    const sheet = exportedSheet('panel-marks-entry', [{
        panelName: 'Panel 2', panelMemberCount: 2, totalProjects: 7, totalStudents: 17,
        projectReviewAssignments: 7, studentReviewAssignments: 17, expectedProjectEvaluations: 14,
        expectedSubmissions: 34, marksSubmitted: 4, pending: 30, studentsWithPendingMarks: 16,
    }]);
    assert.deepEqual(XLSX.utils.sheet_to_json(sheet), [{
        Panel: 'Panel 2', 'Panel Member Count': 2, 'Projects (unique)': 7, 'Students (unique)': 17,
        'Project Assignments Across Reviews': 7, 'Student Assignments Across Reviews': 17,
        'Expected Project Evaluations (panel members × project assignments)': 14,
        'Expected Mark Submissions (panel members × student assignments)': 34,
        'Submitted Marks': 4, 'Pending Marks (expected − submitted)': 30, 'Students With Pending Marks (unique)': 16,
    }]);
});
