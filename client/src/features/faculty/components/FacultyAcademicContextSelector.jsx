import React, { useState, useEffect, useMemo } from "react";
import Card from "../../../shared/components/Card";
import { AcademicCapIcon, CheckCircleIcon, LockClosedIcon } from "@heroicons/react/24/outline";
import { getMasterData, getFacultyAssignments } from "../services/facultyApi";
import { facultyContextOptions } from "../../../shared/utils/academicContext";

// The evaluation context is the school · programme · year of the teams being
// evaluated, not the faculty's own department. Options come from the faculty's
// actual guide/panel assignments in the selected role, across every school.
const FacultyAcademicContextSelector = ({ currentFilters, onFilterChange, className = "" }) => {
    const [schools, setSchools] = useState([]);
    const [assignments, setAssignments] = useState(null);
    const [loadError, setLoadError] = useState(null);

    useEffect(() => {
        let cancelled = false;
        Promise.all([getMasterData(), getFacultyAssignments()])
            .then(([master, teams]) => {
                if (cancelled) return;
                setSchools(master.data?.schools || []);
                setAssignments(teams);
            })
            .catch(error => !cancelled && setLoadError(error.response?.data?.message || "Unable to load your teams."));
        return () => { cancelled = true; };
    }, []);

    const role = currentFilters.role === "panel" ? "panel" : "guide";
    const { school, program, year } = currentFilters;
    const options = useMemo(
        () => facultyContextOptions(assignments?.[role], schools, { school, program, year }),
        [assignments, role, schools, school, program, year]
    );

    // Keep the selection on a context where this faculty has teams in this role
    useEffect(() => {
        if (!assignments) return;
        const { resolved } = options;
        if (["school", "program", "year"].some(key => (currentFilters[key] || "") !== resolved[key])) {
            onFilterChange({ ...currentFilters, ...resolved });
        }
    }, [assignments, options]);

    const steps = [
        { key: "school", label: "School", options: options.schools },
        { key: "program", label: "Program", options: options.programs },
        { key: "year", label: "Academic Year", options: options.years },
    ];
    const contextCount = new Set((assignments?.[role] || []).map(p => `${p.school}|${p.program}|${p.academicYear}`)).size;
    const isComplete = steps.every(step => currentFilters[step.key]);

    // Changing a step clears the steps below it; the resolver refills them
    const handleChange = (key, value) => {
        if (key === "school") onFilterChange({ ...currentFilters, school: value, program: "" });
        else onFilterChange({ ...currentFilters, [key]: value });
    };

    return (
        <Card className={`bg-white border-slate-200 shadow-sm ${className}`}>
            <div className="flex items-center gap-3 mb-2">
                <div className="flex items-center gap-2 flex-1">
                    <div className="bg-indigo-50 p-1.5 rounded-lg">
                        <AcademicCapIcon className="w-5 h-5 text-indigo-600" />
                    </div>
                    <h2 className="text-sm font-bold text-gray-800">
                        Evaluation Context
                    </h2>
                </div>

                {isComplete && (
                    <div className="flex items-center gap-1.5 bg-emerald-50 px-3 py-1 rounded-full border border-emerald-100 animate-in fade-in zoom-in duration-300">
                        <CheckCircleIcon className="w-4 h-4 text-emerald-600" />
                        <span className="text-[10px] font-bold text-emerald-700 uppercase">
                            Ready
                        </span>
                    </div>
                )}
            </div>
            <p className="text-[11px] text-slate-500 mb-5">
                The school, programme and year of the teams you evaluate, not your own department.
                {assignments && contextCount > 1 && ` You have ${role === "panel" ? "panel" : "guided"} teams in ${contextCount} contexts; switch here to move between them.`}
            </p>

            {loadError && <p role="alert" className="mb-4 text-sm text-red-600">{loadError}</p>}
            {assignments && !contextCount && (
                <p className="mb-4 text-sm text-slate-500">
                    You have no active teams as {role === "panel" ? "a panel member" : "a guide"}.
                </p>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {steps.map((step) => {
                    // A single option is shown locked: there is nothing to choose
                    const locked = step.options.length === 1;
                    const enabled = step.options.length > 1;
                    return (
                        <div key={step.key} className={`space-y-1.5 ${!enabled && !locked ? "opacity-50" : ""}`}>
                            <div className="flex items-center justify-between">
                                <label className="text-[10px] font-black text-slate-400 uppercase tracking-wider ml-1">
                                    {step.label}
                                </label>
                                {locked && <LockClosedIcon className="w-3 h-3 text-slate-400" />}
                            </div>
                            <div className="relative">
                                <select
                                    value={currentFilters[step.key] || ""}
                                    onChange={(e) => handleChange(step.key, e.target.value)}
                                    disabled={!enabled}
                                    className={`
                                        w-full border rounded-xl py-2 px-3 text-sm font-bold outline-none transition-all appearance-none
                                        ${locked
                                            ? "bg-slate-100 border-slate-200 text-slate-500 cursor-not-allowed"
                                            : "bg-slate-50 border-slate-200 text-slate-700 focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 cursor-pointer"
                                        }
                                        ${(!enabled && !locked) ? "cursor-not-allowed" : ""}
                                    `}
                                >
                                    {!step.options.length && <option value="">Select {step.label}</option>}
                                    {step.options.map((opt) => (
                                        <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </option>
                                    ))}
                                </select>
                                <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400">
                                    {locked ? (
                                        <LockClosedIcon className="w-4 h-4" />
                                    ) : (
                                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 9l-7 7-7-7" />
                                        </svg>
                                    )}
                                </div>
                            </div>
                        </div>
                    );
                })}
            </div>
        </Card>
    );
};

export default FacultyAcademicContextSelector;
