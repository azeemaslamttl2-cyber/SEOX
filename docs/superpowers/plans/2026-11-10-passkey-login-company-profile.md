# Passkey Login + Company Profile Popup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add real WebAuthn "Sign in with passkey" to `/login` (layout unchanged) and a mandatory "Complete your account" popup that stores company info in MySQL.

**Architecture:** Pure, injectable server helpers in `functions/_lib/` (validation, schema, passkey logic) are wired into the existing `functions/api/auth.js` route switch. Challenges are short-lived signed JWTs (same pattern as the Google OAuth state). The frontend gets thin API wrappers in `src/lib/`, a login button, a `CompleteProfileModal` mounted in `ProtectedRoute`, and a Security tab in Settings.

**Tech Stack:** Node `node --test`, `mysql2`, `jose`, `@simplewebauthn/server` + `@simplewebauthn/browser` (^13), React 18 + react-router, Vite.

**Spec:** `docs/superpowers/specs/2026-11-10-passkey-login-company-profile-design.md`

## Global Constraints

- Database changes are additive only (`CREATE TABLE IF NOT EXISTS`, guarded `ADD COLUMN`); never drop or alter existing columns.
- MySQL (not MariaDB): `ADD COLUMN IF NOT EXISTS` is unavailable; check `information_schema.COLUMNS` first.
- Challenge JWT lifetime is 5 minutes; challenge type is embedded so a registration challenge cannot be used for login and vice versa.
- Company size options: `1`, `2-10`, `11-50`, `51-200`, `201-500`, `501-1000`, `1000+`.
- Role options: `SEO specialist`, `Marketing manager`, `Agency owner`, `Freelancer`, `Developer`, `Business owner`, `Other`.
- `referral_source`: required, trimmed, max 500 chars. `newsletter_opt_in` optional, default false.
- Popup is mandatory (not dismissable) until saved. The "Add a passkey" step after it is skippable.
- Passkey button is hidden when `window.PublicKeyCredential` is unavailable.
- Login responses (password, Google, passkey) all carry `profileCompleted: boolean`.
- Test runner: `node --test <file>`; tests live in `tests/` and import from `../functions/_lib/...` or `../src/lib/...`.
- Server files in prod are CRLF and not a git checkout; deployment follows the backup + dry-run procedure (see Task 8).

## Review Focus

- Existing users (and Google users) have `profile_completed_at` NULL: they must see the popup once, then never again after saving.
- `appOrigin()` returns the prod origin for loopback requests; the passkey RP ID/origin must instead follow the request on localhost or local testing fails.
- A deactivated (`is_active = 0`) or soft-deleted user with a valid passkey must be rejected at passkey login.
- A challenge token that is expired, tampered with, or of the wrong type (register vs login) must be rejected.
- Profile POST edge cases: whitespace-only `referral_source`, 501+ chars, size/role not in the option lists, and re-saving must not reset the original `profile_completed_at`.
- User cancelling the browser passkey prompt (`NotAllowedError`) shows a friendly message, not a raw error.

---

### Task 1: Profile validation module

**Files:**
- Create: `functions/_lib/profile.js`
- Test: `tests/profileValidation.test.js`

**Interfaces:**
- Produces:
  - `COMPANY_SIZES: string[]`, `ROLES: string[]` (exact lists from Global Constraints)
  - `validateProfileInput(input: object) -> { ok: true, value: { companySize, jobRole, referralSource, newsletterOptIn } } | { ok: false, error: string }`
  - `isProfileComplete(row: { profile_completed_at?: any }) -> boolean`

- [ ] **Step 1: Write failing tests** in `tests/profileValidation.test.js`: valid input returns `ok: true` with trimmed `referralSource` and `newsletterOptIn` false by default; each of these returns `ok: false` with a non-empty `error`: size `"5"`, role `"Wizard"`, `referralSource` `"   "`, `referralSource` of 501 chars; 500 chars is accepted; `isProfileComplete({profile_completed_at: null})` is false, with a date string true.
- [ ] **Step 2: Run** `node --test tests/profileValidation.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement** `functions/_lib/profile.js` with the signatures above. `newsletterOptIn` coerces with `=== true`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `git add functions/_lib/profile.js tests/profileValidation.test.js && git commit -m "feat: profile validation helpers"`

### Task 2: Schema + serializer (profile columns, passkeys table)

**Files:**
- Create: `functions/_lib/auth-schema.js`
- Modify: `functions/api/auth.js` (`ensureUsersTable`, `serializeUser`, the SELECT column lists in register, login, `findOrCreateGoogleUser`), `mysql_tables.sql`
- Test: `tests/authSchema.test.js`

**Interfaces:**
- Produces:
  - `ensureProfileColumns(pool) -> Promise<void>`: for each of `company_size VARCHAR(30) NULL`, `job_role VARCHAR(60) NULL`, `referral_source VARCHAR(500) NULL`, `newsletter_opt_in TINYINT(1) NOT NULL DEFAULT 0`, `profile_completed_at DATETIME NULL`, runs `ALTER TABLE users ADD COLUMN ...` only if absent in `information_schema.COLUMNS` for the current database.
  - `ensurePasskeysTable(pool) -> Promise<void>`: `CREATE TABLE IF NOT EXISTS user_passkeys` with columns from the spec; `user_id BIGINT UNSIGNED` with FK to `users(id)` `ON DELETE CASCADE`; `credential_id VARCHAR(512)` with a unique key (use a prefix index of 255 if needed for utf8mb4 key length); `public_key BLOB`.
  - `serializeUser` output gains `profileCompleted: Boolean(row.profile_completed_at)`.

- [ ] **Step 1: Write failing tests** with a fake pool recording `query(sql, params)` calls. Test A: when the fake `information_schema` result reports all five columns missing, `ensureProfileColumns` issues five `ALTER TABLE` statements; when all present, issues none. Test B: `ensurePasskeysTable` issues one statement containing `CREATE TABLE IF NOT EXISTS user_passkeys`, `ON DELETE CASCADE` and `credential_id`.
- [ ] **Step 2: Run** `node --test tests/authSchema.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** both functions. Call them at the end of `ensureUsersTable` in `auth.js`. Add `profile_completed_at` to the SELECT lists in register, login and `findOrCreateGoogleUser`, and set `profileCompleted` in `serializeUser`. The no-pool fallback user in register gets `profileCompleted: false`. Mirror the new table and columns in `mysql_tables.sql`.
- [ ] **Step 4: Run** `node --test tests/authSchema.test.js` and `node --test tests/` (no regressions). Expected: PASS.
- [ ] **Step 5: Commit** `git add functions tests mysql_tables.sql && git commit -m "feat: profile columns and passkeys table"`

### Task 3: Profile endpoints

**Files:**
- Create: `functions/_lib/profile-store.js`
- Modify: `functions/api/auth.js` (add `GET /profile` in `onRequestGet`, `POST /profile` in `onRequestPost`; both authenticate with `requireUser(request, env)` from `../_lib/auth-token.js` and map `error.status` to the JSON response status)
- Test: `tests/profileStore.test.js`

**Interfaces:**
- Consumes: `validateProfileInput`, `isProfileComplete` (Task 1); `ensureProfileColumns` (Task 2).
- Produces:
  - `loadProfile(pool, userId) -> Promise<{ profileCompleted: boolean, companySize: string|null, jobRole: string|null, referralSource: string|null, newsletterOptIn: boolean }>`
  - `saveProfile(pool, userId, input, now: string) -> Promise<{ ok: true, profile } | { ok: false, error: string }>`. Validates; on success runs `UPDATE users SET company_size=?, job_role=?, referral_source=?, newsletter_opt_in=?, profile_completed_at = COALESCE(profile_completed_at, ?), updated_at=? WHERE id=?`.

- [ ] **Step 1: Write failing tests** with a fake pool: `saveProfile` with valid input issues one UPDATE whose SQL contains `COALESCE(profile_completed_at` (re-save keeps the original completion time); invalid input returns `ok: false` and issues no query; `loadProfile` on a row with null `profile_completed_at` returns `profileCompleted: false`.
- [ ] **Step 2: Run** `node --test tests/profileStore.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** both functions. In `auth.js`, handler bodies call `withPool`, `ensureUsersTable`, then these functions; invalid input responds 400 `{ok:false,error}`.
- [ ] **Step 4: Run** the test, then `node --test tests/`. Expected: PASS.
- [ ] **Step 5: Commit** `git add functions tests && git commit -m "feat: profile load/save endpoints"`

### Task 4: Passkey server helpers (RP, challenge tokens)

**Files:**
- Modify: `package.json` / `package-lock.json` (`npm install @simplewebauthn/server@^13 @simplewebauthn/browser@^13`)
- Create: `functions/_lib/passkeys.js`
- Test: `tests/passkeys.test.js`

**Interfaces:**
- Produces:
  - `passkeyRp(request: Request, env) -> { rpID: string, rpName: string, origin: string }`: for a loopback request hostname returns the request's own `hostname`/`origin`; otherwise returns `new URL(appOrigin(request, env))` hostname/origin. `rpName` is `"PGC"`.
  - `createChallengeToken({ challenge: string, type: 'register'|'login', userId?: string }, env) -> Promise<string>`: HS256 JWT, 5 min expiry, signed with `AUTH_JWT_SECRET`.
  - `readChallengeToken(token: string, expectedType: 'register'|'login', env) -> Promise<{ challenge: string, userId?: string }>`: throws an `Error` with `status = 400` on expiry, tamper, or type mismatch.

- [ ] **Step 1: Write failing tests**: `passkeyRp` for `http://localhost:3000/x` returns `rpID: "localhost"` and `origin: "http://localhost:3000"`; for `https://aismart.thetowertech.com/x` returns that host as `rpID`. A token created with type `login` reads back with `expectedType 'login'`; reading it as `'register'` throws; a token altered in its last character throws; a token minted with expiry in the past throws (build it via `jose` `SignJWT` in the test with `setExpirationTime` of one second ago).
- [ ] **Step 2: Run** `node --test tests/passkeys.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `functions/_lib/passkeys.js`. Use `isLoopbackHostname` from `google-redirects.js`.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit** `git add package.json package-lock.json functions tests && git commit -m "feat: passkey RP and challenge-token helpers"`

### Task 5: Passkey endpoints

**Files:**
- Create: `functions/_lib/passkey-store.js`
- Modify: `functions/api/auth.js` (four POST routes)
- Test: `tests/passkeyStore.test.js`

**Interfaces:**
- Consumes: `passkeyRp`, `createChallengeToken`, `readChallengeToken` (Task 4); `ensurePasskeysTable` (Task 2); `serializeUser` (Task 2); `requireUser`.
- Produces in `passkey-store.js`:
  - `listCredentials(pool, userId) -> Promise<Array<{ credentialId: string, transports: string[] }>>`
  - `saveCredential(pool, userId, { id, publicKey: Uint8Array, counter, transports, label }, now) -> Promise<void>`
  - `findCredential(pool, credentialId) -> Promise<{ userId, credentialId, publicKey: Uint8Array, counter, transports } | null>`
  - `findActiveUserById(pool, userId) -> Promise<row | null>`: `WHERE id = ? AND is_active = 1 AND deleted_at IS NULL`
  - `touchCredential(pool, credentialId, newCounter, now) -> Promise<void>`
- Routes (all `POST`, in `auth.js` `onRequestPost`):
  - `/passkey/register/options` (requireUser): `generateRegistrationOptions` with `excludeCredentials` from `listCredentials`; returns `{ ok: true, options, challengeToken }`.
  - `/passkey/register/verify` (requireUser): body `{ response, challengeToken }`; `verifyRegistrationResponse` with expected challenge, origin, RP ID; `saveCredential`; returns `{ ok: true }`.
  - `/passkey/login/options` (public): `generateAuthenticationOptions` with no `allowCredentials` (discoverable); returns `{ ok: true, options, challengeToken }`.
  - `/passkey/login/verify` (public): body `{ response, challengeToken }`; `findCredential(response.id)` → 401 `"No passkey found for this device."` if null; `verifyAuthenticationResponse`; `findActiveUserById` → 401 if null; `touchCredential`; returns `{ ok: true, user: await serializeUser(row, env) }`.

- [ ] **Step 1: Write failing tests** with a fake pool for `passkey-store.js`: `saveCredential` then `findCredential` round-trips `publicKey` bytes and `counter` (fake pool stores rows in memory keyed by SQL kind); `findActiveUserById` SQL contains `is_active = 1` and `deleted_at IS NULL`; `touchCredential` writes the new counter.
- [ ] **Step 2: Run** `node --test tests/passkeyStore.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the store (credential id stored as base64url string, `public_key` as Buffer) and the four routes using `@simplewebauthn/server` v13 (`registrationInfo.credential` / `authenticationInfo.newCounter`). `verified === false` or any thrown verify error returns 401/400 with a generic message; never leak the library's raw error text.
- [ ] **Step 4: Run** the test, then `node --test tests/`. Expected: PASS.
- [ ] **Step 5: Commit** `git add functions tests && git commit -m "feat: passkey register/login endpoints"`

### Task 6: Frontend API wrappers

**Files:**
- Modify: `src/lib/mysqlAuth.js`, `src/lib/auth.js`
- Create: `src/lib/profileGate.js`
- Test: `src/lib/passkeyAuth.test.js`, `src/lib/profileGate.test.js`

**Interfaces:**
- Produces in `mysqlAuth.js`: `passkeyLoginOptions()`, `passkeyLoginVerify({ response, challengeToken })`, `passkeyRegisterOptions(token)`, `passkeyRegisterVerify({ response, challengeToken }, token)`, `fetchProfile(token)`, `saveProfile(input, token)` (the `token` calls send `Authorization: Bearer`).
- Produces in `auth.js`:
  - `signInWithPasskey({ startAuthentication }) -> Promise<user>`: calls login options, `startAuthentication({ optionsJSON })`, then verify; returns `payload.user`. `startAuthentication` defaults to the `@simplewebauthn/browser` export, injectable for tests.
  - `registerPasskey({ startRegistration }) -> Promise<void>` using `getSessionToken()`.
  - `passkeyErrorMessage(error) -> string`: `NotAllowedError` → `"Passkey sign-in was cancelled."`, `InvalidStateError` → `"This device already has a passkey for your account."`, other → `error.message || "Passkey sign-in failed."`.
- Produces in `profileGate.js`: `needsProfile(user) -> boolean`, true only when `user?.profileCompleted === false` (users cached before this release have it `undefined` and are not gated until their next login).

- [ ] **Step 1: Write failing tests**: with fake `fetch` and fake `startAuthentication`, `signInWithPasskey` posts to `/api/auth/passkey/login/options` then `/api/auth/passkey/login/verify` with the options' challenge token and returns the user; `passkeyErrorMessage({name:'NotAllowedError'})` equals the cancelled message; `needsProfile` is true for `{profileCompleted:false}`, false for `true`, `undefined` and `null`.
- [ ] **Step 2: Run** `node --test src/lib/passkeyAuth.test.js src/lib/profileGate.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** the wrappers following the existing `requestAuth` style in `mysqlAuth.js` (extend it to accept an optional token and GET).
- [ ] **Step 4: Run** the tests plus `node --test src/lib/mysqlAuth.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `git add src && git commit -m "feat: passkey and profile client wrappers"`

### Task 7: UI (login button, profile modal, passkey settings tab)

**Files:**
- Modify: `src/pages/Login.jsx`, `src/components/ProtectedRoute.jsx`, `src/pages/settings/settingsCatalog.js`, `src/pages/settings/SettingsPage.jsx`, `src/index.css`
- Create: `src/components/CompleteProfileModal.jsx`, `src/pages/settings/panels/PasskeyPanel.jsx`

**Interfaces:**
- Consumes: `signInWithPasskey`, `registerPasskey`, `passkeyErrorMessage`, `saveProfile`, `needsProfile`, `persistAuthUser`, `getPersistedAuthUser` (Task 6); `useAuth().refreshAuthUser`.
- Produces: `CompleteProfileModal({ user, onDone })` with company size and role `<select>`s built from the option lists (export them to the client by duplicating the constants in `src/lib/profileOptions.js`, as server code is not bundled), a referral textarea, a newsletter toggle and a Continue button.

- [ ] **Step 1: Login button.** In `Login.jsx`, add a "Sign in with passkey" button (class `auth-social-button`, key icon from lucide-react) directly below the Google button, rendered only when `typeof window !== 'undefined' && window.PublicKeyCredential`. On click: `signInWithPasskey()`, then the same `persistAuthUser(user, remember)` + `mysql-auth-changed` event + `navigate(from)` used by `handleSubmit`; errors go through `passkeyErrorMessage` into the existing error alert. Also persist `profileCompleted` for the Google path (already in the payload from Task 2).
- [ ] **Step 2: Modal.** Build `CompleteProfileModal` (fixed overlay, no close button, no Escape/backdrop dismiss) with all three fields required before Continue enables. On submit call `saveProfile`; on success update the persisted user with `profileCompleted: true` (`persistAuthUser`), dispatch `mysql-auth-changed`, and move to a second skippable step "Add a passkey for faster sign-in" (Add passkey / Skip) when `PublicKeyCredential` exists, then call `onDone`. Failures show an inline error and keep the modal open.
- [ ] **Step 3: Gate.** In `ProtectedRoute`, after the auth checks, render `children` plus `<CompleteProfileModal>` when `needsProfile(user)`.
- [ ] **Step 4: Settings.** Add a `Security` tab (id `security`, panel `PasskeyPanel`) to `SETTINGS_TABS` following the existing panel registration pattern in `SettingsPage.jsx`; `PasskeyPanel` shows an "Add a passkey" button calling `registerPasskey()` with success/error messages. The tab is visible to all logged-in users.
- [ ] **Step 5: Verify.** Run `npm run build` (expected: no errors) and `node --test` (expected: all pass). Manual check in a browser on localhost: log in with email → popup appears → save → popup does not return after reload; add a passkey in Settings → Security; log out; "Sign in with passkey" signs in; cancel the prompt shows the friendly message.
- [ ] **Step 6: Commit** `git add src && git commit -m "feat: passkey login button, company profile modal, security tab"`

### Task 8: Production rollout

**Files:** none (operational)

- [ ] **Step 1:** Confirm `APP_URL` on prod equals `https://aismart.thetowertech.com` (it drives the RP ID) and `AUTH_JWT_SECRET` is set.
- [ ] **Step 2:** Deploy using the standing procedure (see the `deploy-standing-approval` memory): back up replaced files and `dist`, `patch --binary` with a dry-run first, `npm install` for the two new packages, build with the nvm node 24 path, `sudo systemctl restart seo-crawl.service`. New tables/columns are additive and covered by the standing approval; they are created on first auth request via `ensureUsersTable`.
- [ ] **Step 3:** Verify on prod: email login shows the popup once; passkey registration and login work over HTTPS; existing Google login still lands on the dashboard.
