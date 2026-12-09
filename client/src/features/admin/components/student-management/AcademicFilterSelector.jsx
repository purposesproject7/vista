// src/features/admin/components/student-management/AcademicFilterSelector.jsx
import React, { useState, useEffect } from "react";
import Select from "../../../../shared/components/Select";
import Card from "../../../../shared/components/Card";
import { AcademicCapIcon, CheckCircleIcon } from "@heroicons/react/24/outline";
import { fetchMasterData } from "../../services/adminApi";
import { useToast } from "../../../../shared/hooks/useToast";
import { useAuth } from "../../../../shared/hooks/useAuth";

const normalize = value => String(value ?? "").trim().toLowerCase();

const AcademicFilterSelector = ({
  onFilterComplete,
  className = "",
  showYear = true,
  allowAllPrograms = false,
}) => {
  const [loading, setLoading] = useState(true);
  const [masterData, setMasterData] = useState(null);
  const [showAllPrograms, setShowAllPrograms] = useState(false);
  const { showToast } = useToast();
  const { user, isSudoAdmin } = useAuth();
  const sudo = isSudoAdmin();

  const [filters, setFilters] = useState({ school: "", program: "", year: "" });

  useEffect(() => {
    let cancelled = false;
    fetchMasterData()
      .then(response => {
        if (!cancelled && response.success) setMasterData(response.data);
      })
      .catch(() => {
        if (!cancelled) showToast("Failed to load master data", "error");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [showToast]);

  const schools = (masterData?.schools || []).filter(school => school.isActive !== false);
  const schoolValue = sudo ? filters.school : user?.school;
  const selectedSchool = schoolValue && schools.find(school =>
    [school.code, school.name].some(value => normalize(value) === normalize(schoolValue))
  );
  const schoolCode = selectedSchool?.code || "";
  const schoolAliases = selectedSchool ? [selectedSchool.code, selectedSchool.name].map(normalize) : [];
  const availablePrograms = [...(masterData?.departments || []), ...(masterData?.programs || [])].filter(program =>
    program.isActive !== false && schoolAliases.includes(normalize(program.school))
  );
  const programOptions = [...new Map(availablePrograms.map(program => [program.name, {
    value: program.name, label: program.name,
  }])).values()];
  const program = showAllPrograms ? "all" : programOptions.find(option => option.value === filters.program)?.value;
  const validYear = showYear ? filters.year : null;

  useEffect(() => {
    if (schoolCode && program && (!showYear || validYear)) {
      onFilterComplete({ school: schoolCode, program, department: program, academicYear: validYear, programme: program });
    }
  }, [schoolCode, program, validYear, onFilterComplete, showYear]);

  const handleChange = (key, value) => {
    setFilters(previous => ({ ...previous, ...(key === "school" && { program: "" }), [key]: value }));
  };

  const steps = [
    { key: "school", label: "School", options: schools.map(({ code, name }) => ({ value: code, label: name })), enabled: sudo, isLocked: !sudo },
    {
      key: "program",
      label: "Program",
      options: programOptions,
      enabled: Boolean(schoolCode) && programOptions.length > 0,
    },
  ];

  if (showYear) {
    steps.push({
      key: "year",
      label: "Academic Year",
      options: (masterData?.academicYears || []).filter(year => year.isActive !== false).map(({ year }) => ({ value: year, label: year })),
      enabled: Boolean(schoolCode),
    });
  }

  const selectedValues = { school: schoolCode, program, year: validYear };
  const schoolUnavailable = masterData && !sudo && !schoolCode;
  const programsUnavailable = schoolCode && programOptions.length === 0;
  const allSelected = steps.every((step) => selectedValues[step.key]);
  const totalSteps = steps.length;
  const completedSteps = steps.filter((step) => selectedValues[step.key]).length;

  return (
    <Card className={`sticky top-4 z-30 ${className}`}>
      <div className="flex items-center gap-3 mb-4">
        <div className="flex items-center gap-2 flex-1">
          <AcademicCapIcon className="w-5 h-5 text-blue-600" />
          <h2 className="text-base font-bold text-gray-900">
            Select Academic Context
          </h2>
          <div className="flex-1 mx-3">
            <div className="h-2 bg-gray-200 rounded-full overflow-hidden">
              <div
                className="h-full bg-blue-600 transition-all duration-500"
                style={{ width: `${(completedSteps / totalSteps) * 100}%` }}
              />
            </div>
          </div>
          <span className="text-xs font-semibold text-gray-600">
            {completedSteps}/{totalSteps}
          </span>
        </div>

        {allSelected && (
          <div className="flex items-center gap-1.5 bg-green-100 px-3 py-1.5 rounded-lg border border-green-300">
            <CheckCircleIcon className="w-4 h-4 text-green-700" />
            <span className="text-xs font-semibold text-green-700">
              Complete
            </span>
          </div>
        )}
      </div>

      <div className={`grid grid-cols-1 gap-3 ${showYear ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
        {steps.map((step) => (
          <div key={step.key} className="flex flex-col">
            <Select
              label={step.label}
              value={selectedValues[step.key]}
              onChange={(value) => handleChange(step.key, value)}
              options={step.options}
              placeholder={
                step.isLocked && user?.school ? `Locked to ${user.school}` : `Select ${step.label}`
              }
              className={(!step.enabled && !step.isLocked) || (step.key === 'program' && showAllPrograms) ? "opacity-50 pointer-events-none" : ""}
              disabled={(!step.enabled || step.isLocked) || (step.key === 'program' && showAllPrograms)}
            />

            {step.key === 'program' && allowAllPrograms && schoolCode && (
              <div className="flex items-center mt-2">
                <input
                  type="checkbox"
                  id="showAllProgramsSelector"
                  checked={showAllPrograms}
                  onChange={(e) => setShowAllPrograms(e.target.checked)}
                  className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                />
                <label htmlFor="showAllProgramsSelector" className="ml-2 block text-sm text-gray-900">
                  Show All Faculties
                </label>
              </div>
            )}
          </div>
        ))}
      </div>

      {(schoolUnavailable || programsUnavailable) && (
        <div className="mt-3 p-3 bg-yellow-50 border border-yellow-200 rounded-lg">
          <p className="text-sm text-yellow-800">
            {schoolUnavailable ? "Your assigned school is unavailable. Ask a system admin to check your school assignment." : "This school has no active programmes."}
          </p>
        </div>
      )}

      {loading && (
        <div className="mt-3 text-center">
          <span className="text-xs text-gray-500">Loading options...</span>
        </div>
      )}
    </Card>
  );
};

export default AcademicFilterSelector;
