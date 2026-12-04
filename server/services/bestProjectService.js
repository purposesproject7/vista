import BestProject from "../models/bestProjectSchema.js";
import { contextValue, readMasterContext } from "../utils/academicContext.js";

export function findProjectDepartment(project, master) {
  const school = master.schools?.find(item =>
    [item.name, item.code].some(alias => contextValue(alias) === contextValue(project.school))
  );
  return school && master.programs?.find(program =>
    contextValue(program.school) === contextValue(school.code) &&
    [program.name, program.code].some(alias => contextValue(alias) === contextValue(project.program))
  );
}

export async function saveBestProjectSetting(filter, setting) {
  const update = { $set: setting };
  try {
    await BestProject.updateOne(filter, update, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
    await BestProject.updateOne(filter, update);
  }
}

export async function applyBestProjectSelections(projects) {
  if (!projects.length) return projects;
  const settings = await BestProject.find({
    academicYear: { $in: [...new Set(projects.map(project => project.academicYear))] },
  }).lean();
  if (!settings.length) return projects;

  const master = await readMasterContext();
  const byDepartmentYear = new Map(settings.map(setting => [
    `${setting.department}|${setting.academicYear}`, setting,
  ]));
  return projects.map(project => {
    const department = findProjectDepartment(project, master);
    const setting = byDepartmentYear.get(`${department?._id}|${project.academicYear}`);
    if (!setting) return project;
    return {
      ...project,
      bestProject: Boolean(setting.enabled && project.status === "active" && String(setting.project) === String(project._id)),
    };
  });
}
