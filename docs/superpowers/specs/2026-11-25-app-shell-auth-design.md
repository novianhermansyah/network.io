# App Shell: Auth + Visual Redesign + Hybrid Progress — Design Doc

Date: 2026-11-25
Status: draft — pending builder check and owner approval
Builds on: `docs/superpowers/specs/2026-11-23-network-lab-platform-design.md` (platform pillars) and the validated mockups (visual companion session 2026-11-25: owner picked **B1 Navy Dark split login**, **Dashboard home**).

## 1. Intent & why

The owner ran the app and called the current UI "berantakan" (messy) — it was built function-first with no design pass. They want it to feel like a real product (their reference: BuildTheNet), with a **login form** (Sign in with Google + email/password + forgot password) and a **Steam-like data model**: account and library in the cloud, the learning experience runs locally/offline, progress is kept locally and backed up to the account.

Why now: the learning-paths project (next) needs a shell worth living in — a home with progress, a polished frame for lessons/labs. Building paths on top of the current bare UI would ship "berantakan" to more screens.

**Success** = the owner opens the app, sees a polished B1-style welcome screen, signs in with Google in one click (or continues as guest), lands on a dashboard with "Welcome back" + Continue-learning + progress stats, and everything — paths, labs, sandbox — sits in one coherent, professional-looking product. Progress survives device switches when signed in.

## 2. Goals

- **G1 — Auth (Supabase Auth, free tier):** Sign in with Google (OAuth), email/password sign-up, forgot-password flow. Optional login — **guest mode always works** (local-only). Session persists; user menu shows name/email + sign out.
- **G2 — Hybrid progress (Steam model):** progress (completed lessons, passed labs) always writes to `localStorage` first (instant, offline). When signed in AND online, progress also syncs to a Supabase table keyed by user; on sign-in/interval, local and cloud merge (union of completed ids — last-write-wins per lesson id is unnecessary; completion is monotonic). Guests keep local-only. Works offline after load for everything except the auth actions themselves.
- **G3 — Visual redesign (B1 Navy Dark, validated via mockups):** design tokens (colors/spacing/type scale) + restyle of ALL existing views: login/welcome screen (split layout), app header (logo · Paths · Labs · Sandbox + language picker + user menu), dashboard home (greeting, Continue-learning hero, progress stat cards, "Your paths" list), lab tab, sandbox toolbar/panels. The 3D viewport itself keeps its look (it reads well) but gets framed properly.
- **G4 — Navigation shell:** top nav with Paths / Labs / Sandbox (+ Tools later). Login page is the entry for guests too ("Continue as guest"). Dashboard is home when signed in (and a friendly empty-state home for guests).
- **G5 — Fold-ins:** fix the sample-lab discoverability gap (a "Load sample lab" picker in the Lab tab listing `SAMPLE_LABS`); all new UI strings go through the i18n layer skeleton (`t()` + `en` dictionary; `id` dictionary follows in the paths project) with a language picker in the header (EN first; wiring ready).

## 3. Non-goals

- Learning-path views/progress-lesson logic (that is the NEXT project — its design doc exists; this shell only reserves the "Paths" nav slot and dashboard card).
- Password-less magic links, 2FA, org/team accounts.
- Real-time multi-device sync (sync on sign-in + periodic is enough).
- Localization of this round's strings beyond the EN dictionary (ID lands with the paths project).
- Mobile-native apps (responsive web is enough).

## 4. Anti-goals

- Never make login mandatory — the sim, labs, and sandbox stay usable without an account.
- Never store passwords ourselves — Supabase Auth owns credentials; "forgot password" is their flow.
- Never let sync clobber local progress: merge is additive (union), never destructive.
- Never break offline: core experience (sandbox/labs/local progress) works with no network; only auth + sync need connectivity.

## 5. Constraints

- Platform pillars: free, client-side, self-hostable in spirit. Supabase free tier (auth + postgres) is acceptable as an OPTIONAL external service — anonymous/local mode must work with zero external calls (Supabase config absent = auth features hidden, app fully functional).
- Secrets: Supabase URL + anon key are public-by-design (RLS policies guard data); no server secrets in the repo. RLS: a user can read/write only their own progress rows.
- Existing 176 tests stay green. New code TDD where logic exists (sync merge, t(), progress store).
- Stack unchanged (TS/React/zustand/Vite/Vitest) + `@supabase/supabase-js` (the one new dependency — client SDK, tree-shakeable).

## 6. Approaches considered

- **Auth provider — A. Supabase (CHOSEN)** vs B. Firebase Auth vs C. self-hosted auth server. Supabase: free tier covers Google + email/password + reset, open-source (self-hostable later — matches project ethos), Postgres included for progress sync in the SAME service. Firebase works but is a walled ecosystem; self-hosted auth violates "no backend we operate". 
- **Progress sync — A. Local-first + cloud backup (CHOSEN, the Steam model)** vs B. Cloud-only (breaks offline) vs C. Local-only (defeats the point of login). Merge rule: union of completed ids; cloud is a backup + cross-device carrier, local is the source of truth for the running session.
- **Redesign rollout — A. Tokens-first, restyle in place (CHOSEN)** vs B. component-library rebuild. Tokens + targeted restyle ships faster and keeps the tested UI logic; a full component overhaul is churn without payoff at this stage.

## 7. The how (decided)

### Auth
- `src/services/auth.ts`: thin wrapper over `@supabase/supabase-js` (`signInWithGoogle`, `signUpEmail`, `signInEmail`, `resetPassword`, `signOut`, `onAuthChange`). Config from Vite env (`VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY`); when absent, wrapper exposes `authAvailable: false` and the UI hides login affordances (guest-only mode) — zero external calls.
- Login/welcome screen (validated B1 split layout): left branding panel, right form (email, password, "Sign in with Google" button, "Forgot password?" link, "Continue as guest" link). Sign-up toggles within the same form; reset-password is Supabase's emailed flow.
- Session: supabase-js persists it (localStorage); app hydrates user state on load via `onAuthChange`.

### Progress sync
- `src/services/progress.ts`: `loadProgress(): ProgressMap` (local), `recordCompletion(scope: 'lesson'|'lab', id: string)` → writes local + schedules sync; `syncNow()` (signed-in + online only) pushes local→cloud and pulls cloud→local with **union merge** (`Set` of completed ids per scope).
- Cloud schema (Supabase table `progress`): `user_id uuid, scope text, item_id text, completed_at timestamptz` with PK `(user_id, scope, item_id)` and RLS "own rows only". Additive inserts only (union = no deletes needed).
- Sync triggers: on sign-in, on `recordCompletion` (debounced 5s), on `online` event, on interval (5 min) while signed in. All failures degrade silently to local-only (log to console; never block UI).

### Design system (B1 Navy Dark)
- `src/ui/theme.css` (or tokens in the existing stylesheet): palette (bg `#0f1725`, panel `#16233a`, borders `#2b3a52`, accent `#2563eb`, accent-glow gradients `#12274a→#1d3c72`, text `#f1f5f9`/`#a9c6ef`/`#7c8ba3`), radii (7/10/14px), type scale, spacing rhythm. All restyled surfaces consume tokens.
- Views restyled in place: login, header, dashboard, lab tab (RUN/Author), device/console/log panels, toolbar, empty states. 3D canvas framed with the new panel chrome.

### Shell & dashboard
- `App.tsx` becomes a shell: header (logo, Paths·Labs·Sandbox nav, language picker, user menu with sign-in state) + routed views (simple state-based routing — no router dep: `view: 'home'|'paths'|'labs'|'sandbox'`).
- Dashboard home: greeting ("Welcome back, {name}" / "Welcome"), Continue-learning card (placeholder "coming soon" link to Paths slot until the paths project lands), two progress stat cards (lessons done, labs passed — from progress service), "Your paths" list (placeholder empty state until paths project). Guests see the same with local stats + a gentle sign-in nudge.
- Sample-lab loader: Lab tab gains "Load sample lab" (lists `SAMPLE_LABS`, click → `loadLab`).

### i18n skeleton (prep for paths project)
- `src/i18n/index.ts`: `t(key)` + `en` dictionary (typed keys), `useLang` store slice (language, persisted `localStorage['netlang']`, `?lang=` override), header language picker (EN now; ID appears when the dictionary lands). All NEW strings go through `t()` from day one.

## 8. Left to the builder

- Exact token values beyond the mockup palette; component splits; routing details.
- Supabase project setup steps documented in README (owner creates the project, pastes URL/anon key into `.env.local`).
- Sync debounce/interval tuning; local-storage schema versioning key.
- Whether dashboard stats derive from progress service directly or a small selector.

## 9. Resolved items (builder check, 2026-11-25)

- **Progress model wins: the shell's hybrid service (owner decision "Opsi 1, kek Steam").** The learning-paths doc's local-only store and its "no accounts/cloud sync" non-goal are SUPERSEDED by the owner's later decision; that doc's progress section is amended to consume this shared service. Cloud schema gains the path dimension NOW: `progress(user_id, scope, path_id nullable, item_id, completed_at)` PK `(user_id, scope, path_id, item_id)` — labs use `path_id: null`; lesson ids need only be unique within their path. Avoids a Supabase migration later. The paths project consumes a documented write-API (`recordCompletion('lesson', id, pathId)`).
- **Platform-spec amendment (owner-authorized):** the owner explicitly requested login + Google + forgot password and chose cloud-synced progress (2026-11-25) — this supersedes the platform spec's "no accounts/cloud sync" v1 non-goal, which is amended accordingly. Supabase is the project's first external service; the absent-config = guest-only fallback remains the free/offline guarantee.
- **Reset-progress vs union-merge: per-path reset watermark.** Completion stays monotonic per epoch; `reset` writes `reset_at` per (user, path) into a small `progress_meta` row and clears local. Merge (union) filters out completions with `completed_at < reset_at`, so a second device's stale completions cannot resurrect a reset path. No deletes required (old rows are inert), RLS stays own-rows.
- **Shared-browser contamination: namespaced buckets + explicit import.** `localStorage['netpath-progress']` becomes `{ [accountKey]: ProgressMap }` with `accountKey = user id | 'guest'`. Sign-in NEVER auto-unions the guest bucket; if the guest bucket is non-empty the UI offers one action: "Import guest progress into this account?" (explicit consent). Sign-out returns to the guest bucket untouched.
- **B1 mockups are committed visual spec:** `docs/design/login-visual-style.html`, `docs/design/split-dark-v2.html`, `docs/design/app-shell-v3.html` (copied from the validated visual-companion session). The plan treats these as the composition reference alongside the palette tokens.
- **Returning guest on reload: welcome once, then dashboard.** First load (no session, no guest flag) → welcome/login screen; "Continue as guest" or sign-in sets a remembered flag → subsequent loads go straight to dashboard. Sign out → welcome screen again.
