import mongoose from "mongoose";
import { academicContextPlugin } from "../utils/academicContext.js";

const schema = new mongoose.Schema({
  school: { type: String, required: true },
  program: { type: String, required: true },
  academicYear: { type: String, required: true },
  rubric: { type: mongoose.Schema.Types.ObjectId, ref: "MarkingSchema", required: true },
  reviewType: { type: String, required: true },
  project: { type: mongoose.Schema.Types.ObjectId, ref: "Project", required: true },
  selectedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Faculty", required: true },
}, { timestamps: true });

schema.index({ rubric: 1, reviewType: 1 }, { unique: true });
schema.plugin(academicContextPlugin);

export default mongoose.model("ReviewBestProject", schema);
