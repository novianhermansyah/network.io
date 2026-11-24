# P2: Usability Fixes + VLAN/Router-on-a-Stick + Guided Labs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the two user-reported usability fixes first (easy cabling via click-attach with snap/preview; IOS-style abbreviated CLI commands), then VLAN/trunk + router subinterfaces (router-on-a-stick), then the guided-lab system (netlab/1 JSON labs with instructions + auto-checked objectives + authoring/runner UI + sample CCNA-style labs).

**Architecture:** Stage A fixes the reported pains in the existing scene and CLI engine. Stage B extends the existing `Switch`/`Router` models and CLI with VLAN-aware forwarding and subinterfaces (the exact-name key seam left in P1). Stage C adds a new `src/lab/` layer: a validated lab schema, a read-only check engine over `SimHost`, a capture helper, and authoring/runner UI panels. The acceptance milestone is the design doc's success criterion authored as a real lab file: "two VLANs, inter-VLAN routing, PC-A must reach PC-B" — imported fresh and passed.

**Tech Stack:** Unchanged from P1 (TypeScript strict, Vite, React, three + @react-three/fiber + drei, zustand, @xterm/xterm, Vitest). No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-23-network-lab-platform-design.md` (§2 G2/G3, §7 "Lab authoring & format" + "Physical state in lab files", §8 mapping; P2 phase table). P1 baseline: `docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md` — its global constraints carry forward.

## Global Constraints

- `src/core/**` must never import DOM, React, or three; `src/lab/**` must stay DOM-free too (UI lives in `src/ui/**`).
- Determinism: identical request sequences produce identical snapshots (existing milestone asserts this; every task must keep it true).
- Baseline: the existing 88 tests must stay green (14 files). Before every commit: `npm run typecheck` and `npm test` pass — RUN ALL npm/vitest COMMANDS VIA POWERSHELL (the Bash tool shell breaks vitest on this dev box) — plus `npm run build` for UI tasks.
- Exact CLI error strings (pinned): unknown → `% Invalid input detected at '^' marker.` ; missing args → `% Incomplete command.` ; NEW this plan: ambiguous abbreviation → `% Ambiguous command: "<typed-input>"` (with the typed input in quotes).
- No new dependencies; every commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>` (conventional commits).
- All user-visible strings in English.
- Pinned lab-file facts: schema id `netlab/1`; JSON must stay git-diffable (no float coordinates; grid-snapped placement only).
- The check engine is READ-ONLY over the simulation: running checks must never mutate sim or store state.

## Review Focus

1. **VLAN isolation:** a frame sent in VLAN 10 must never emerge on a VLAN-20 access port (silent drop — no leak, no flood across VLANs). → Task 4 `test_vlan_isolation_no_cross_vlan_leak`.
2. **Trunk pruning:** a tagged frame whose VID is not in the trunk's allowed list must be dropped on egress; an untagged frame arriving on a trunk is treated as VLAN 1 (dropped unless 1 is allowed). → Task 4 `test_trunk_prunes_disallowed_vlan`.
3. **Subinterface key collision:** `Gi0/0.10` and `Gi0/0` are DIFFERENT interfaces that co-exist; configuring one must not shadow or clobber the other. → Task 6 `test_subinterface_and_physical_coexist`.
4. **Check engine read-only + idempotent:** running the same checks twice yields identical verdicts AND identical snapshots. → Task 9 `test_checks_are_readonly_and_idempotent`.
5. **Malformed lab files:** invalid schema/unknown check type/broken paths → clean `LabValidationError` with ALL problems listed; nothing partially loaded. → Task 8 `test_invalid_lab_rejected_cleanly`.

---

## File Structure

```
src/ui/scene/portPicking.ts      pure geometry: nearest-port resolution + snap radius (Stage A)
src/ui/scene/Scene.tsx           extended: click-attach mode, preview line, hover highlights (Stage A)
src/ui/state/topologyStore.ts    extended: pendingPort state for click-attach (Stage A)
src/core/cli/registry.ts         extended: prefix-abbreviated keyword matching + ambiguity (Stage A)
src/core/devices/switch.ts       extended: VLAN-aware ports + tagging/untagging (Stage B)
src/core/cli/switchCommands.ts   extended: switchport commands + show vlan (Stage B)
src/core/devices/router.ts       extended: subinterfaces (`${port}.${vlan}` keys, dot1Q) (Stage B)
src/core/cli/routerCommands.ts   extended: `interface Gi0/0.10`, `encapsulation dot1Q` (Stage B)
src/lab/schema.ts                netlab/1 types + validation + LabValidationError (Stage C)
src/lab/paths.ts                 check field-path grammar + evaluator over device state (Stage C)
src/lab/checks.ts                check engine: connectivity/config-match/state verdicts (Stage C)
src/lab/capture.ts               capturePredicate() — authoring helper (Stage C)
src/lab/runner.ts                LabRunner: load → init → apply initialConfig → evaluate → reset (Stage C)
src/lab/samples.ts               SAMPLE_LABS: parsed sample lab docs (Stage C)
tests/core/cli-abbrev.test.ts    abbreviation semantics (Stage A)
tests/core/vlan.test.ts          VLAN forwarding matrix (Stage B)
tests/core/subinterface.test.ts  router-on-a-stick (Stage B)
tests/lab/*.test.ts              schema/paths/checks/capture/runner/samples (Stage C)
labs/*.json                      sample labs incl. success-criterion inter-VLAN lab (Stage C)
src/ui/panels/LabPanel.tsx       runner UI: instructions, checklist, hints, passed banner (Stage C)
src/ui/panels/LabAuthorPanel.tsx authoring UI: title/desc/objectives/capture/export (Stage C)
src/ui/panels/LabFileButtons.tsx import/export wiring (Stage C)
docs/lab-authoring.md            contributor guide + field-path vocabulary (Stage C)
```

---

## Stage A — User-reported pain: cabling + CLI abbreviations

### Task 1: Click-to-attach cabling mode

**Files:**
- Modify: `src/ui/state/topologyStore.ts` (pendingPort state + actions), `src/ui/scene/Scene.tsx` (port click flow)
- Test: `tests/ui/topologyStore.test.ts`

**Interfaces:**
- Consumes: store `connect(a, b)`, guards (same-device / busy-port refusal), `defaultStore` named export.
- Produces (pinned for Task 2 + Task 12 panels):
  - `topologyStore` gains `pendingPort: EndpointRef | null`, `beginCable(a: EndpointRef): void`, `cancelCable(): void`, `completeCable(b: EndpointRef): void` (calls `connect(pendingPort, b)` then clears; no-op + clear when guards refuse).
  - Semantics PIN: `beginCable` on a busy port is refused (no state change); clicking the same port again calls `cancelCable`; `completeCable` on a refused pair clears pending anyway.
- Behavioral pins: Esc key and clicking empty floor call `cancelCable`; the second click MUST work without holding the mouse (this becomes the primary flow; the existing drag path keeps working).

- [ ] **Step 1: Write the failing tests**

```ts
it('click-attach: beginCable then completeCable connects and clears pendingPort', ...)
// beginCable({deviceId:'pc-a', port:'Eth0'}); completeCable({deviceId:'sw-1', port:'Gi0/1'})
// → 1 add-link request sent, pendingPort === null
it('click-attach: cancelCable clears without any request', ...)
it('click-attach: beginCable on a busy port is refused', ...)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/ui/topologyStore.test.ts` (PowerShell)
Expected: FAIL — `beginCable is not a function`

- [ ] **Step 3: Implement the store additions + Scene click flow**

Store: three actions exactly as pinned. Scene: port `onClick` → `pendingPort` null ? `beginCable` : `completeCable`; floor click / Escape → `cancelCable`. During pending state render a thin preview line from the source port to the cursor (Task 2 polishes visuals; a plain line is enough here).

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test` (PowerShell) → PASS (88 baseline + 3 new). Then `npm run build` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui tests/ui/topologyStore.test.ts
git commit -m "feat: click-to-attach cabling mode

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: Port picking — snap, bigger targets, live feedback

**Files:**
- Create: `src/ui/scene/portPicking.ts`
- Modify: `src/ui/scene/Scene.tsx`, `src/ui/scene/DeviceMesh.tsx` (hitbox size), `src/ui/scene/PortMarker.tsx` (highlight colors)
- Test: `tests/ui/portPicking.test.ts`

**Interfaces:**
- Consumes: `portWorldPosition(device, portIndex)` (exported from `DeviceMesh.tsx` in P1).
- Produces: `portPicking.ts` exports `pickNearestPort(pointerWorld: [number, number, number], ports: { ref: EndpointRef; pos: [number, number, number] }[], radius = 0.35): EndpointRef | null` (nearest port within `radius`, else null), `isConnectable(a: EndpointRef, b: EndpointRef, busyPorts: Set<string>): boolean` (false for same-device or busy — mirrors the store guards), and `SNAP_RADIUS = 0.35`.

- [ ] **Step 1: Write the failing tests**

```ts
it('pickNearestPort snaps to the nearest port inside radius', ...)   // ports at [0,0,0] and [1,0,0]; pointer [0.2,0,0] → port A
it('returns null when nothing is within radius', ...)                // pointer [5,0,0] → null
it('prefers the nearest when two ports are in range', ...)
it('isConnectable mirrors the store guards', ...)                    // same device → false; busy port → false; else true
```

- [ ] **Step 2: Run test to verify it fails** — FAIL, module missing.

- [ ] **Step 3: Implement picking + scene feedback**

Enlarged invisible pick volumes around ports (raycast target ~0.25 world units; visual plates unchanged). Hover/preview feedback: hovered port and every VALID completion target highlight green during a pending cable; invalid targets stay dim. Release/click within `SNAP_RADIUS` resolves via `pickNearestPort` in world space (this is the direct fix for "susah connect ke perangkat").

- [ ] **Step 4: Run tests + build + manual checklist**

Run: `npm test` (PowerShell) + `npm run build` → PASS. Manual (`npm run dev`): cable PC→switch and switch→router by CLICK-click (no dragging) and by dragging with sloppy release — both connect; wrong-device and busy-port targets visibly dim; Esc cancels.

- [ ] **Step 5: Commit**

```bash
git add src/ui tests/ui/portPicking.test.ts
git commit -m "feat: snap-based port picking with live cable feedback

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 3: IOS-style abbreviated CLI commands

**Files:**
- Modify: `src/core/cli/registry.ts`, `src/core/cli/engine.ts` (ambiguous error)
- Test: `tests/core/cli-abbrev.test.ts`

**Interfaces:**
- Consumes: P1 `CommandRegistry.match(mode, tokens) → {def,args} | 'incomplete' | 'nomatch'` and `CliEngine.exec`.
- Produces (pinned):
  - `match` gains abbreviation semantics: LITERAL keyword tokens match case-insensitively as unambiguous prefixes (`en` → `enable`, `conf t` → `configure terminal`, `sh` → `show` where unique). Parameter tokens (`<ip>`, `<name>`) match EXACTLY except case-insensitively (so `int gi0/0` finds port `Gi0/0`).
  - Return union EXTENDS: `{def, args} | 'incomplete' | 'nomatch' | { ambiguous: string }` where `ambiguous` is the typed input; the engine renders it as the pinned `% Ambiguous command: "<typed-input>"`.
  - Ambiguity rule: if ≥2 command defs in the current mode match the typed tokens under prefix rules → ambiguous (even if one is an exact full match? PIN: exact full match WINS over prefix matches; ambiguous only when no exact winner and ≥2 prefix candidates).

- [ ] **Step 1: Write the failing tests**

```ts
it('abbreviates unique keywords: en, conf t, sh ip route', ...)      // router CLI: 'en' → 'R1#'; 'conf t' → config; 'sh ip route' prints routes
it('parameter names match case-insensitively: int gi0/0', ...)        // interface gi0/0 enters config-if for Gi0/0
it('ambiguous abbreviation reports the pinned error', ...)            // config-if: 'sh' matches show+shutdown → '% Ambiguous command: "sh"'
it('exact match wins over prefix candidates', ...)                    // 'show' in config-if runs show, not ambiguous
it('no shut abbreviates to no shutdown', ...)
it('all P1 CLI suites stay green unchanged', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL (`match` has no prefix behavior).

- [ ] **Step 3: Implement prefix matching in `registry.ts` + the ambiguous string in `engine.ts`.** Matching algorithm: candidate = a def whose every literal token is a case-insensitive prefix of the typed token (or equal) and whose params capture; exact-literal-everywhere beats prefix-anywhere; ties beyond that → ambiguous. Keep `'incomplete'` precedence when tokens are too few for any def.

- [ ] **Step 4: Run tests to verify they pass** — `npm test` (PowerShell): new suite + all baseline green.

- [ ] **Step 5: Commit**

```bash
git add src/core/cli/registry.ts src/core/cli/engine.ts tests/core/cli-abbrev.test.ts
git commit -m "feat: IOS-style abbreviated CLI commands with ambiguity detection

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Stage B — VLAN, trunk, router-on-a-stick

### Task 4: VLAN-aware switch model

**Files:**
- Modify: `src/core/devices/switch.ts`
- Test: `tests/core/vlan.test.ts`

**Interfaces:**
- Consumes: P1 `Switch` forwarding (learn/flood/age, admin-down gating).
- Produces (pinned — Tasks 5/8/11 consume these):
  - `Switch.setPortMode(port: PortId, mode: 'access' | 'trunk'): void`
  - `Switch.setAccessVlan(port: PortId, vlan: number): void`
  - `Switch.setTrunkAllowed(port: PortId, vlans: number[] | null): void` (`null` = ALL)
  - `SwitchState` EXTENDS to `{ kind: 'switch'; hostname: string; macTable: { mac: Mac; port: PortId; vlan: number; expiresAt: number }[]; interfaces: { port: PortId; mode: 'access' | 'trunk'; accessVlan: number; allowedVlans: number[] | null }[] }` (P1's byte-exact pin is superseded by THIS plan; defaults `mode:'access'`, `accessVlan:1`, `allowedVlans:[1]`). NOTE: the array is named `interfaces` (not `ports`) so the lab-check path grammar is uniform across devices: `interfaces[<port>]` addresses the entry whose `port` field matches — for switches AND routers alike.
  - Frame rules (pinned): INGRESS on ACCESS — untagged frame treated as the port's `accessVlan`, tagged frame dropped; INGRESS on TRUNK — untagged frame treated as VLAN 1 (dropped unless 1 allowed), tagged keeps its VID (dropped if not allowed). EGRESS on ACCESS — vlan ≠ accessVlan → silent drop; vlan == accessVlan → sent UNTAGGED (`vlan: null`). EGRESS on TRUNK — sent TAGGED with VID (dropped if not allowed). Learning/flooding operate PER VLAN (flood only to ports carrying that VLAN). Hop bound behavior unchanged.

- [ ] **Step 1: Write the failing tests**

```ts
it('vlan_isolation_no_cross_vlan_leak', ...)     // Review Focus 1: PC-A(v10)—SW—PC-B(v20), same switch; A's broadcast reaches ONLY v10 ports (B gets nothing)
it('trunk_prunes_disallowed_vlan', ...)          // Review Focus 2: tagged v30 onto trunk allowing [10,20] → dropped; allowing [10,20,30] → delivered
it('access egress untags and trunk egress tags', ...)
it('default vlan 1 preserves all P1 behavior', ...)  // the 88 baseline stay green untouched
```

- [ ] **Step 2: Run test to verify it fails** — FAIL, methods missing.

- [ ] **Step 3: Implement VLAN state + forwarding matrix in `switch.ts`** (exactly the rules above; `macTable` keyed by (vlan, mac)).

- [ ] **Step 4: Run tests to verify they pass** — `npm test` (PowerShell): vlan + 88 baseline PASS.

- [ ] **Step 5: Commit**

```bash
git add src/core/devices/switch.ts tests/core/vlan.test.ts
git commit -m "feat: VLAN-aware switch forwarding with trunk pruning

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 5: VLAN CLI commands

**Files:**
- Modify: `src/core/cli/switchCommands.ts`
- Test: `tests/core/vlan.test.ts` (CLI section)

**Interfaces:**
- Consumes: Task 4 methods; P1 `CommandDef` registry + `makeSwitchCli`; Task 3 abbreviation (works automatically through the registry).
- Produces: `switchport mode access|trunk`, `switchport access vlan <id>` (valid 1..4094), `switchport trunk allowed vlan <ids>` where `<ids>` = comma list `10,20` or `all` (`all` stores `null` = ALL), `show vlan`, `show interfaces` extended with mode/vlan columns. Show commands `modes: ["user","privileged"]`; switchport family in `config-if`.

- [ ] **Step 1: Write the failing tests**

```ts
it('configures access and trunk via CLI and shows vlan table', ...)
// ladder → interface Gi0/1 → switchport mode access → switchport access vlan 10 → end → 'show vlan' contains '10'
it('switchport trunk allowed vlan 10,20 parses the list; all stores ALL', ...)
it('rejects bad vlan ids with the pinned error', ...)   // switchport access vlan 5000 → '% Invalid input detected at '^' marker.'
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement the commands** (validate ranges; parse comma lists; `all` → `null`).

- [ ] **Step 4: Run tests to verify they pass** — `npm test` (PowerShell) all green.

- [ ] **Step 5: Commit**

```bash
git add src/core/cli/switchCommands.ts tests/core/vlan.test.ts
git commit -m "feat: switchport VLAN configuration CLI

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 6: Router subinterfaces (router-on-a-stick)

**Files:**
- Modify: `src/core/devices/router.ts`, `src/core/cli/routerCommands.ts`
- Test: `tests/core/subinterface.test.ts`

**Interfaces:**
- Consumes: P1 `Router` (exact-name interface map — this task EXTENDS the key space to `${port}.${vlan}`), `ArpAgent`, `Rib`.
- Produces:
  - `Router.setSubinterface(port: PortId, vlan: number, cfg: { ip?: Ipv4; mask?: Ipv4; up?: boolean }): void` — interface keyed `Gi0/0.10`; `encapsulation dot1Q <vlan>` validates against the key's own vlan part (mismatch → pinned nomatch error at the CLI).
  - Forwarding rules (pinned): a frame arriving on physical `Gi0/0` tagged VID 10 is delivered to subinterface `Gi0/0.10`'s L3 processing; a packet routed OUT via `Gi0/0.10` leaves TAGGED VID 10. Physical `Gi0/0` config and `Gi0/0.10` co-exist independently (Review Focus 3).
  - `RouterState.interfaces` rows gain `encapVlan: number | null` (null for physical interfaces) — Tasks 8/9 consume it in check paths.

- [ ] **Step 1: Write the failing tests**

```ts
it('subinterface_and_physical_coexist', ...)   // Review Focus 3: config Gi0/0 ip AND Gi0/0.10 ip; neither clobbers the other; each serves its own subnet
it('routes between two VLANs via router-on-a-stick', ...)   // PC-A(v10)—SW—Gi0/0.10 R Gi0/0.20—SW—PC-B(v20); ping 5/5
it('encapsulation vlan mismatch rejected', ...)             // interface Gi0/0.10 → encapsulation dot1Q 20 → pinned nomatch error
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement subinterface handling** (exact-string key lookup; tagged ingress maps to the matching subinterface; tagged egress on subinterface exit; `show ip route`/`show interfaces` list `Gi0/0.10` rows).

- [ ] **Step 4: Run tests to verify they pass** — `npm test` (PowerShell) all green.

- [ ] **Step 5: Commit**

```bash
git add src/core/devices/router.ts src/core/cli/routerCommands.ts tests/core/subinterface.test.ts
git commit -m "feat: router subinterfaces with dot1Q encapsulation

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 7: Inter-VLAN CLI milestone (success criterion, sandbox level)

**Files:**
- Test: `tests/integration/inter-vlan-milestone.test.ts`

**Interfaces:**
- Consumes: Tasks 4–6 via `SimHost` (the P1 milestone test is the pattern).

- [ ] **Step 1: Write the failing test**

```ts
it('accepts the success criterion: two VLANs, inter-VLAN routing, PC-A reaches PC-B', ...)
// PIN topology (one init): PC-A — SW1 — R1 — SW2 — PC-B.
// SW1: port-to-PC-A = access vlan 10; port-to-R1 = trunk allowed [10,20].
// SW2: port-to-PC-B = access vlan 20; port-to-R1 = trunk allowed [10,20].
// R1: Gi0/0.10 = 10.0.10.1/24 (encap 10), Gi0/0.20 = 10.0.20.1/24 (encap 20).
// PC-A = 10.0.10.10 gw 10.0.10.1; PC-B = 10.0.20.10 gw 10.0.20.1.
// ALL configuration via cli (full mode ladder). CLI ping PC-A → PC-B asserts the exact pinned 5/5 output.
```

- [ ] **Step 2: Run test to verify it fails** — FAIL (or partially).

- [ ] **Step 3: Fix any wiring gaps it exposes (do NOT weaken assertions).**

- [ ] **Step 4: Run full gate** — `npm run typecheck && npm test && npm run build` (PowerShell) all green.

- [ ] **Step 5: Commit**

```bash
git add tests/integration/inter-vlan-milestone.test.ts
git commit -m "test: inter-VLAN success-criterion milestone

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

## Stage C — Guided lab system

### Task 8: netlab/1 schema + validation

**Files:**
- Create: `src/lab/schema.ts`, `tests/lab/schema.test.ts`

**Interfaces:**
- Consumes: `DeviceSpec`/`EndpointRef` (P1 protocol types), device states (Tasks 4/6 extend them).
- Produces (pinned — the community asset; freeze after this plan):
  ```ts
  export interface LabDoc {
    schema: 'netlab/1';
    meta: { title: string; author?: string; difficulty?: 1|2|3|4|5; tags?: string[] };
    topology: { devices: { id: string; kind: DeviceKind; cell: [number, number]; rot?: 0|90|180|270 }[]; links: { a: EndpointRef; b: EndpointRef }[] };
    initialConfig?: Record<string, string[]>;           // deviceId → CLI lines
    objectives: LabObjective[];                          // ordered
    hints?: { for: string; text: string }[];
  }
  export interface LabObjective {
    id: string; title: string; text: string;             // `text` = guide instruction (multi-line)
    check: LabCheck;
  }
  export type LabCheck =
    | { type: 'connectivity'; from: string; to: string; proto?: 'icmp' }   // proto reserved; only 'icmp' accepted
    | { type: 'config-match'; device: string; path: string; op: 'eq'|'contains'|'matches'|'exists'|'gte'; value?: unknown }
    | { type: 'state'; device: string; path: string; op: 'eq'|'contains'|'matches'|'exists'|'gte'; value?: unknown };
  export class LabValidationError extends Error { constructor(public errors: string[]) }
  export function parseLab(json: unknown): LabDoc;       // throws LabValidationError with ALL problems listed
  ```
- Check path grammar (pinned — implemented in Task 9's `paths.ts`): dot paths over the device's `getState()` JSON with bracket keys addressing `interfaces[]` entries by their `port` field (works for switch and router alike): `hostname`, `interfaces[Gi0/1].mode`, `interfaces[Gi0/1].accessVlan`, `interfaces[Gi0/0.10].ip`, `interfaces[Gi0/0.10].encapVlan`, `interfaces[Gi0/0.10].up`, `routes` (with `contains`), `macTable` (with `contains`), `arp` (with `contains`). `config-match` vs `state` differ only in intent (config fields vs derived tables) — both evaluate against `getState()`; STRUCTURED predicates, never CLI text.

- [ ] **Step 1: Write the failing tests**

```ts
it('parses a minimal valid lab', ...)                   // meta + 2 devices + 1 link + 1 connectivity objective
it('invalid_lab_rejected_cleanly', ...)                 // Review Focus 5: bad schema id + unknown check type + missing objective text + proto:'tcp' → LabValidationError listing ALL four, nothing partial
it('objective text is required and preserved verbatim', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `schema.ts`** (pure validation, no engine imports).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/lab/schema.ts tests/lab/schema.test.ts
git commit -m "feat: netlab/1 lab schema with validation

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 9: Check engine (paths + connectivity + config/state predicates)

**Files:**
- Create: `src/lab/paths.ts`, `src/lab/checks.ts`, `tests/lab/checks.test.ts`

**Interfaces:**
- Consumes: `SimHost` + `WorkerResponse` (P1), `SimSnapshot` (P1), Task 8 `LabCheck`/`LabObjective`.
- Produces:
  - `paths.ts`: `evalPath(state: unknown, path: string): { found: boolean; value: unknown }` (bracket/dot grammar from Task 8; unknown path → found:false).
  - `checks.ts`: `evaluateCheck(host: SimHost, check: LabCheck): CheckResult` with `CheckResult = { pass: boolean; detail: string }`, and `evaluateLab(host: SimHost, objectives: LabObjective[]): ObjectiveResult[]` with `ObjectiveResult = { id: string; title: string; text: string; result: CheckResult }`.
  - Connectivity semantics (pinned): run `cli` on the `from` device: `ping <ip>` where `<ip>` = the `to` device's current `state.ip` from the snapshot; PASS iff `cliOutput` contains `Success rate is 100 percent`. (Device ids, not IPs — the runner resolves at check time.)

- [ ] **Step 1: Write the failing tests**

```ts
it('config-match and state predicates evaluate over getState()', ...)   // incl. interfaces[Gi0/1].accessVlan eq 10
it('connectivity passes on a wired pair and fails on a broken link', ...)
it('checks_are_readonly_and_idempotent', ...)   // Review Focus 4: evaluateLab twice → identical verdicts AND identical snapshot JSON
it('unknown path yields fail with helpful detail', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `paths.ts` + `checks.ts`** (connectivity via the CLI path so attribution stays safe; zero state mutation).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/lab/paths.ts src/lab/checks.ts tests/lab/checks.test.ts
git commit -m "feat: lab check engine with structured predicates

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 10: Capture action

**Files:**
- Create: `src/lab/capture.ts`, `tests/lab/capture.test.ts`

**Interfaces:**
- Consumes: Task 9 `evalPath`, Task 8 `LabCheck`.
- Produces: `capturePredicate(state: unknown, path: string, device: string): LabCheck` — `{ type: 'config-match', device, path, op: 'eq', value: <current value> }`, or `op: 'exists'` (no value) when the leaf is missing. Also `suggestPaths(state: unknown): string[]` — sorted unique leaf paths (capped at 200) for the author UI picker.

- [ ] **Step 1: Write the failing tests**

```ts
it('captures current value as an eq predicate', ...)      // accessVlan 10 → {op:'eq', value:10}
it('captures missing leaf as an exists predicate', ...)
it('suggestPaths lists bracket-keyed interface paths', ...) // includes 'interfaces[Gi0/1].accessVlan'
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `capture.ts`.**

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/lab/capture.ts tests/lab/capture.test.ts
git commit -m "feat: predicate capture helper for lab authoring

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 11: LabRunner core

**Files:**
- Create: `src/lab/runner.ts`, `tests/lab/runner.test.ts`

**Interfaces:**
- Consumes: Task 8 `LabDoc`, Task 9 `evaluateLab`, P1 `SimHost` + protocol.
- Produces: `class LabRunner { constructor(doc: LabDoc); start(host: SimHost): void` (sends `init` with the lab topology, then applies `initialConfig` device-by-device as `cli` lines in given order — a non-empty error output records a config error for that device); `refresh(host: SimHost): ObjectiveResult[]` (re-evaluates all objectives — the checklist's live state; READ-ONLY per Review Focus 4); `reset(host: SimHost): void` (re-runs `start`: fresh engine state); `get info(): { title: string; objectives: { id: string; title: string; text: string }[]; hints: { for: string; text: string }[] }`.

- [ ] **Step 1: Write the failing tests**

```ts
it('start applies topology and initialConfig via cli', ...)        // 2 PCs + link + ip lines → snapshot shows IPs
it('refresh re-evaluates objectives without mutating state', ...)  // two refresh calls → identical results + identical snapshot
it('reset restores the lab to its initial state', ...)             // break connectivity (remove-link) → reset → ping passes again
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Implement `runner.ts`** (thin orchestrator; no state beyond doc + last results).

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add src/lab/runner.ts tests/lab/runner.test.ts
git commit -m "feat: LabRunner orchestration

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 12: Lab runner + authoring UI

**Files:**
- Create: `src/ui/panels/LabPanel.tsx`, `src/ui/panels/LabAuthorPanel.tsx`, `src/ui/panels/LabFileButtons.tsx`
- Modify: `src/ui/App.tsx` (panel tabs: existing panels + Lab tab), `src/ui/state/topologyStore.ts` (lab slice)

**Interfaces:**
- Consumes: Tasks 8–11, P1 `defaultStore` + `SimClient`, Task 1 store additions.
- Produces: store lab slice `labDoc: LabDoc | null`, `labResults: ObjectiveResult[]`, `loadLab(doc: LabDoc): void`, `refreshLab(): Promise<void>`, `resetLab(): Promise<void>` (thin wrappers over a `LabRunner` bound to the store's client). Lab tab: (a) RUN view — ordered objective instructions (`text`), checklist rows (live green/red; refresh on every store response + on demand), hints per failing objective on click, "Lab passed" banner when all green, Reset lab button; (b) AUTHOR view — title/description fields, objective builder (title + instruction text + capture from selected device via `suggestPaths` picker + manual path entry), "Export lab JSON" download, "Import lab JSON" file input (`parseLab` errors shown verbatim in a red box).

- [ ] **Step 1: Write the failing tests** (store lab slice):

```ts
it('loadLab stores the doc and refreshLab returns per-objective results', ...)
it('resetLab re-inits and clears results', ...)
```

- [ ] **Step 2: Run tests to verify they fail** — FAIL.

- [ ] **Step 3: Implement the store slice + the three panels** (layout/detail builder's call; strings English).

- [ ] **Step 4: Run tests + build + manual checklist** — PowerShell. Manual: import an inline fixture lab; read instructions + checklist; complete an objective in the sandbox → it turns green; Reset works; export round-trips through import; capture produces a working predicate.

- [ ] **Step 5: Commit**

```bash
git add src/ui tests/ui
git commit -m "feat: lab runner and authoring UI

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 13: Sample labs

**Files:**
- Create: `labs/success-criterion-inter-vlan.json`, `labs/vlan-basics.json`, `labs/static-routing.json`, `src/lab/samples.ts`, `tests/lab/samples.test.ts`

**Interfaces:**
- Consumes: Task 8 schema, Task 11 runner, Tasks 4–6 networking.
- Produces: `SAMPLE_LABS: LabDoc[]` in `src/lab/samples.ts` (each through `parseLab` at module load). Contents pinned:
  1. `success-criterion-inter-vlan` — two VLANs + router-on-a-stick + PC-A→PC-B (Task 7's topology as a lab); objectives: (i) guide text to cable + configure, (ii) `connectivity` PC-A→PC-B, (iii) `config-match` `interfaces[Gi0/0.10].encapVlan` eq 10, (iv) `state` `interfaces[Gi0/0.10].up` eq true. difficulty 3, tags `['vlan','inter-vlan']`.
  2. `vlan-basics` — 2 PCs + switch, same-VLAN ping + `config-match` on `interfaces[Gi0/x].accessVlan`. difficulty 1.
  3. `static-routing` — PC1—R1—R2—PC2 with `ip route` objectives (`config-match` on `routes` contains). difficulty 2.
  All three carry real multi-line instruction `text` (guide tone, English).

- [ ] **Step 1: Write the failing tests**

```ts
it('all sample labs parse cleanly', ...)
it('success-criterion lab passes under LabRunner', ...)   // start → apply the canonical solution CLI lines → refresh → all green
it('vlan-basics and static-routing labs pass under LabRunner', ...)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Write the lab JSONs + `samples.ts`.**

- [ ] **Step 4: Run tests to verify they pass.**

- [ ] **Step 5: Commit**

```bash
git add labs src/lab/samples.ts tests/lab/samples.test.ts
git commit -m "feat: sample CCNA-style guided labs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 14: Authoring docs + P2 acceptance + README

**Files:**
- Create: `docs/lab-authoring.md`, `tests/integration/p2-milestone.test.ts`
- Modify: `README.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Write the failing P2 acceptance test**

```ts
it('accepts P2: import the success-criterion lab fresh and pass it', ...)
// NEW SimHost → parseLab(fresh copy of the sample JSON) → LabRunner.start → apply the canonical solution
// CLI lines → refresh → every objective green; then omit one solution line → the connectivity objective is red
// until the line is applied (verdicts track reality)
```

- [ ] **Step 2: Run test to verify it fails** — FAIL.

- [ ] **Step 3: Write `docs/lab-authoring.md`** — authoring workflow (author view + hand-editing JSON), the FULL field-path vocabulary table (every Task 8 grammar path with an example), the three check types with examples, export/import workflow, and the `netlab/1` compatibility promise (check paths stable; add-only evolution). Update `README.md` "Current status": guided labs + VLAN + abbreviated CLI now work; P3 next (OSPF/STP/DHCP) — accuracy over marketing.

- [ ] **Step 4: Run full gate** — `npm run typecheck && npm test && npm run build` (PowerShell) all green.

- [ ] **Step 5: Commit**

```bash
git add docs README.md tests/integration/p2-milestone.test.ts
git commit -m "test: P2 acceptance and lab authoring docs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
