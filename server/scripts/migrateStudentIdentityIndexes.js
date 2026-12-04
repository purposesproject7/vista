// One-off: let a registration number hold records in several academic contexts.
// Replaces the unique (regNo, academicYear) and unique emailId indexes with
// unique (regNo|emailId, school, program, academicYear). Records are not changed.
//
//   node scripts/migrateStudentIdentityIndexes.js           # dry run
//   node scripts/migrateStudentIdentityIndexes.js --apply   # drop old, build new
import mongoose from "mongoose";
import dotenv from "dotenv";
import Student from "../models/studentSchema.js";

dotenv.config();

const OLD_INDEXES = ["regNo_1_academicYear_1", "emailId_1"];
const apply = process.argv.includes("--apply");

try {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false });
  const collection = Student.collection;
  const existing = await collection.indexes();
  const stale = existing.filter(index => OLD_INDEXES.includes(index.name) && index.unique);
  console.log(`Old unique indexes present: ${stale.map(index => index.name).join(", ") || "none"}`);

  if (!apply) {
    console.log("Dry run. Re-run with --apply to drop them and build the new indexes.");
  } else {
    for (const index of stale) {
      await collection.dropIndex(index.name);
      console.log(`Dropped ${index.name}`);
    }
    await Student.createIndexes();
    console.log("Built:", (await collection.indexes()).map(index => index.name).join(", "));
  }
  await mongoose.disconnect();
} catch (error) {
  console.error("Index migration failed:", error.message);
  process.exit(1);
}
