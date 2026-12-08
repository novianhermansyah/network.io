# P4 — Community polish

**Goal:** Make Network.io easier to extend, share, and use offline, while preserving its zero-backend core and existing `netlab/1` / `netpath/1` contracts.

**Spec:** `docs/superpowers/specs/2026-11-23-network-lab-platform-design.md` §2, §7, §8, §9.

## Global constraints

- Keep the simulator usable without an account, backend, or network connection after app assets are available.
- `netlab/1` and `netpath/1` stay frozen: gallery entries reference existing lab files; do not add required schema fields.
- Bundled labs remain portable JSON under `content/`; do not introduce a remote catalogue or runtime fetch requirement.
- Maintain English and Bahasa Indonesia parity for any new user-visible UI strings.
- Respect the current deterministic simulator boundary: UI-only minimap/gallery work must not alter simulation semantics.
- No new dependency unless an existing project limitation makes it necessary and the tradeoff is documented.
- Verify each task with focused tests, then `npm run typecheck`, `npm test`, and `npm run build`.

## Current baseline

- The app already has a sample-lab picker and five bundled labs in English and Indonesian.
- `DeviceModel` currently defines `id`, `kind`, `ports`, `attach`, `onFrame`, `onLinkState`, and `getState` in `src/core/device.ts`.
- Lab authoring is documented in `docs/lab-authoring.md`; known simulator divergences are in `docs/divergences.md`.
- The app is Vite + React and already builds as a client-side app; no service worker or installable PWA is currently configured.
- The 3D workspace has topology state and port/link interactions; inspect its store and view contracts before adding a 2D representation.

## Task 1 — Curated local lab template gallery

**Outcome:** Learners can discover bundled labs by topic/difficulty and load one without a backend; existing sample loading remains available.

1. Inventory sample-lab picker behavior, lab loading/validation paths, and the `content/{en,id}/labs` conventions.
2. Define a small local catalogue using existing lab IDs/files; document metadata ownership and locale fallback. Avoid duplicating lab JSON or creating a second source of truth for lab content.
3. Add gallery presentation and filtering only where it fits the existing Labs view; preserve the current one-click sample load flow.
4. Test catalogue completeness, locale behavior, unknown/missing lab handling, and that selection loads the intended lab through the existing validator.
5. Update the lab authoring guide with how contributors add a bundled template and its catalogue metadata.

**Acceptance:** Every gallery entry resolves to a valid bundled lab in the selected locale (or a documented fallback); no network request is required; current sample picker tests continue to pass.

## Task 2 — Contributor onboarding

**Outcome:** A first-time contributor can install, run, test, add a lab/content change, and submit a focused change without relying on private setup knowledge.

1. Review README quickstart and existing authoring/design docs; avoid contradictory duplicate instructions.
2. Add a contributor guide covering prerequisites, local setup, test/typecheck/build commands, repository layout, content/lab workflow, coding conventions, and PR checklist.
3. Document the no-backend default and explain which optional Supabase configuration is only for account/progress sync.
4. Cross-link the guide from README and relevant existing docs.
5. Check commands and paths against the actual package scripts and repository files.

**Acceptance:** A clean checkout can follow the documented core workflow without Supabase credentials; all referenced files and commands exist.

## Task 3 — Device-model API reference

**Outcome:** Contributors can understand how to add a simulated device model and test its behavior without reverse-engineering the engine.

1. Trace the actual device lifecycle through `DeviceModel`, `DeviceContext`, engine registration/event scheduling, frame types, snapshots, and CLI/device patterns.
2. Document required interface members, attach timing, virtual-time scheduling, frame delivery/link-state behavior, state snapshot expectations, port conventions, and deterministic testing.
3. Include a minimal illustrative model or annotated pseudocode; keep it consistent with actual types and avoid presenting unsupported protocol behavior as implemented.
4. Link API-reference sections to `docs/divergences.md`, lab checks, and relevant tests where useful.
5. Verify all API names and claims against source and typecheck/build.

**Acceptance:** The reference accurately reflects the public source contracts, makes virtual time and deterministic behavior explicit, and distinguishes implemented behavior from examples.

## Task 4 — Optional PWA/offline support

**Outcome:** The app can be installed and its static app shell/assets can be reused offline after a successful online load; all core simulation and local labs continue to work offline.

1. First audit Vite's existing build output, asset paths, deployment base-path assumptions, and current offline behavior.
2. Specify cache scope and update strategy before implementation: cache only versioned static app assets; do not cache auth/session/API responses or Supabase traffic.
3. Add manifest/icons and service-worker registration only if the implementation remains compatible with static hosting and development mode.
4. Cover service-worker registration gating, cache-version update, offline navigation, and asset availability with tests or a documented reproducible browser verification procedure.
5. Document that first visit requires a network connection and explain how updates replace cached assets.

**Acceptance:** After a successful first load, a production build can reopen the app shell offline; no account or network request is needed for local labs/simulation; service-worker failures never prevent normal online startup.

## Task 5 — 2D logical minimap

**Outcome:** A compact 2D view helps users understand topology and select devices without replacing the 3D workspace.

1. Inspect topology store, device/link IDs, scene selection actions, and responsive layout before designing the component.
2. Render devices and links from existing workspace state; do not maintain a separate topology model.
3. Provide clear device-kind/link/status visual distinctions, labels or an accessible equivalent, and selection synchronization with the 3D view.
4. Handle empty, disconnected, and dense topologies; ensure keyboard navigation and non-color-only status cues.
5. Add focused component/store tests for topology rendering, selection, and state updates.

**Acceptance:** Minimap reflects the current topology and selections in both directions, adds no simulation side effects, and remains usable at supported viewport sizes with keyboard access.

## Suggested execution order

1. Task 2 (contributor onboarding) and Task 3 (API reference): documentation groundwork.
2. Task 1 (gallery): local content discovery and contribution path.
3. Task 5 (minimap): UI feature based on existing topology contracts.
4. Task 4 (PWA/offline): last, after static asset/build/deployment assumptions are verified.

Tasks 1–3 may proceed independently after confirming the current content and source conventions. Tasks 4 and 5 should remain separate so offline caching cannot obscure topology/UI regressions.

## Review focus

- **No backend creep:** bundled gallery and core learning remain usable without accounts or network access.
- **Single source of truth:** catalogue metadata references labs; it does not fork their content or alter frozen schemas.
- **Documentation fidelity:** examples match the actual engine/device contracts and virtual-time semantics.
- **Offline safety:** do not cache credentials, progress responses, or authenticated data; cache invalidation is versioned and bounded.
- **UI synchronization/accessibility:** minimap is derived from canonical topology state and exposes selection/status accessibly.
- **Regression safety:** existing lab, learning-path, auth, simulator, and build checks remain green.
