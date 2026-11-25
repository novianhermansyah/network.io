# Learning Paths + Multi-Language Content — Design Doc

Date: 2026-11-25
Status: draft — pending builder check and owner approval
Builds on: `docs/superpowers/specs/2026-11-23-network-lab-platform-design.md` (the platform spec; its constraints carry forward)

## 1. Intent & why

The owner wants the BuildTheNet learning-path experience (reference screenshot: hero card "Cisco CCNA: Wire It, Route It, Secure It", "220 lessons / 7 courses / Hands-on CLI labs" badges, "YOUR PROGRESS 0/220 lessons" with a Continue-learning button, and an "Up next" course list) — a structured curriculum of courses and ordered lessons with progress tracking, not a pile of standalone labs. Simultaneously, content must be readable by non-English speakers: English is the base language, every learner can pick their language in the app, and **technical terms stay English** ("switch" is `switch`, CLI configuration stays `configure terminal` — only the surrounding explanation translates).

Why now: P0+P2 delivered the factory (sim engine, CLI, guided-lab system with auto-graded objectives). The factory needs a curriculum wrapper to become a study experience, and language is the owner's stated barrier ("gakbasa"). Existing labs are English-only JSON with no ordering, no progress, no story.

**Success** = the owner opens the app, picks "Bahasa Indonesia", opens the CCNA path, sees a hero + progress bar + "Up next", reads lesson 1 (Indonesian prose, English CLI commands untouched), completes it, clicks into a hands-on lab whose instructions are Indonesian with English commands, passes it, watches the progress bar move, and continues.

## 2. Goals

- **G1 — Path format (`netpath/1`)**: a path = ordered courses → ordered lessons. Lesson types: `text` (concept reading) and `lab` (references an existing `netlab/1` lab). Git-diffable JSON, same discipline as `netlab/1`.
- **G2 — Path UI**: paths list; path detail with hero (title/subtitle/badges: lesson count, course count, "hands-on labs"), progress bar with "N / M lessons", "Continue learning" (jumps to first incomplete lesson), "Up next" summary, expandable course list with per-lesson completion state; lesson view (text reader with prev/next + "Mark complete", or "Open lab" handing off to the existing lab runner UI).
- **G3 — Progress tracking**: local, per-browser (`localStorage`), no accounts. Lab lessons auto-complete when their lab's objectives all pass; text lessons complete via a button. Survives reload; per-path "Reset progress".
- **G4 — Language picker + i18n**: UI chrome (buttons, labels, panels) and content (lesson text, lab instructions/objectives) switch per user choice; choice persisted (`localStorage`), seeded from `navigator.language`, overridable via `?lang=`. English + Indonesian ship first; adding a language = adding content files + one UI dictionary.
- **G5 — Glossary (technical terms stay English)**: authored/translated content protects machine-language spans — CLI commands, device names, protocol names, interface ids, code snippets. Enforced by convention + a validation test (code spans byte-identical across locales), not by runtime filtering.

## 3. Non-goals

- Live machine translation at runtime (approach B — rejected: needs an external API/backend, mangles jargon, breaks offline/determinism).
- The 220-lesson corpus (we ship a real starter path; the community grows it, same model as labs).
- Accounts, cloud sync, cross-device progress.
- Quizzes / practice exams / certificates (later phases per the platform spec §8).
- Audio/video content.

## 4. Anti-goals

- Never machine-translate technical terms — a translated `switchport` is a bug, not a feature.
- Never require a network call to read content in another language (all locales ship with the app).
- Never make progress depend on a server.
- Never fork the lab format per language — topology/checks are language-neutral; only human-readable strings vary.

## 5. Constraints

- The platform spec's pillars carry forward: free, offline after load, no backend for core features, client-side only, deterministic sim.
- `netlab/1` is FROZEN — paths reference labs; lab translation must not change the frozen shape (translated labs are full `LabDoc`s in a parallel locale tree, same schema id).
- Existing 176 tests must stay green; new behavior adds tests (TDD).
- All machine strings (CLI output, error strings, check details) stay English (already pinned). Translated: UI chrome + lesson prose + lab human-text (`title`/`text`/`hints`).
- Stack unchanged (TS/React/zustand/Vite/Vitest). New dependencies: none (i18n is a ~50-line homegrown lookup — we have one screenful of UI strings).

## 6. Approaches considered

- **A. Pre-translated locale content + glossary (CHOSEN)** — every content file exists per locale (`en`, `id`, …); language switch is instant and offline; technical spans are protected by authoring convention + validation tests; new locales are additive files. Cost: someone must author/generate each locale. Mitigation: translations are generated MT-assisted with the glossary locked, reviewed by the owner/community via normal PRs.
- **B. Live machine translation (Google-translate-class API)** — infinite languages, zero authoring. Cost: external API (paid/keys/backend — breaks the free/offline pillars), nondeterministic output, jargon leakage. Rejected.
- **C. Hybrid (A now, optional B later as opt-in "auto-translate this page" experiment)** — deferred; nothing in A prevents adding it later, but it is not core and not planned.

**Why A:** the user's hard requirements (free, chosen language, technical terms untouched) are exactly what pre-translated files + a glossary guarantee and exactly what live MT cannot.

## 7. The how (decided)

### Content model (`netpath/1`)

```jsonc
{
  "schema": "netpath/1",
  "id": "ccna-wire-route-secure",
  "title": "Cisco CCNA: Wire It, Route It, Secure It",
  "subtitle": "Cisco · Associate",
  "description": "...",
  "courses": [
    {
      "id": "network-fundamentals",
      "title": "Network Fundamentals",
      "lessons": [
        { "id": "what-is-a-network", "type": "text", "title": "...", "body": "markdown-lite..." },
        { "id": "first-lab-...", "type": "lab", "title": "...", "lab": "<netlab/1 lab id>" }
      ]
    }
  ]
}
```

- Lesson `body` is markdown-lite: paragraphs, `##` headings, bullet lists, and INLINE CODE SPANS (`\``) — code spans are glossary-locked and NEVER translated. No HTML, no images in v1.
- `lab` lessons reference a lab id; the lab runner loads it exactly as today (sample picker/import will resolve ids — see G2's "Open lab").
- Locale layout (mirror tree): `content/en/paths/<id>.json`, `content/en/labs/<id>.json`, `content/id/paths/<id>.json`, `content/id/labs/<id>.json`... The repo's existing `labs/*.json` become `content/en/labs/` (moved, not rewritten). `SAMPLE_LABS` loads from the active locale, falling back to `en`.
- Schema ids stay `netpath/1` / `netlab/1` across locales; a locale file is a translation, not a new version.

### Glossary rules (enforced in content validation tests)

1. Inline code spans (`` `...` ``) are byte-identical across locales (test asserts span sequences match).
2. A curated glossary list (switch, router, VLAN, trunk, OSPF, STP, DHCP, ARP, ping, interface ids like `Gi0/0`, IOS keywords...) is never translated in prose — translations render them as code spans or bare English. Validation flags glossary terms appearing as translated words in `id` files.
3. Machine strings (CLI output/errors/check details) are code, not content — never in translation files.

### i18n layer (UI chrome)

- `src/i18n/index.ts`: `t(key)` + `en`/`id` dictionaries (flat keys, e.g. `lab.passed`), typed against `en`'s key set (missing key falls back to English + dev-time warning).
- `useLang` store slice: current language, `setLang`, persisted `localStorage['netlang']`, initialized from `?lang=` → `localStorage` → `navigator.language` → `en`.
- Language picker in the app header (dropdown: English / Bahasa Indonesia; later locales appear automatically when dictionaries exist).

### Progress (AMENDED 2026-11-25 — owner chose the hybrid "Steam" model; this supersedes the earlier local-only non-goal)

- Consumes the App Shell's shared progress service (`src/services/progress.ts`): `recordCompletion('lesson', lessonId, pathId)` / `recordCompletion('lab', labId, null)` — local-first, cloud-synced when signed in (see `docs/superpowers/specs/2026-11-25-app-shell-auth-design.md` §7).
- Storage: namespaced buckets per account (`{ [accountKey]: ProgressMap }`, guest bucket separate); per-path `reset_at` watermark governs reset/merge semantics (union-filtered — no resurrection across devices).
- Completion rules: `lab` lessons flip when a `refreshLab` shows all objectives green (existing store hook); `text` lessons flip on "Mark complete". "Continue learning" targets the first incomplete lesson in course order.
- Per-path "Reset progress" button → shared service's reset (local clear + watermark).

### Path UI

- **Paths list** (new tab): cards (title, subtitle, badges, progress ring/bar).
- **Path detail**: hero block (title, subtitle, badges: "N lessons / M courses / K hands-on labs"), description, "YOUR PROGRESS n / N lessons" + Continue learning button, "Up next: <next course/lesson>", course accordion with lesson rows (type icon, title, ✓ when complete).
- **Lesson view** (text): reader with prev/next, "Mark complete"; glossary-locked code spans rendered as `<code>`.
- **Lab lessons**: "Open lab" loads the lab into the existing Lab tab (RUN view) — zero new grading code; passing marks the lesson complete and returns focus to the path.

### Starter content (this project's payload)

- One path: `ccna-wire-route-secure` (title from the owner's screenshot, CCNA Associate).
- 7 courses mirroring the CCNA 200-301 domains: Network Fundamentals; Network Access; IP Connectivity; IP Services; Security Fundamentals; Automation & Programmability; (7th: Network Verification & Troubleshooting — folded practice course).
- ~12–16 lessons to start: real prose lessons (EN + ID) interleaved with the 3 existing labs + 1–2 new small labs where a course needs hands-on. Community grows toward the long tail; the format ships complete.

## 8. Left to the builder

- Exact markdown-lite renderer (paragraphs/headers/lists/code spans — no library).
- Dictionary key naming and grouping; component split for path views.
- Badge/progress visual styling (the screenshot is the design target, palette stays the app's).
- How `SAMPLE_LABS`/sample picker integrates with locale fallback (the pending "Load sample lab" affordance folds in here: the picker lists labs from the active locale).
- Test fixtures for glossary validation.

## 9. Resolved items (owner answers + adopted defaults, 2026-11-25)

- **Path distribution (owner silent → adopted default):** v1 = bundled content grown via repo PRs (community commits `content/` files); NO in-app path import/export in v1. The `netpath/1` files stay portable JSON, so a share button can be added later without format changes. (Answer to builder Q1: repo-PR growth.)
- **Terminology (owner silent → adopted default):** ALL technical terms stay English in translated prose (frame, packet, broadcast, subnet, hop, default gateway, host, link, switch, router...), matching Indonesian IT-working register; only explanatory prose translates. Glossary rule 2's denylist = curated list of forbidden renderings (saklar, perute, ...) as test fixtures.
- **Translation production (builder Q2, settled as my call):** NO external MT API and no translate script in scope — the builder generates `id` content as ordinary authoring work with glossary locks; community locales follow the documented manual/PR workflow. Keeps the free/offline pillars intact.
- Translated labs live under `content/<locale>/labs/` as full `LabDoc`s in a mirror tree (passes frozen `parseLab`; netlab/1 byte-frozen by construction). Lab id = filename stem.
