import mongoose from "mongoose";

const bestProjectSchema = new mongoose.Schema({
  department: { type: mongoose.Schema.Types.ObjectId, required: true },
  academicYear: { type: String, required: true },
  enabled: { type: Boolean, required: true, default: false },
  project: { type: mongoose.Schema.Types.ObjectId, ref: "Project", default: null },
}, { timestamps: true });

bestProjectSchema.index({ department: 1, academicYear: 1 }, { unique: true });

export default mongoose.model("BestProject", bestProjectSchema);
