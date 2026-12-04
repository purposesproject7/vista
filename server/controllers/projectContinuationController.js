import { continuationOptions, continueProject, importProjectContinuations, saveContinuationSetting } from "../services/projectContinuationService.js";

const context = (req, input) => {
  if (!req.coordinator) return input;
  const { school, program, academicYear } = req.coordinator;
  return { ...input, school, program, academicYear };
};

export async function getProjectContinuationOptions(req, res) {
  const data = await continuationOptions(context(req, req.query));
  res.json({ success: true, data });
}

export async function createProjectContinuation(req, res) {
  const data = await continueProject(context(req, req.body || {}), req.user._id);
  res.status(201).json({ success: true, data });
}

export async function importContinuationWorkbook(req, res) {
  const input = context(req, req.body || {});
  const data = await importProjectContinuations(input, req.user._id, input.preview !== false);
  res.json({ success: true, data });
}

export async function updateProjectContinuationSetting(req, res) {
  if (req.coordinator && !req.coordinator.isPrimary) {
    return res.status(403).json({ success: false, message: "Only the primary coordinator can enable or disable project continuation." });
  }
  const data = await saveContinuationSetting(context(req, req.body || {}));
  res.json({ success: true, data });
}
