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
            { regNo: 'TEST01', Review: 'Review 2 · Progress', guideMarks: 'Pending', panelMarks: 'Pending' },
            { regNo: 'TEST02', Review: 'Review I', guideMarks: 0, panelMarks: 'N/A' },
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
