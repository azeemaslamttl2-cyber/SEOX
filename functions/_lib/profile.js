export const COMPANY_SIZES = ["1", "2-10", "11-50", "51-200", "201-500", "501-1000", "1000+"];

export const ROLES = [
  "SEO specialist",
  "Marketing manager",
  "Agency owner",
  "Freelancer",
  "Developer",
  "Business owner",
  "Other",
];

const REFERRAL_MAX = 500;

export function validateProfileInput(input) {
  if (!input || typeof input !== "object") return { ok: false, error: "Invalid profile data" };
  if (!COMPANY_SIZES.includes(input.companySize)) return { ok: false, error: "Please choose a valid company size" };
  if (!ROLES.includes(input.jobRole)) return { ok: false, error: "Please choose a valid role" };
  const referralSource = typeof input.referralSource === "string" ? input.referralSource.trim() : "";
  if (!referralSource) return { ok: false, error: "Please tell us how you heard about us" };
  if (referralSource.length > REFERRAL_MAX) {
    return { ok: false, error: `Referral source must be at most ${REFERRAL_MAX} characters` };
  }
  return {
    ok: true,
    value: {
      companySize: input.companySize,
      jobRole: input.jobRole,
      referralSource,
      newsletterOptIn: input.newsletterOptIn === true,
    },
  };
}

export function isProfileComplete(row) {
  return Boolean(row && row.profile_completed_at);
}
