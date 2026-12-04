// Shared donation choices and input normalization for the public form and admin tools.
// Keeping these values in one module prevents labels, valid designations, and defaults
// from drifting between screens; selection() also rejects non-string request values early.
const presets = ["25", "75", "150", "300"];
const designations = {
  "where-needed-most": { label: "Where needed most", icon: "heart", description: "Give our local team flexibility to meet urgent needs." },
  education: { label: "Education", icon: "book", description: "Help students access learning materials and classrooms." },
  "basic-needs": { label: "Basic Needs", icon: "home", description: "Support clean water, safe homes, and essential services." },
  "job-creation": { label: "Job Creation", icon: "users", description: "Support local jobs and opportunities to build skills." },
};
const defaultDesignation = "where-needed-most";

function selection(input) {
  return {
    amount: typeof input.amount === "string" ? input.amount : "",
    custom: typeof input.custom === "string" ? input.custom.trim() : "",
    frequency: typeof input.frequency === "string" ? input.frequency : "",
    designation: typeof input.designation === "string" ? input.designation : "",
  };
}

module.exports = { presets, designations, defaultDesignation, selection };
