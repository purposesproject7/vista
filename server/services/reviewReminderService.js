import { createHash } from "node:crypto";
import MarkingSchema from "../models/markingSchema.js";
import Panel from "../models/panelSchema.js";
import ReviewReminder from "../models/reviewReminderSchema.js";
import { readMasterContext } from "../utils/academicContext.js";
import { logger } from "../utils/logger.js";
import { EmailService } from "./emailService.js";
import { loadReviewAssignments } from "./reviewAssignmentsService.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const instituteTime = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata",
});

export async function sendDueReviewReminders(now = new Date(), leadMinutes = 24 * 60) {
  const cutoff = new Date(now.getTime() + leadMinutes * MINUTE);
  const inWindow = date => date > now && date <= cutoff;
  const [master, schemas, panels] = await Promise.all([
    readMasterContext(),
    MarkingSchema.find({ reviews: { $elemMatch: { isActive: { $ne: false } } } }).lean(),
    Panel.find({ dateTime: { $gt: now, $lte: cutoff }, isActive: { $ne: false } }).select("_id").lean(),
  ]);

  const activeSchemas = schemas.map(schema => ({
    ...schema,
    reviews: schema.reviews.filter(review => review.isActive !== false),
  }));
  const filters = activeSchemas
    .filter(schema => schema.reviews.some(review => inWindow(review.deadline?.from)))
    .map(({ school, program, academicYear }) => ({ school, program, academicYear }));
  if (panels.length) {
    const panelIds = panels.map(panel => panel._id);
    filters.push({ panel: { $in: panelIds } }, { "reviewPanels.panel": { $in: panelIds } });
  }
  if (!filters.length) return 0;

  const assignments = await loadReviewAssignments({ $or: filters }, activeSchemas, master);
  const reminders = new Map();
  for (const { faculty, project, review, role, panel, contextKey } of assignments) {
    if (project.reviewsLocked || !faculty.emailId) continue;
    const date = panel?.dateTime || review.deadline?.from;
    if (!inWindow(date)) continue;

    const key = createHash("sha256").update(JSON.stringify([
      faculty._id, contextKey, review.reviewName, role, date.toISOString(),
    ])).digest("hex");
    if (!reminders.has(key)) reminders.set(key, { faculty, review, role, date, program: project.program, projects: [] });
    reminders.get(key).projects.push({
      name: project.name, panelName: panel?.panelName, venue: panel?.dateTime ? panel.venue : null,
    });
  }

  let sent = 0;
  for (const [key, reminder] of reminders) {
    const { faculty, review, role, date, projects, program } = reminder;
    const time = new Date();
    const leaseUntil = new Date(time.getTime() + 2 * MINUTE);
    try {
      try {
        await ReviewReminder.updateOne(
          { _id: key, sentAt: { $exists: false }, leaseUntil: { $lte: time } },
          { $set: { leaseUntil, expiresAt: new Date(date.getTime() + 30 * DAY) } },
          { upsert: true },
        );
      } catch (error) {
        // An existing sent record or another worker's lease won the claim.
        if (error.code === 11000) continue;
        throw error;
      }

      const name = review.displayName || review.reviewName;
      const teams = projects.map(project =>
        `• ${[project.name, project.panelName, project.venue].filter(Boolean).join(" — ")}`
      );
      await EmailService.sendFacultyEmail(faculty.emailId, `Upcoming review: ${name}`, [
        `Hello ${faculty.name},`,
        `You are assigned as ${role === "guide" ? "a guide" : "a panel evaluator"} for ${name} in ${program}.`,
        `Scheduled start: ${instituteTime.format(date)} IST`,
        teams.join("\n"),
        `See the faculty portal for review details.${process.env.FRONTEND_URL ? `\n${process.env.FRONTEND_URL}` : ""}`,
      ].join("\n\n"));
      await ReviewReminder.updateOne({ _id: key, leaseUntil }, { $set: { sentAt: new Date() } });
      sent++;
    } catch (error) {
      // The lease expires so a later pass can retry a failed delivery.
      logger.error("review_reminder_failed", { facultyId: faculty._id, review: review.reviewName, error: error.message });
    }
  }
  return sent;
}

export function startReviewReminderScheduler() {
  const { REVIEW_REMINDERS_ENABLED, SMTP_HOST, EMAIL_USER, EMAIL_PASS } = process.env;
  const configured = EmailService.senderAddress() && (SMTP_HOST || (EMAIL_USER && EMAIL_PASS));
  if (REVIEW_REMINDERS_ENABLED === "false" || !configured) return () => {};
  const leadMinutes = Number(process.env.REVIEW_REMINDER_LEAD_MINUTES || 1440);
  if (!Number.isFinite(leadMinutes) || leadMinutes <= 0) {
    logger.error("review_reminders_invalid_lead_time");
    return () => {};
  }
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sent = await sendDueReviewReminders(new Date(), leadMinutes);
      if (sent) logger.info("review_reminders_sent", { sent });
    } catch (error) {
      logger.error("review_reminders_cycle_failed", { error: error.message });
    } finally {
      running = false;
    }
  };

  const interval = setInterval(tick, MINUTE);
  interval.unref();
  void tick();
  return () => clearInterval(interval);
}
