import { logger } from "../utils/logger.js";
import Faculty from "../models/facultySchema.js";
import Project from "../models/projectSchema.js";
import { isAllContext } from "../utils/academicContext.js";

// Older upload clients put the selected context on each row. Lift it before
// coordinator permissions are resolved so that the primary term isn't used.
export const requireCoordinatorWriteContext = (rowsKey) => (req, res, next) => {
  const body = req.body || {};
  const firstRow = rowsKey && Array.isArray(body[rowsKey]) ? body[rowsKey][0] : undefined;
  const school = body.school ?? req.query.school ?? firstRow?.school;
  const program = body.program ?? req.query.program ?? firstRow?.program ?? body.department ?? firstRow?.department;
  const academicYear = body.academicYear ?? req.query.academicYear ?? firstRow?.academicYear;
  if (![program, academicYear, ...(school === undefined ? [] : [school])].every(
    value => typeof value === "string" && value.trim() && !isAllContext(value),
  )) {
    return res.status(400).json({
      success: false,
      message: "Select a programme and academic term before submitting.",
    });
  }
  req.body = { ...body, ...(school !== undefined && { school }), program, academicYear };
  next();
};

/**
 * Validate required fields in request body
 * @param {string[]} requiredFields - Array of required field names
 */
export const validateRequired = (requiredFields, source = "body") => {
  return (req, res, next) => {
    const data = source === "query" ? req.query : req.body;

    const missingFields = requiredFields.filter((field) => {
      const value = data[field];
      if (value === undefined || value === null || value === "") return true;
      if (Array.isArray(value) && value.length === 0) return true;
      return false;
    });

    if (missingFields.length > 0) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields.",
        missingFields,
      });
    }

    next();
  };
};

/**
 * Validate specialization match between faculty and project
 */
export const validateSpecialization = async (req, res, next) => {
  try {
    const { facultyId, projectId } = req.body || req.params;

    if (!facultyId || !projectId) {
      return next();
    }

    const [faculty, project] = await Promise.all([
      Faculty.findById(facultyId).select("specialization").lean(),
      Project.findById(projectId).select("specialization").lean(),
    ]);

    if (!faculty || !project) {
      return res.status(404).json({
        success: false,
        message: "Faculty or project not found.",
      });
    }

    const hasMatchingSpecialization = faculty.specialization?.some(
      (spec) => spec === project.specialization
    );

    if (!hasMatchingSpecialization) {
      return res.status(400).json({
        success: false,
        message: "Faculty specialization does not match project requirements.",
        facultySpecializations: faculty.specialization,
        projectSpecialization: project.specialization,
      });
    }

    next();
  } catch (error) {
    logger.error("specialization_validation_error", { error: error.message });
    return res.status(500).json({
      success: false,
      message: "Error validating specialization.",
    });
  }
};

/**
 * Validate academic context consistency
 */
export const validateAcademicContext = (req, res, next) => {
  const { academicYear, school, program } = req.body || req.query;

  if (!academicYear || !school || !program) {
    return res.status(400).json({
      success: false,
      message: "Academic context required: academicYear, school, program.",
    });
  }

  // Validate format
  const yearPattern = /^\d{4}-\d{4}$/;
  if (!yearPattern.test(academicYear)) {
    return res.status(400).json({
      success: false,
      message:
        "Invalid academic year format. Expected: YYYY-YYYY (e.g., 2024-2025).",
    });
  }

  next();
};

/**
 * Sanitize input to prevent injection attacks
 */
export const sanitizeInput = (req, res, next) => {
  const sanitize = (obj) => {
    if (Array.isArray(obj)) {
      // Handle array bodies (bulk upload endpoints)
      return obj.map(sanitize);
    }
    if (typeof obj !== "object" || obj === null) return obj;

    Object.keys(obj).forEach((key) => {
      if (typeof obj[key] === "string") {
        // Remove potential MongoDB operators
        if (key.startsWith("$")) {
          delete obj[key];
          return;
        }
        // Basic XSS prevention
        obj[key] = obj[key].replace(
          /<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi,
          ""
        );
      } else if (typeof obj[key] === "object") {
        sanitize(obj[key]);
      }
    });

    return obj;
  };

  req.body = sanitize(req.body);
  req.query = sanitize(req.query);

  next();
};
