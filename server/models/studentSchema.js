import { validateStudentAssignment } from "../utils/assignmentContext.js";
import { academicContextPlugin, contextError, contextFields, contextValue, escapeRegex, readMasterContext } from "../utils/academicContext.js";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

const studentSchema = new mongoose.Schema(
  {
    regNo: { type: String, required: true },
    name: { type: String, required: true },
    emailId: { type: String, required: true },
    phoneNumber: { type: String },

    PAT: { type: Boolean, default: false },

    school: { type: String, required: true },
    program: { type: String, required: true },
    academicYear: { type: String, required: true },

    isActive: { type: Boolean, default: true },

    // Auth fields (mirrors facultySchema.js)
    password: { type: String, required: true }, // defaults to Vit<regNo>@123 on create
    role: {
      type: String,
      enum: ["student"],
      default: "student",
      lowercase: true,
      trim: true,
    },
    isDefaultPassword: { type: Boolean, default: true },
    passwordResetToken: { type: String },
    passwordResetExpires: { type: Date },

    // In-flight title/abstract submission, pending team consensus
    titleAbstractSubmission: {
      title: { type: String, trim: true },
      abstract: { type: String },
      submittedAt: { type: Date },
    },

    // References to Marks documents (JIT created)
    guideMarks: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Marks",
      },
    ],

    panelMarks: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Marks",
      },
    ],

    // Approval tracking per review
    approvals: {
      type: Map,
      of: {
        ppt: {
          approved: { type: Boolean, default: false },
          locked: { type: Boolean, default: false },
          approvedAt: Date,
        },
        draft: {
          approved: { type: Boolean, default: false },
          locked: { type: Boolean, default: false },
          approvedAt: Date,
        },
      },
    },
  },
  { timestamps: true }
);

// One record per registration number and academic context. A student may hold
// several (e.g. CSE in one year, Mechanical the next, or two programmes in one
// year); together they are one person sharing a regNo, email and password.
studentSchema.index({ regNo: 1, school: 1, program: 1, academicYear: 1 }, { unique: true });
studentSchema.index({ emailId: 1, school: 1, program: 1, academicYear: 1 }, { unique: true });
studentSchema.index({ regNo: 1 });
studentSchema.index({ emailId: 1 });

// Never select an arbitrary record when a regNo or email spans several
// contexts: callers must give the full context or the student ID.
studentSchema.pre(['findOne', 'findOneAndUpdate', 'updateOne', 'deleteOne', 'findOneAndDelete'], async function() {
  const query = this.getFilter();
  if (query._id || contextFields.every(field => query[field]) || (!query.regNo && !query.emailId)) return;
  const matches = await this.model.collection.find(query).project({ _id: 1 }).limit(2).toArray();
  if (matches.length > 1) throw contextError('Student identity spans multiple academic contexts. Select the school, programme and academic year or use the student ID.');
});

// A new student created without a password gets the default Vit<regNo>@123
// (bcrypt-hashed). A sibling record of the same regNo overrides it below.
studentSchema.statics.defaultPassword = (regNo) => `Vit${regNo}@123`;
studentSchema.pre('validate', async function() {
  if (!this.isNew || this.password || !this.regNo) return;
  this.password = await bcrypt.hash(this.constructor.defaultPassword(this.regNo), 10);
  this.isDefaultPassword = true;
});

// Records of one person stay consistent: an email belongs to one regNo, a new
// record inherits the existing password, and password changes reach every record.
studentSchema.pre('validate', async function() {
  if (!this.isNew && !this.isModified('emailId') && !this.isModified('regNo')) return;
  const email = new RegExp(`^${escapeRegex(this.emailId)}$`, 'i');
  const clash = await this.constructor.collection.findOne({ emailId: email, regNo: { $ne: this.regNo }, _id: { $ne: this._id } }, { projection: { regNo: 1 } });
  if (clash) throw contextError(`Email ${this.emailId} already belongs to registration number ${clash.regNo}.`);
  if (!this.isNew) return;
  const sibling = await this.constructor.collection.findOne({ regNo: this.regNo, _id: { $ne: this._id } }, { projection: { password: 1, isDefaultPassword: 1 } });
  if (sibling) {
    this.password = sibling.password;
    this.isDefaultPassword = sibling.isDefaultPassword;
    this.$locals.linkedRecord = true; // credentials already issued
  }
});
studentSchema.pre('save', function() {
  this.$locals.syncPassword = !this.isNew && this.isModified('password');
});
studentSchema.post('save', async function() {
  if (!this.$locals.syncPassword) return;
  await this.constructor.collection.updateMany({ regNo: this.regNo, _id: { $ne: this._id } }, { $set: { password: this.password, isDefaultPassword: this.isDefaultPassword } });
});

/**
 * The record a student signs in to when their email spans several contexts:
 * the current academic year first, then one in an active team, then the newest.
 */
studentSchema.statics.findAccount = async function(emailId, { withPassword = false } = {}) {
  const records = await this.find({ emailId: new RegExp(`^${escapeRegex(String(emailId).trim())}$`, 'i') }).select(withPassword ? '+password' : '');
  if (records.length < 2) return records[0] || null;
  const master = await readMasterContext();
  const currentYear = (master.academicYears || []).find(year => year.isCurrent)?.year;
  const inTeam = new Set((await (this.db.models.Project?.collection.find({ students: { $in: records.map(r => r._id) }, status: 'active' }).project({ students: 1 }).toArray() || []))
    .flatMap(project => project.students.map(String)));
  const rank = record => [record.isActive ? 1 : 0, contextValue(record.academicYear) === contextValue(currentYear) ? 1 : 0, inTeam.has(String(record._id)) ? 1 : 0, record.createdAt?.getTime() || 0];
  const byRank = (a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const i = x.findIndex((value, k) => value !== y[k]);
    return i < 0 ? 0 : y[i] - x[i];
  };
  return records.sort(byRank)[0];
};

studentSchema.plugin(academicContextPlugin);
studentSchema.pre("validate", validateStudentAssignment);
studentSchema.pre("save", validateStudentAssignment);

const Student = mongoose.model("Student", studentSchema);
export default Student;
