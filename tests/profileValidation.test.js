import test from "node:test";
import assert from "node:assert/strict";

import {
  COMPANY_SIZES,
  ROLES,
  validateProfileInput,
  isProfileComplete,
} from "../functions/_lib/profile.js";

const valid = {
  companySize: "11-50",
  jobRole: "Developer",
  referralSource: "  A friend  ",
};

test("valid input returns trimmed value and newsletterOptIn false by default", () => {
  const r = validateProfileInput(valid);
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, {
    companySize: "11-50",
    jobRole: "Developer",
    referralSource: "A friend",
    newsletterOptIn: false,
  });
});

test("newsletterOptIn only true for boolean true", () => {
  assert.equal(validateProfileInput({ ...valid, newsletterOptIn: true }).value.newsletterOptIn, true);
  assert.equal(validateProfileInput({ ...valid, newsletterOptIn: "true" }).value.newsletterOptIn, false);
});

test("invalid inputs are rejected with an error", () => {
  const bad = [
    { ...valid, companySize: "5" },
    { ...valid, jobRole: "Wizard" },
    { ...valid, referralSource: "   " },
    { ...valid, referralSource: "x".repeat(501) },
    null,
  ];
  for (const input of bad) {
    const r = validateProfileInput(input);
    assert.equal(r.ok, false);
    assert.ok(typeof r.error === "string" && r.error.length > 0);
  }
});

test("500 char referralSource is accepted", () => {
  assert.equal(validateProfileInput({ ...valid, referralSource: "x".repeat(500) }).ok, true);
});

test("option lists are exact", () => {
  assert.deepEqual(COMPANY_SIZES, ["1", "2-10", "11-50", "51-200", "201-500", "501-1000", "1000+"]);
  assert.equal(ROLES.length, 7);
});

test("isProfileComplete", () => {
  assert.equal(isProfileComplete({ profile_completed_at: null }), false);
  assert.equal(isProfileComplete({}), false);
  assert.equal(isProfileComplete({ profile_completed_at: "2026-11-10 10:00:00" }), true);
});
