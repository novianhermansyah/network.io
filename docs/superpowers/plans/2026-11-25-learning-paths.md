# Learning Paths + i18n Content Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the BuildTheNet-style learning-path experience — a `netpath/1` curriculum (courses → lessons: text + labs), path/lesson UI with live progress, and bilingual content (EN + ID with technical terms locked in English) — starting with a real CCNA starter path.

**Architecture:** Content lives in a locale-mirrored `content/<lang>/{paths,labs}/` tree (JSON, git-diffable); `netpath/1` is a validated sibling of the frozen `netlab/1`. A homegrown markdown-lite renderer turns lesson prose into DOM (inline code spans are the glossary lock). Path progress rides the existing hybrid progress service (`recordCompletion` with `pathId`), and the existing i18n layer gains the `id` dictionary + native language names. A parity test enforces identical code-span sequences across locales.

**Tech Stack:** Unchanged (TS strict, Vite, React, zustand, Vitest). No new dependencies (markdown-lite is homegrown; content JSONs load via `import.meta.glob`).

**Spec:** `docs/superpowers/specs/2026-11-25-learning-paths-i18n-design.md` (§9 resolved items binding — repo-PR distribution, English technical terms, no external MT API). Visual spec: `docs/design/app-shell-v3.html` (B1 style for the path UI).

## Global Constraints

- Existing 217 tests must stay green (33 files). Before every commit: `npm run typecheck` and `npm test` pass — RUN ALL npm/vitest COMMANDS VIA POWERSHELL (the Bash tool shell breaks vitest on this box) — plus `npm run build` for UI tasks.
- `src/lab/schema.ts` and `src/core/**` stay untouched (netlab/1 is FROZEN). `src/lab/samples.ts` may gain locale-aware loading (additive) but `SAMPLE_LABS` must remain valid.
- **Glossary rule (anti-goal):** technical terms NEVER translate — CLI commands, device names, protocol names, interface ids stay English in every locale; enforced by code-span parity test + denylist fixtures.
- Machine strings stay English; ALL new UI strings through `t()`; lesson prose is content (translated per locale).
- No new dependencies. Conventional commits; every commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`. TDD required. All user-visible strings English except the `id` content/dictionary (which is Indonesian by design).

## Review Focus

1. **Glossary/code-span corruption in translation** — an `id` file that translates a code span (e.g. `switchport` → "saklar-port") silently teaches the wrong commands. → Task 4 builds the parity harness; Task 6 pins `test_code_spans_identical_across_locales` on the real content + `test_id_content_has_no_forbidden_renderings` (denylist: saklar, perute, ...).
2. **Locale fallback correctness** — a missing `id` path/lab must fall back to `en` (never a blank/missing lesson). → Task 3 `test_missing_locale_falls_back_to_english`.
3. **Progress attribution** — lesson completions must carry `pathId` (else per-path reset/progress break — the shell's recorded lesson). → Task 7 `test_lesson_completions_carry_path_id`.
4. **Lab-lesson auto-completion** — when a lab's objectives all pass, the referencing lesson completes (and the lab row is recorded) exactly once. → Task 7 `test_lab_pass_completes_referencing_lesson`.
5. **netpath/1 referential integrity** — duplicate course/lesson ids and broken lab refs must be rejected at parse with collect-all errors (the netlab/1 discipline). → Task 2 `test_invalid_path_rejected_cleanly`.

---

## File Structure

```
content/en/paths/ccna-wire-route-secure.json   starter path (EN)
content/en/labs/*.json                          the 3 existing labs MOVED here (unchanged bytes)
content/en/labs/<new>.json                      1–2 new small labs for course coverage
content/id/paths/ccna-wire-route-secure.json    ID translation (prose only; code spans locked)
content/id/labs/*.json                          ID translations of labs
src/paths/schema.ts                             netpath/1 types + parsePath (collect-all validation)
src/paths/loader.ts                             loadPaths(lang)/getPath(id, lang) with en fallback
src/paths/glossary.ts                           code-span extraction + denylist (pure)
src/ui/markdownLite.tsx                         markdown-lite renderer (headings/bullets/code spans)
src/ui/PathsView.tsx                            paths list + path detail (hero/progress/continue/up-next)
src/ui/LessonView.tsx                           text reader + mark complete + "Open lab" handoff
src/ui/pathProgress.ts                          selectors: lesson done map, continue target, stats
src/i18n/id.ts                                  ID UI dictionary (registered in dictionaries)
src/i18n/index.ts                               + native language names for the picker
tests/paths/schema.test.ts                      parsePath validation
tests/paths/loader.test.ts                      locale fallback
tests/paths/glossary.test.ts                    span parity + denylist harness
tests/ui/markdownLite.test.ts                   renderer cases
tests/ui/pathProgress.test.ts                   completion/continue selectors
tests/integration/paths-milestone.test.ts       end-to-end: open path → lesson → lab → progress moves
README.md                                       "Learning Paths" status update
```

---

### Task 1: Parked fix batch (cleanups from the App Shell review)

**Files:**
- Modify: `src/ui/LoginScreen.tsx` (or wherever `handleSignOut` lives in `src/ui/Shell.tsx`), `src/ui/Shell.tsx` (aria-labels), `src/ui/panels/LabAuthorPanel.tsx` (default objective title)
- Test: `tests/ui/viewState.test.ts` (recovery-mode regression)

**Interfaces:**
- Consumes: existing `viewState` (`recoveryMode`, `setRecoveryMode`), `t()`.
- Produces: clean surfaces for the ID work (all visible strings via `t()`).

- [ ] **Step 1: Write the failing test**

```ts
it('sign-out clears recovery mode', ...)   // setRecoveryMode(true); simulate sign-out handler → recoveryMode false
```

- [ ] **Step 2: Run test to verify it fails** — FAIL (leak exists).

- [ ] **Step 3: Implement the three fixes**
   (a) `handleSignOut` also calls `setRecoveryMode(false)` (the parked one-liner);
   (b) route the 10 hardcoded Shell `aria-label`s through `t()` (add `nav.*`/`shell.*` keys) — the "fix-before-ID" item;
   (c) `LabAuthorPanel`'s default objective title becomes a fixed English literal `"Objective N"` (NOT via `t()`) — exported lab data must not localize.

- [ ] **Step 4: Run tests + build** — `npm test` (217 + 1 green) + `npm run build` (PowerShell).

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "fix: clear recovery mode on sign-out and localize aria labels

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: netpath/1 schema + validation

**Files:**
- Create: `src/paths/schema.ts`, `tests/paths/schema.test.ts`

**Interfaces:**
- Consumes: `DeviceKind`, `EndpointRef` (core types).
- Produces (pinned — freeze after this plan, same discipline as netlab/1):
  ```ts
  export interface PathDoc {
    schema: 'netpath/1';
    id: string; title: string; subtitle?: string; description: string;
    courses: PathCourse[];
  }
  export interface PathCourse { id: string; title: string; lessons: PathLesson[] }
  export type PathLesson =
    | { id: string; type: 'text'; title: string; body: string }
    | { id: string; type: 'lab'; title: string; lab: string; body?: string };
  export class PathValidationError extends Error { constructor(public errors: string[]) }
  export function parsePath(json: unknown): PathDoc;   // collect-all errors, like parseLab
  ```
- Validation (pinned): schema id `netpath/1`; non-empty title/description/course/lesson fields; unique course ids and lesson ids GLOBALLY unique within the path; `lab` refs are non-empty strings (runtime resolution against lab content happens in the loader); `body` is a string (markdown-lite); difficulty/tags NOT part of netpath/1 (path-level metadata is title/subtitle/description only).

- [ ] **Step 1: Write the failing tests**

```ts
it('parses a minimal valid path', ...)            // 1 course, 1 text + 1 lab lesson
it('invalid_path_rejected_cleanly', ...)          // Review Focus 5: bad schema id + duplicate lesson id + empty lab ref + missing body → ONE PathValidationError listing ALL
it('lesson ids must be globally unique within a path', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `src/paths/schema.ts`** (pure, DOM-free, type-only imports from core).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/paths tests/paths
git commit -m "feat: netpath/1 curriculum schema with validation

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 3: Content tree + locale-aware loaders

**Files:**
- Create: `src/paths/loader.ts`, `tests/paths/loader.test.ts`
- Modify: `src/lab/samples.ts` (locale-aware `getSampleLabs(lang)`), `src/ui/panels/LabSamplePicker.tsx` (use active lang), `vitest.config.ts`/`tsconfig.json` ONLY if content JSONs need a loader shim (prefer `import.meta.glob`)
- Move: `labs/*.json` → `content/en/labs/*.json` (bytes unchanged)

**Interfaces:**
- Consumes: Task 2 `parsePath`/`PathDoc`; existing `LabDoc`/`parseLab`.
- Produces (pinned): `loadPaths(lang: string): PathDoc[]` and `getPath(id: string, lang: string): PathDoc | null` in `src/paths/loader.ts`; `getSampleLabs(lang: string): LabDoc[]` in `src/lab/samples.ts` (`SAMPLE_LABS` stays as the `en` default for back-compat). Fallback rule (pinned): requested locale → `en` per-file (a missing `id` path/lab falls back to its `en` twin; never blank).

- [ ] **Step 1: Write the failing tests**

```ts
it('missing_locale_falls_back_to_english', ...)   // loadPaths('id') with no id content returns the en paths
it('getPath resolves by id across locales', ...)
it('getSampleLabs returns parsed labs for a locale', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement loaders + move the lab files** (`git mv labs content/en/labs`; update any import paths in existing tests — the P2 sample tests must stay green with the new location).

- [ ] **Step 4: Run full suite** — all green (PowerShell).

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "feat: locale-aware content tree and path loaders

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 4: Markdown-lite renderer + glossary harness

**Files:**
- Create: `src/ui/markdownLite.tsx`, `src/paths/glossary.ts`, `tests/ui/markdownLite.test.ts`, `tests/paths/glossary.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces (pinned):
  - `markdownLite.tsx`: `renderMarkdownLite(body: string): ReactNode` — supports paragraphs, `##` headings, `- ` bullet lists, and INLINE CODE SPANS `` ` `` → `<code>` elements. No HTML, no images, no links in v1 (YAGNI). Unknown constructs render as plain text.
  - `glossary.ts`: `extractCodeSpans(body: string): string[]` (ordered, verbatim contents of inline spans) and `findForbidden(text: string, denylist: string[]): string[]` (case-insensitive whole-word matches).
- [ ] **Step 1: Write the failing tests**

```ts
it('renders headings, bullets, paragraphs, and code spans', ...)
it('code spans survive verbatim and render as <code>', ...)
it('extractCodeSpans returns ordered span contents', ...)
it('findForbidden flags denylist words', ...)   // 'saklar' with denylist ['saklar'] → ['saklar']
```

- [ ] **Step 2: Run tests to verify they fail** — FAIL.

- [ ] **Step 3: Implement renderer + glossary helpers** (small, pure; renderer returns plain elements — no styling deps).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/paths src/ui tests
git commit -m "feat: markdown-lite renderer and glossary parity helpers

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 5: Starter CCNA path content (EN)

**Files:**
- Create: `content/en/paths/ccna-wire-route-secure.json`, 1–2 new labs under `content/en/labs/`, `tests/paths/content.test.ts`

**Interfaces:**
- Consumes: Task 2 schema, existing 3 labs (by id).
- Produces: the `ccna-wire-route-secure` path (title from the design: "Cisco CCNA: Wire It, Route It, Secure It", subtitle "Cisco · Associate"): 7 courses mirroring CCNA 200-301 domains (Network Fundamentals; Network Access; IP Connectivity; IP Services; Security Fundamentals; Automation & Programmability; Network Verification & Troubleshooting), **12–16 lessons total** — real multi-line prose (markdown-lite, guide tone) with inline code spans for every command/term, interleaved with lab lessons referencing the 3 existing labs + 1–2 NEW small labs (netlab/1, e.g. a DHCP-free "static routing basics" variant or "SSH-less switch hardening" — whatever fits the course needing hands-on; solutions live in tests only, per the P2 discipline).
- [ ] **Step 1: Write the failing tests**

```ts
it('starter path parses and references only existing labs', ...)
it('starter lab solutions pass under LabRunner', ...)   // canonical solutions for the new labs (pattern: P2 samples.test.ts)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Write the content** (this is authoring work: real lesson prose, not lorem; each lesson body ≥ 2 paragraphs; every command in code spans).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add content tests
git commit -m "feat: CCNA starter learning path with lessons and labs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 6: Indonesian translations + ID dictionary

**Files:**
- Create: `content/id/paths/ccna-wire-route-secure.json`, `content/id/labs/*.json`, `tests/content/glossary.test.ts`
- Modify: `src/i18n/index.ts` (register `id` dictionary + native names "English"/"Bahasa Indonesia" for the picker), create `src/i18n/id.ts`

**Interfaces:**
- Consumes: Task 4 glossary helpers; Task 5 content; existing `dictionaries`/`useLang` contract.
- Produces: full `id` translations of the starter path + labs (prose Indonesian; ALL code spans byte-identical to `en`; technical terms in prose kept English per the glossary rule); `id` UI dictionary (all existing `TKey`s translated); picker displays native names.

- [ ] **Step 1: Write the failing tests** (Review Focus 1)

```ts
it('code_spans_identical_across_locales', ...)       // for every lesson body + hint: extractCodeSpans(id) deep-equals extractCodeSpans(en)
it('id_content_has_no_forbidden_renderings', ...)    // denylist ['saklar','perute','bingkai','siaran'] absent from id content (whole-word)
it('id dictionary covers every TKey', ...)           // keyof typeof en ⊆ keyof typeof idDictionary
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Translate** (authoring work: natural Indonesian IT register — explanations translated, commands/terms kept English in code spans; the glossary rule is the whole point of this task).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add content src/i18n tests
git commit -m "feat: Indonesian translations with locked technical glossary

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 7: Path progress wiring

**Files:**
- Create: `src/ui/pathProgress.ts`, `tests/ui/pathProgress.test.ts`
- Modify: `src/ui/state/topologyStore.ts` (lab-pass → lesson completion hook) OR a thin `src/paths/completion.ts` wired where `labResults` update — PIN: `src/paths/completion.ts` exporting `onLabResults(results: ObjectiveResult[], bindings: LessonBinding[]): void` (pure-ish, calls `recordCompletion`), where `LessonBinding = { lessonId: string; pathId: string; labId: string }`.

**Interfaces:**
- Consumes: progress service (`recordCompletion(accountKey, scope, id, pathId?)`, `resetPath`, `loadProgress`), `LabRunner` results (`ObjectiveResult[]`).
- Produces (pinned):
  - `pathProgress.ts`: `selectLessonDone(map: ProgressMap, pathId: string, lessonIds: string[]): Record<string, boolean>`; `continueTarget(path: PathDoc, done: Record<string, boolean>): { courseId: string; lessonId: string } | null` (first incomplete in course order); `pathStats(path: PathDoc, done): { lessonsDone: number; lessonsTotal: number; percent: number }`.
  - `completion.ts`: `onLabResults` — when ALL objectives green for a bound lab → `recordCompletion(activeKey, 'lesson', lessonId, pathId)` + `recordCompletion(activeKey, 'lab', labId, null)`; idempotent (fires once per lab pass — the record API is first-write-wins).
- [ ] **Step 1: Write the failing tests**

```ts
it('lesson_completions_carry_path_id', ...)          // after onLabResults green → recordCompletion called with pathId (spy)
it('lab_pass_completes_referencing_lesson', ...)     // all-green → lesson + lab rows; partial → nothing
it('continueTarget returns first incomplete lesson in order', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `pathProgress.ts` + `completion.ts`** (pure logic; wiring into the Lab tab happens in Task 9).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/paths src/ui tests
git commit -m "feat: path progress selectors and lab-lesson completion

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 8: Paths list + path detail UI

**Files:**
- Create: `src/ui/PathsView.tsx`
- Modify: `src/ui/Shell.tsx` (fill the `paths` view placeholder), `src/i18n/index.ts` (+ `paths.*` keys)

**Interfaces:**
- Consumes: `loadPaths(activeLang)`, `pathProgress` selectors, `t()`, B1 tokens, `viewState` (navigate to lesson view).
- Produces: Paths list (cards: title, subtitle, progress bar/percent) → path detail per `docs/design/app-shell-v3.html`: hero block (title, subtitle, badges "N lessons / M courses / K hands-on labs"), description, "YOUR PROGRESS n / N lessons" + **Continue learning** button (→ `continueTarget`), "Up next: <next lesson title>", expandable course accordion with lesson rows (type icon, title, ✓ when done), and a **Reset progress** button → `resetPath(activeAccountKey, pathId, labIds)` (labIds = the path's lab-lesson lab ids) with a confirm step.

- [ ] **Step 1: Write the failing test** (pure parts)

```ts
it('path badges derive counts from PathDoc', ...)     // lessons/courses/lab-lesson counts helper
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement PathsView + Shell wiring** (composition per mockup; all strings `t()`; clicking a lesson row → LessonView).

- [ ] **Step 4: Run tests + build + manual check** — PowerShell + `npm run dev`: Paths tab lists the CCNA path; detail shows hero/progress/accordion in B1.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat: paths list and path detail views

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 9: Lesson view + lab handoff

**Files:**
- Create: `src/ui/LessonView.tsx`
- Modify: `src/ui/Shell.tsx` (lesson view slot), `src/ui/panels/LabPanel.tsx` (wire `onLabResults` when a lab is loaded via a lesson), `src/i18n/index.ts` (+ `lesson.*` keys)

**Interfaces:**
- Consumes: `renderMarkdownLite`, `pathProgress`/`completion`, `loadLab` (existing store), `getSampleLabs`/`getPath`.
- Produces: Lesson view — breadcrumb (path → course → lesson), `renderMarkdownLite(body)` reader, prev/next lesson buttons (course order), "Mark complete" button (text lessons → `recordCompletion('lesson', lessonId, pathId)`), and for lab lessons: "Open lab" → `loadLab(doc)` + switch to the `labs` view (existing Lab tab RUN view); when that lab's objectives go all-green (via `onLabResults`) the lesson completes and a "Lesson complete ✓" indicator appears. PIN: lab-lesson binding is passed when opening (the binding list lives in a small store slice or is recomputed from `getPath` on lab-load).

- [ ] **Step 1: Write the failing tests**

```ts
it('mark complete records the lesson with its pathId', ...)
it('open lab binds the lesson to lab results', ...)   // binding flows into onLabResults → lesson marked done when green
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement LessonView + LabPanel wiring** (the workspace stays mounted — xterm invariant preserved; navigation via existing viewState).

- [ ] **Step 4: Run tests + build + manual check** — open a text lesson, read, mark complete → progress bar moves; open a lab lesson → lab loads; pass it (load sample + solve or use a trivial lab) → lesson ✓.

- [ ] **Step 5: Commit**

```bash
git add src tests
git commit -m "feat: lesson view with markdown reader and lab handoff

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 10: Paths acceptance + docs

**Files:**
- Create: `tests/integration/paths-milestone.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing acceptance test**

```ts
it('accepts learning paths: open, study, complete, progress tracks', ...)
// 1) loadPaths('en') returns the CCNA path; parsePath-clean
// 2) simulate: text lesson Mark complete + lab lesson binding → onLabResults all-green → both lessons done
// 3) selectLessonDone/pathStats reflect it; continueTarget advances; resetPath clears and continueTarget restarts
// 4) language switch to 'id' → getPath('ccna-wire-route-secure','id') returns translated title/body with code spans intact (parity asserted on one lesson)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Update README** — "Current status": Learning Paths work (browse/progress/lessons/labs, EN+ID with locked glossary); "Next up": P3 (OSPF/STP/DHCP). Accuracy over marketing.

- [ ] **Step 4: Run full gate** — `npm run typecheck && npm test && npm run build` (PowerShell) all green.

- [ ] **Step 5: Commit**

```bash
git add tests/integration README.md
git commit -m "test: learning paths acceptance and docs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
