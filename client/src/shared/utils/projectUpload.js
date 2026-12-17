const cellText = value => String(value ?? "").trim();

export function projectUploadFields(row) {
  const students = Array.isArray(row.teamMembers)
    ? row.teamMembers
    : cellText(row.teamMembers).split(",").map(cellText).filter(Boolean);

  return {
    name: cellText(row.name),
    guideFacultyEmpId: cellText(row.guideFacultyEmpId),
    students,
    specialization: cellText(row.specialization),
    type: cellText(row.type) || "software",
    description: cellText(row.description),
  };
}
