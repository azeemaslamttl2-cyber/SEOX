import { validateProfileInput, isProfileComplete } from './profile.js';

function toProfile(row) {
  return {
    profileCompleted: isProfileComplete(row),
    companySize: row?.company_size ?? null,
    jobRole: row?.job_role ?? null,
    referralSource: row?.referral_source ?? null,
    newsletterOptIn: Boolean(row?.newsletter_opt_in),
  };
}

export async function loadProfile(pool, userId) {
  const [rows] = await pool.query(
    'SELECT company_size, job_role, referral_source, newsletter_opt_in, profile_completed_at FROM users WHERE id = ? LIMIT 1',
    [userId],
  );
  return toProfile(rows?.[0]);
}

export async function saveProfile(pool, userId, input, now) {
  const checked = validateProfileInput(input);
  if (!checked.ok) return { ok: false, error: checked.error };
  const v = checked.value;
  await pool.query(
    'UPDATE users SET company_size=?, job_role=?, referral_source=?, newsletter_opt_in=?, profile_completed_at = COALESCE(profile_completed_at, ?), updated_at=? WHERE id=?',
    [v.companySize, v.jobRole, v.referralSource, v.newsletterOptIn ? 1 : 0, now, now, userId],
  );
  return {
    ok: true,
    profile: {
      profileCompleted: true,
      companySize: v.companySize,
      jobRole: v.jobRole,
      referralSource: v.referralSource,
      newsletterOptIn: v.newsletterOptIn,
    },
  };
}
