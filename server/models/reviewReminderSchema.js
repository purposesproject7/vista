import mongoose from "mongoose";

const reviewReminderSchema = new mongoose.Schema({
  _id: String,
  leaseUntil: { type: Date, required: true },
  sentAt: Date,
  expiresAt: { type: Date, required: true },
});

reviewReminderSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model("ReviewReminder", reviewReminderSchema);
