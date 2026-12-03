import * as XLSX from 'xlsx';

const processTimeSheetData = (data, workbook, utils) => {
    if (!data || !data.logs) return;

    const { summary, logs } = data;

    // 1. Summary Sheet
    if (summary && summary.length > 0) {
        const summarySheet = utils.json_to_sheet(summary);
        utils.book_append_sheet(workbook, summarySheet, "Summary");
    }

    // 2. Group by School
    const schools = new Map();
    logs.forEach(log => {
        const schoolName = log.school || "Unknown";
        if (!schools.has(schoolName)) schools.set(schoolName, []);

        // Clean up log object for display
        const { school: _school, program, ...displayLog } = log;
        schools.get(schoolName).push({
            ...displayLog,
            Program: program // Add program back as column
        });
    });

    // 3. Create Sheet per School
    schools.forEach((schoolLogs, schoolName) => {
        // Sanitize sheet name (max 31 chars)
        const baseName = schoolName.replace(/[:/\\?*[\]]/g, "").substring(0, 31) || "School";
        let sheetName = baseName;
        for (let index = 2; workbook.SheetNames.some(name => name.toLowerCase() === sheetName.toLowerCase()); index++) {
            const suffix = ` (${index})`;
            sheetName = baseName.slice(0, 31 - suffix.length) + suffix;
        }
        const sheet = utils.json_to_sheet(schoolLogs);
        utils.book_append_sheet(workbook, sheet, sheetName);
    });
};

// Excel cells are scalar. SheetJS treats object values as cell descriptors,
// so raw MongoDB arrays and populated objects would disappear on export.
function serializableReportRow(row, headings) {
    return Object.fromEntries(Object.entries(row).map(([key, value]) => [
        headings[key] || key,
        Array.isArray(value)
            ? value.map(item => item !== null && typeof item === 'object' ? JSON.stringify(item) : item).join(', ')
            : value !== null && typeof value === 'object' ? JSON.stringify(value) : value,
    ]));
}

export function buildReportWorkbook(type, data) {
    const workbook = XLSX.utils.book_new();
    const appendSheet = (name, rows, headings = {}) => {
        const sheet = rows.length
            ? XLSX.utils.json_to_sheet(rows.map(row => serializableReportRow(row, headings)))
            : XLSX.utils.aoa_to_sheet([['No records found']]);
        if (rows.length && Object.keys(headings).length) {
            const lastColumn = XLSX.utils.decode_range(sheet['!ref']).e.c;
            sheet['!cols'] = Array.from({ length: lastColumn + 1 }, (_, column) => {
                const address = XLSX.utils.encode_cell({ r: 0, c: column });
                return { wch: Math.max(14, String(sheet[address]?.v || '').length + 2) };
            });
        }
        XLSX.utils.book_append_sheet(workbook, sheet, name);
    };

    if (type === 'master-report') {
        appendSheet('Students', data.students || [], {
            guideMarks: 'Guide Marks (sum of review scores)',
            panelMarks: 'Panel Marks (sum of per-review averages)',
        });
        for (const name of ['Faculty', 'Projects', 'Marks', 'Panels']) {
            appendSheet(name, data[name.toLowerCase()] || []);
        }
    } else if (type === 'faculty-time-sheet') {
        processTimeSheetData(data, workbook, XLSX.utils);
    } else if (type === 'comprehensive-marks' || type === 'student-complete-details') {
        const rows = data.map(({ reviewType, ...row }) => ({
            ...row,
            reviewName: row.reviewName || reviewType || 'N/A',
        }));
        appendSheet('Report Data', rows, { reviewName: 'Review' });
    } else if (type === 'panel-marks-entry') {
        appendSheet('Report Data', data.map(({ pending, ...row }) => ({ ...row, pendingSubmissions: pending })));
    } else if (Array.isArray(data)) {
        appendSheet('Report Data', data);
    } else {
        appendSheet('Data', Object.keys(data).length ? [data] : []);
    }
    return workbook;
}

export async function downloadReportArchive(reports, fetchReport, filters, onProgress) {
    const { zip } = await import('fflate');
    const files = {};
    // Fetch sequentially so one click does not run every report query at once.
    for (const [index, report] of reports.entries()) {
        onProgress(index + 1, reports.length);
        try {
            const response = await fetchReport(report.id, filters);
            if (!response.success || !response.data) {
                throw new Error(response.message || 'No data received');
            }
            const workbook = buildReportWorkbook(report.id, response.data);
            // XLSX files are already compressed.
            files[`${report.id}.xlsx`] = new Uint8Array(
                XLSX.write(workbook, { bookType: 'xlsx', type: 'array', compression: true })
            );
        } catch (error) {
            throw new Error(`Could not export ${report.name}: ${error.response?.data?.message || error.message}`);
        }
    }

    const archive = await new Promise((resolve, reject) => {
        zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data));
    });
    const url = URL.createObjectURL(new Blob([archive], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `vista-reports_${new Date().toISOString().slice(0, 10)}.zip`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
