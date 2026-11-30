# Passkey Login + Company Profile Popup — Design

Date: 2026-11-10
Status: Draft, awaiting user review

## Goal

On `/login` (layout unchanged) add a working **Sign in with passkey** button (real WebAuthn), and after any login show a mandatory **Complete your account** popup that collects company information and stores it in MySQL.

## Understanding

- `/login` keeps its current split layout (form + brand panel). No Ahrefs-style restyle.
- Only addition on the page: a "Sign in with passkey" button (under the Google button). SSO button is out of scope.
- A passkey must be registered before it can sign in, so a registration flow is included.
- After login, if the user has not saved company info, a mandatory popup asks for: company size, role, where they learned about the product, newsletter opt-in (optional, default off). Answers persist in MySQL.

## Decisions

- Library: `@simplewebauthn/server` (API) + `@simplewebauthn/browser` (client). Rejected: hand-rolled WebAuthn (error-prone for auth code).
- Challenges are stored as short-lived (5 min) signed JWTs (same approach as the existing Google OAuth state in `functions/api/auth.js`); no challenge table.
- Popup is mandatory (not dismissable) until saved; all three questions required.
- "Add a passkey" is offered both in Settings and as a skippable step after the company popup.

## Database (additive only)

New table `user_passkeys`:
`id` BIGINT PK AI, `user_id` BIGINT UNSIGNED (FK users.id, ON DELETE CASCADE), `credential_id` VARCHAR(512) UNIQUE, `public_key` BLOB/TEXT, `counter` BIGINT UNSIGNED, `transports` VARCHAR(255) NULL, `label` VARCHAR(100) NULL, `created_at`, `last_used_at` NULL.

New columns on `users`: `company_size` VARCHAR(30) NULL, `job_role` VARCHAR(60) NULL, `referral_source` VARCHAR(500) NULL, `newsletter_opt_in` TINYINT(1) NOT NULL DEFAULT 0, `profile_completed_at` DATETIME NULL.

Created via `CREATE TABLE IF NOT EXISTS` / guarded `ALTER TABLE` in `ensureUsersTable` and mirrored in `mysql_tables.sql`. Production rollout follows the backup + dry-run procedure; nothing is dropped or altered destructively.

## API (`functions/api/auth.js`)

| Route | Auth | Purpose |
|---|---|---|
| `POST /passkey/login/options` | public | authentication options + challenge token |
| `POST /passkey/login/verify` | public | verify assertion, bump counter, return same `{ok,user}` as password login |
| `POST /passkey/register/options` | `requireUser` | registration options, excludes existing credentials |
| `POST /passkey/register/verify` | `requireUser` | verify attestation, store credential |
| `GET /profile` | `requireUser` | returns saved company info + `profileCompleted` |
| `POST /profile` | `requireUser` | validates and saves company info, sets `profile_completed_at` |

- RP ID and expected origin derive from `appOrigin(request, env)` so prod (`aismart.thetowertech.com`) and localhost both work.
- Login responses (password, Google, passkey) include `profileCompleted`.
- Profile validation: company size and role must be from the fixed option lists; referral source required, trimmed, max 500 chars.

Company size options: 1, 2–10, 11–50, 51–200, 201–500, 501–1000, 1000+.
Roles: SEO specialist, Marketing manager, Agency owner, Freelancer, Developer, Business owner, Other.

## Frontend

- `src/pages/Login.jsx`: passkey button below Google; hidden if `window.PublicKeyCredential` is unavailable; calls `startAuthentication`, then same `persistAuthUser` + navigate path as password login.
- `src/lib/auth.js`: `signInWithPasskey()`, `registerPasskey()`.
- Settings: "Add a passkey" card.
- `src/components/CompleteProfileModal.jsx`: mounted in `ProtectedRoute`; shown when `user.profileCompleted === false`; on save updates persisted user and fires `mysql-auth-changed`. Afterwards offers a skippable "Add a passkey" step.

## Error handling

- Cancelled/unsupported passkey prompt: friendly inline message on the login page.
- Unknown credential: "No passkey found for this device. Sign in with email, then add one in Settings."
- Profile save failure: inline error, modal stays open.

## Testing

- Server: profile validation (accept/reject cases), passkey options generation, challenge-token expiry, `requireUser` enforcement on register/profile routes.
- Frontend: modal renders only when profile incomplete; hidden after save.
- Manual: real passkey flow in a browser on localhost / HTTPS (WebAuthn needs a secure context).

## Out of scope

SSO button, Ahrefs-style restyle, passkey management UI beyond add (list/delete can follow), passkey-only accounts.
