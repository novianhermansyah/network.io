# Network.io Sandbox Engine (P0+P1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser-based network sandbox where the user can place PC/switch/router devices, cable them in 3D, configure them through an IOS-like CLI, and ping end to end (including static routing across two routers).

**Architecture:** A pure-TypeScript discrete-event simulation core (no DOM) runs in a Web Worker. Devices are `DeviceModel` implementations exchanging typed PDUs over `Link`s with latency. An IOS-like `CliEngine` drives configuration through a table-driven command registry. A thin React + @react-three/fiber UI mirrors engine snapshots from the worker, renders a grid-snapped 3D workspace, and hosts an xterm CLI console per selected device.

**Tech Stack:** TypeScript (strict), Vite, React, three + @react-three/fiber + drei, zustand, @xterm/xterm + @xterm/addon-fit, Vitest (node environment for core), npm. No backend. Toolchain enablers (amendment 2026-11-23, mandated by the scaffold steps): @vitejs/plugin-react, @types/react, @types/react-dom.

**Spec:** `docs/superpowers/specs/2026-11-23-network-lab-platform-design.md` — this plan implements phases P0–P1. Phase P2 (VLAN/trunk/router-on-a-stick, lab authoring, checks, export) is a separate later plan; where this plan touches those seams (frame `vlan` field, interface naming), it leaves them in place but unused.

## Global Constraints

- `src/core/**` must never import DOM, React, or three — it runs in vitest node env and inside a Web Worker.
- Deterministic simulation: identical request sequences produce identical snapshots (Task 13 asserts this).
- All user-visible strings (CLI prompts, errors, UI labels) are English.
- Exact CLI error strings, pinned by tests: unknown command → `% Invalid input detected at '^' marker.` ; missing arguments → `% Incomplete command.`
- Dependencies limited to the Tech Stack list; adding one requires updating this plan first.
- Conventional commits (`feat:`, `test:`, `chore:`, `docs:`, `chore:`), one commit per task minimum; every commit message ends with `Co-Authored-By: Claude Code <noreply@anthropic.com>`.
- Before every commit: `npm run typecheck` and `npm test` pass.
- Node LTS + npm on Windows 10; commands below are run from the repo root.

## Review Focus

These are failure modes the spec implies that a happy-path test suite would miss, most likely first. Each line names the test that pins it inside the task that owns the code.

1. **Bridge loop without STP (STP is P3).** A topology with two switches cross-linked twice turns one broadcast into an infinite flood and would hang the engine. Expected: the sim stays responsive and the frame is dropped with a log entry. → Task 6 `test_broadcast_loop_terminates_via_hop_bound` (+ Task 3 drain guard).
2. **MAC relearning after a device moves ports.** Unplugging PC-A from Gi0/1 and reconnecting it on Gi0/2 must not black-hole traffic until restart. Expected: traffic resumes after the table relearns. → Task 6 `test_mac_relearn_after_device_moves`.
3. **Flooding rules.** Unknown-unicast and broadcast (dst `ff:ff:ff:ff:ff:ff`) frames must flood all ports in scope EXCEPT the ingress port — echoing back to ingress causes duplicate delivery to end hosts. → Task 6 `test_unknown_unicast_and_broadcast_flood_excluding_ingress`.
4. **CLI mode-stack resilience.** Garbage input (`interface NoSuchPort`, `exit` from user mode, stray tokens) must leave the session fully usable and print the exact pinned error strings — never throw into the worker. → Task 8 `test_cli_error_recovery_keeps_mode_stack_sane`.
5. **Determinism.** Two fresh hosts fed the identical request sequence must produce identical snapshots (same logs, same tables). → Task 13 `test_identical_runs_produce_identical_snapshots`.

---

## File Structure

```
package.json / tsconfig.json / vite.config.ts / vitest.config.ts   toolchain (Task 1)
src/core/types.ts                 Mac, Ipv4, Ipv4Prefix, VlanId, PortId, EndpointRef, DeviceKind
src/core/frame.ts                 PDU unions: EthernetFrame, ArpPacket, Ipv4Packet, IcmpEcho
src/core/events.ts                EventQueue (deterministic time-ordered queue)
src/core/device.ts                DeviceModel, DeviceContext, PortInfo
src/core/engine.ts                SimulationEngine: registry of devices/links, clock, advance/drain
src/core/link.ts                  Link: latency, up/down, deliver() with hop bound
src/core/net/arp.ts               ArpAgent shared by PC and router
src/core/devices/pc.ts            Pc: IP config, ARP cache use, ICMP echo, PingJob
src/core/devices/switch.ts        Switch: MAC learning/flooding/aging, hop-safe forwarding
src/core/devices/router.ts        Router: interfaces, RIB lookup, TTL, forwarding
src/core/net/rib.ts               Rib: connected + static routes, longest-prefix match
src/core/cli/registry.ts          CommandDef, CommandContext, pattern matching
src/core/cli/engine.ts            CliEngine: mode stack, prompts, exec(), IOS built-ins (enable/configure terminal/exit/end/hostname)
src/core/cli/pcCommands.ts        pcCommands(pc): PC-level commands
src/core/cli/switchCommands.ts    switchCommands(sw): show mac-address-table etc.
src/core/cli/routerCommands.ts    routerCommands(r): interface config, ip route, show ip route
src/core/snapshot.ts              SimSnapshot + snapshot(engine)
src/core/worker/protocol.ts       WorkerRequest / WorkerResponse unions
src/core/worker/host.ts           SimHost.handle(req): WorkerResponse (all logic, node-testable)
src/core/worker/factory.ts        createDevice(spec: DeviceSpec): DeviceModel
src/core/worker/sim.worker.ts     thin onmessage glue around SimHost
src/ui/main.tsx                   React entry
src/ui/App.tsx                    layout: toolbar, 3D canvas, side panels
src/ui/state/topologyStore.ts     zustand: devices, cells, selection, wiring actions
src/ui/state/workerClient.ts      promise wrapper over worker (injectable host for tests)
src/ui/scene/Scene.tsx            r3f Canvas + controls
src/ui/scene/FloorGrid.tsx        grid floor
src/ui/scene/DeviceMesh.tsx       chassis box + port markers
src/ui/scene/PortMarker.tsx       draggable port hitbox + hover tooltip
src/ui/scene/CableMesh.tsx        cable curve between two ports
src/ui/panels/lineBuffer.ts       pure line-splitting helper for the console input buffer
src/ui/panels/CliConsole.tsx      xterm bound to selected device
src/ui/panels/DevicePanel.tsx     selected-device info + ping shortcut
src/ui/panels/LogPanel.tsx        engine log tail
tests/core/*.test.ts              one file per source module as listed per task
tests/ui/topologyStore.test.ts    store + workerClient tests
tests/integration/p1-milestone.test.ts   end-to-end acceptance (Task 13)
README.md                         quickstart + status
docs/divergences.md               documented deviations from real IOS
```

---

### Task 1: Repo scaffold and toolchain

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `.gitignore`, `src/ui/main.tsx`, `src/ui/App.tsx`, `README.md`

**Interfaces:**
- Consumes: nothing.
- Produces: npm scripts `dev`, `build`, `test`, `test:watch`, `typecheck` — every later task runs these exact names.

- [ ] **Step 1: Initialize git and the npm package**

`git init` in the repo root, then create `package.json` with `"type": "module"` and exactly these scripts:
`"dev": "vite"`, `"build": "tsc --noEmit && vite build"`, `"test": "vitest run"`, `"test:watch": "vitest"`, `"typecheck": "tsc --noEmit"`. Add the Tech Stack dependencies (latest stable; record exact versions in `package.json` at install time). Run `npm install`.

- [ ] **Step 2: Write configs**

`tsconfig.json`: `strict: true`, `module: "ESNext"`, `moduleResolution: "bundler"`, `target: "ES2022"`, `jsx: "react-jsx"`, `types: ["vite/client"]`. `vitest.config.ts`: `environment: "node"`, `include: ["tests/**/*.test.ts"]`. `vite.config.ts`: react plugin. `.gitignore`: `node_modules`, `dist`.

- [ ] **Step 3: Write the minimal app**

`src/ui/App.tsx` renders `<h1>Network.io</h1>`; `src/ui/main.tsx` mounts it with `createRoot`. `README.md`: one paragraph (what this is, link to the design doc).

- [ ] **Step 4: Verify toolchain**

Run: `npm run typecheck && npm test && npm run build`
Expected: typecheck clean, vitest exits 0 with "no tests" (or 0 tests), vite build succeeds.

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "chore: scaffold Vite + React + TypeScript + Vitest toolchain

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 2: EventQueue

**Files:**
- Create: `src/core/events.ts`, `tests/core/events.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `class EventQueue { schedule(time: number, run: () => void): void; next(): { time: number; run: () => void } | undefined; get nextTime(): number | undefined; get size(): number }` — ordering is by `time` ascending, ties broken by insertion order.

- [ ] **Step 1: Write the failing test**

```ts
it('runs events in (time, insertion) order', () => {
  const q = new EventQueue(); const order: string[] = [];
  q.schedule(10, () => order.push('b'));
  q.schedule(5, () => order.push('a'));
  q.schedule(10, () => order.push('c'));
  let e; while ((e = q.next())) e.run();
  expect(order).toEqual(['a', 'b', 'c']);
});
it('exposes the next event time without popping', () => {
  const q = new EventQueue(); q.schedule(7, () => {});
  expect(q.nextTime).toBe(7); expect(q.size).toBe(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/core/events.test.ts`
Expected: FAIL — `EventQueue is not defined`

- [ ] **Step 3: Implement `EventQueue` in `src/core/events.ts`**

Use an array of `{time, seq, run}` sorted on insert with `seq` as tiebreak (binary search or sort-on-insert; either is fine at this scale).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/core/events.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/events.ts tests/core/events.test.ts
git commit -m "feat: deterministic time-ordered event queue

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 3: SimulationEngine, Link, device contracts

**Files:**
- Create: `src/core/types.ts`, `src/core/frame.ts`, `src/core/device.ts`, `src/core/link.ts`, `src/core/engine.ts`, `tests/core/engine.test.ts`

**Interfaces:**
- Consumes: `EventQueue` (Task 2).
- Produces:
  - `types.ts`: `type Mac = string` (lowercase `aa:bb:cc:dd:ee:ff`), `type Ipv4 = string` (dotted quad), `type Ipv4Prefix = string` (`10.0.0.0/24`), `type PortId = string`, `type DeviceKind = 'pc' | 'switch' | 'router'`, `interface EndpointRef { deviceId: string; port: PortId }`.
  - `frame.ts`: `interface EthernetFrame { kind: 'ethernet'; srcMac: Mac; dstMac: Mac; vlan: number | null; forwardCount: number; payload: ArpPacket | Ipv4Packet }` plus the PDU unions (full shapes fixed in Task 4 — here only `EthernetFrame` and placeholder payload types so `Link` compiles).
  - `device.ts`: `interface PortInfo { id: PortId }`, `interface DeviceContext { readonly deviceId: string; now(): number; send(port: PortId, frame: EthernetFrame): void; schedule(delayMs: number, run: () => void): void; log(msg: string): void }`, `interface DeviceModel { readonly id: string; readonly kind: DeviceKind; readonly ports: PortInfo[]; attach(ctx: DeviceContext): void; onFrame(port: PortId, frame: EthernetFrame): void; onLinkState(port: PortId, up: boolean): void; getState(): unknown }`.
  - `link.ts`: `class Link { constructor(a: EndpointRef, b: EndpointRef, opts?: { latencyMs?: number }); readonly latencyMs: number; get up(): boolean; setUp(up: boolean): void; other(ref: EndpointRef): EndpointRef; deliver(from: EndpointRef, frame: EthernetFrame): void }`.
  - `engine.ts`: `class SimulationEngine { addDevice(d: DeviceModel): void; addLink(a: EndpointRef, b: EndpointRef, opts?: { latencyMs?: number }): Link; linkOf(ref: EndpointRef): Link | undefined; now(): number; advance(ms: number): void; drain(): void; log(msg: string): void; getLogs(): string[] }`.
- Constants in `link.ts`: `LINK_LATENCY_MS = 1`, `MAX_FRAME_HOPS = 32`. In `engine.ts`: `MAX_EVENTS_PER_DRAIN = 1_000_000`.

- [ ] **Step 1: Write the failing tests**

A test-local `RecordingDevice implements DeviceModel` that appends `onFrame` calls to an array. Then:

```ts
it('delivers a frame to the peer after link latency', ...)      // 2 stub devices, 1 link; send on A; advance(0) → B has nothing; advance(2) → B got frame
it('drops frames while the link is down and resumes after setUp(true)', ...)
it('advance() processes only events at or before the target time', ...)  // schedule at t=5 and t=10; advance(7) runs only the first
it('drain() throws after MAX_EVENTS_PER_DRAIN events', ...)     // device that reschedules forever → expect throw
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/engine.test.ts`
Expected: FAIL — modules not defined.

- [ ] **Step 3: Implement the modules**

`DeviceContext.send` looks up the link via the engine, calls `deliver`. `Link.deliver` returns silently if `!up` or no link exists at the source; otherwise it increments `frame.forwardCount`, and if `forwardCount > MAX_FRAME_HOPS` logs `frame dropped: hop limit` once and drops; otherwise it schedules `peerDevice.onFrame(peerPort, frame)` at `now + latencyMs`. `advance(ms)` pops and runs events with `time <= now + ms`, advancing the clock to each event's time; `drain()` runs until empty with the `MAX_EVENTS_PER_DRAIN` guard.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/engine.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core tests/core/engine.test.ts
git commit -m "feat: simulation engine, links, and device contracts

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 4: PDUs, ArpAgent, and the PC device

**Files:**
- Create: `src/core/net/arp.ts`, `src/core/devices/pc.ts`, `tests/core/arp.test.ts`, `tests/core/pc-ping.test.ts`
- Modify: `src/core/frame.ts` (complete the unions), `src/core/types.ts` (add `deriveMac`)

**Interfaces:**
- Consumes: `DeviceModel`, `DeviceContext`, `SimulationEngine`, `Link` (Task 3).
- Produces:
  - `frame.ts` (complete unions): `ArpPacket { kind: 'arp'; op: 'request' | 'reply'; senderMac: Mac; senderIp: Ipv4; targetMac: Mac | null; targetIp: Ipv4 }`, `Ipv4Packet { kind: 'ipv4'; src: Ipv4; dst: Ipv4; ttl: number; proto: 'icmp'; payload: IcmpEcho }`, `IcmpEcho { kind: 'icmp-echo'; id: number; seq: number }` (the `proto` and payload unions are the seam P2/P3 extend — do not add tcp/udp now).
  - `arp.ts`: `class ArpAgent { constructor(deps: { now(): number; localMac(ip: Ipv4): Mac | null; sendTo(port: PortId, pkt: ArpPacket): void; onResolved(ip: Ipv4, mac: Mac | null): void }); lookup(ip: Ipv4): Mac | null; resolve(port: PortId, ip: Ipv4): void; onArpPacket(port: PortId, pkt: ArpPacket): void; expire(): void }` with `ARP_TIMEOUT_MS = 300_000` in this file.
  - `pc.ts`: `class Pc implements DeviceModel { constructor(id: string); setIp(ip: Ipv4, mask: Ipv4): void; setGateway(ip: Ipv4): void; ping(dst: Ipv4, opts?: { count?: number; intervalMs?: number; timeoutMs?: number }): PingJob; getState(): PcState }`, `interface PingResult { sent: number; received: number; rtts: number[] }`, `interface PingJob { readonly done: boolean; readonly result: PingResult }`, `interface PcState { kind: 'pc'; ip: Ipv4 | null; mask: Ipv4 | null; gateway: Ipv4 | null; arp: { ip: Ipv4; mac: Mac }[] }`. Constants: `PING_COUNT = 5`, `PING_INTERVAL_MS = 1000`, `PING_TIMEOUT_MS = 2000`, `DEFAULT_TTL = 64`.
- PC has exactly one port, `Eth0`. MAC derivation: `deriveMac(deviceId, portId): Mac` — first byte `0x02`, remaining bytes from FNV-1a of `${deviceId}/${portId}` (exported from `types.ts` so the router reuses it). Deterministic across runs.

- [ ] **Step 1: Write the failing tests**

```ts
// arp.test.ts
it('resolves a peer MAC and caches it', ...)          // 2 PCs, direct link: first ping triggers ARP request/reply; cache non-empty
it('expires cache entries after ARP_TIMEOUT_MS', ...)  // advance past 300_000 → lookup returns null

// pc-ping.test.ts
it('pings a directly connected PC', ...)               // both configured 10.0.0.x/24; ping → result.sent=5, received=5, rtts.length=5
it('gets zero replies when the link is down', ...)     // same setup, link down → received=0, done=true after advance
it('routes off-subnet traffic to the gateway', ...)     // PC1(10.0.0.10, gw 10.0.0.1) — R1 stub that answers ARP for 10.0.0.1 and records the frame; ping 10.0.1.10 → frame seen at R1 with dstMac = R1
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/arp.test.ts tests/core/pc-ping.test.ts`
Expected: FAIL — modules not defined.

- [ ] **Step 3: Implement `ArpAgent` and `Pc`**

PC `ping`: for each seq, resolve next-hop IP (dst if on-subnet via mask, else gateway) through the ARP agent, then send `IcmpEcho` inside `Ipv4Packet` (ttl `DEFAULT_TTL`) inside `EthernetFrame`; echo requests destined to the PC are answered with `op` reversed and MACs swapped; a `PingJob` fills `result` on replies and `done` when count × timeout has elapsed (virtual time via scheduled events). `expire()` is called lazily on `lookup`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/arp.test.ts tests/core/pc-ping.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core tests/core/arp.test.ts tests/core/pc-ping.test.ts
git commit -m "feat: ARP agent, ICMP echo, and PC device

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 5: CLI engine and PC commands

**Files:**
- Create: `src/core/cli/registry.ts`, `src/core/cli/engine.ts`, `src/core/cli/pcCommands.ts`, `tests/core/cli-engine.test.ts`, `tests/core/pc-cli.test.ts`

**Interfaces:**
- Consumes: `Pc` (Task 4).
- Produces:
  - `registry.ts`: `type CliMode = 'user' | 'privileged' | 'config' | 'config-if'`, `interface CommandContext { mode: CliMode; setMode(m: CliMode, opts?: { interface?: PortId }): void; exitMode(): void; advance(ms: number): void; currentInterface(): PortId | null }`, `interface CommandDef { pattern: string; modes: CliMode[]; help: string; run(args: Record<string, string>, ctx: CommandContext): string | void }`, `class CommandRegistry { add(def: CommandDef): void; match(mode: CliMode, tokens: string[]): { def: CommandDef; args: Record<string, string> } | 'incomplete' | 'nomatch' }`.
  - `engine.ts`: `class CliEngine { constructor(cfg: { name: string; commands: CommandDef[]; initialMode?: CliMode; enableCommand?: boolean }); exec(line: string): string; get prompt(): string; get mode(): CliMode }`. Engine built-ins (not CommandDefs): `enable`, `exit`, `end`, `configure terminal`, `hostname <name>`. With `enableCommand: true` the IOS mode ladder is live (user → privileged → config → config-if); with `false` (PC) all device commands run in `initialMode` and `enable` / `configure terminal` return the pinned nomatch error.
  - `pcCommands.ts`: `pcCommands(pc: Pc): CommandDef[]`, `makePcCli(pc: Pc): CliEngine` (initialMode `'user'`, `enableCommand: false`).
- Pattern syntax: space-separated tokens; `<name>` matches any single token (captured into `args.name`); a def with more literal tokens beats one with fewer; trailing `?` on a line lists `help` strings of the current mode's commands. Errors: no match → `% Invalid input detected at '^' marker.` ; right pattern family but too few tokens → `% Incomplete command.`

- [ ] **Step 1: Write the failing tests**

```ts
// cli-engine.test.ts
it('matches pattern args and reports nomatch/incomplete with the pinned error strings', ...)
it('lists commands on trailing ?', ...)

// pc-cli.test.ts
it('configures an IP and shows it', ...)   // exec 'ip address 10.0.0.10 255.255.255.0' then 'show ip' contains '10.0.0.10'
it('runs a ping and prints IOS-style output', ...)
// expected output of `ping 10.0.0.2` on a live 2-PC link, asserted exactly:
// 'Sending 5, 100-byte ICMP Echos to 10.0.0.2, timeout is 2 seconds:\n!!!!!\nSuccess rate is 100 percent (5/5)'
it('rejects unknown commands with the pinned error', ...)  // exec 'frobnicate' === "% Invalid input detected at '^' marker."
it('walks the mode ladder and prompts follow', ...)        // enableCommand:true engine → 'enable' prompt 'X#'; 'configure terminal' → 'X(config)#'; 'end' → 'X#'; 'hostname R1' renames prompts; 'enable' on a PC-style engine → pinned nomatch error
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/cli-engine.test.ts tests/core/pc-cli.test.ts`
Expected: FAIL — modules not defined.

- [ ] **Step 3: Implement the CLI engine and PC commands**

PC commands: `ip address <ip> <mask>`, `ip default-gateway <ip>`, `ping <ip>`, `show ip`, `show arp`, `help`/`?` handling in the engine. The `ping` command runs `pc.ping(...)`, then `ctx.advance((count - 1) * PING_INTERVAL_MS + PING_TIMEOUT_MS)` and formats the pinned three-line output (`.` per timeout, `!` per reply). Implement the engine built-ins listed in Interfaces: `exit` pops the mode stack (no-op at user mode), `end` returns to privileged, `configure terminal` is privileged→config, `hostname <name>` renames the prompt. `CommandContext.advance` may only be called from `exec` (host path), never inside device event handlers — note this in a comment.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/cli-engine.test.ts tests/core/pc-cli.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/cli tests/core/cli-engine.test.ts tests/core/pc-cli.test.ts
git commit -m "feat: IOS-like CLI engine with PC commands

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 6: L2 switch with safe forwarding

**Files:**
- Create: `src/core/devices/switch.ts`, `src/core/cli/switchCommands.ts`, `tests/core/switch.test.ts`

**Interfaces:**
- Consumes: engine contracts (Task 3), `deriveMac` (Task 4), CLI engine (Task 5).
- Produces: `class Switch implements DeviceModel { constructor(id: string, portCount?: number); getState(): SwitchState }` — ports `Gi0/1`..`Gi0/N` (default `SWITCH_PORT_COUNT = 8`), `interface SwitchState { kind: 'switch'; hostname: string; macTable: { mac: Mac; port: PortId; expiresAt: number }[] }`, `SWITCH_MAC_TTL_MS = 300_000`, `switchCommands(sw: Switch): CommandDef[]`, `makeSwitchCli(sw: Switch): CliEngine` (`initialMode 'user'`, `enableCommand: true`).

- [ ] **Step 1: Write the failing tests**

```ts
it('learns a source MAC and forwards unicast only to the known port', ...)
it('unknown_unicast and broadcast flood all ports except ingress', ...)   // Review Focus 3 — assert the ingress port receives nothing
it('mac_relearn after device moves', ...)                                 // Review Focus 2 — move PC from port 1 to 2, send again, assert delivery and table points at port 2
it('expires MAC entries after SWITCH_MAC_TTL_MS', ...)
it('broadcast loop terminates via hop bound', ...)                        // Review Focus 1 — SW1<->SW2 with two parallel links + 2 PCs; PC broadcasts; drain() returns; engine logs contain 'hop limit'; total frames delivered is finite and small (< 100)
it('pings PC-A to PC-B through the switch', ...)                          // 3 devices, 2 links, programmatic ping
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/switch.test.ts`
Expected: FAIL — `Switch is not defined`.

- [ ] **Step 3: Implement `Switch` and its commands**

On `onFrame(port, frame)`: learn `frame.srcMac → port` (refresh `expiresAt`); if `dstMac` is `ff:ff:ff:ff:ff:ff` or unknown → send a copy out every port except ingress; if known → send only that port (drop if it equals ingress). `getState()` expires stale entries lazily. Commands: `show mac-address-table`, `show interfaces` registered in `switchCommands`; `hostname` and the mode ladder come from the engine built-ins (Task 5) via `makeSwitchCli` with `enableCommand: true`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/switch.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/devices/switch.ts src/core/cli/switchCommands.ts tests/core/switch.test.ts
git commit -m "feat: L2 switch with MAC learning, safe flooding, and hop bound

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 7: Router model and RIB

**Files:**
- Create: `src/core/net/rib.ts`, `src/core/devices/router.ts`, `tests/core/router.test.ts`

**Interfaces:**
- Consumes: engine contracts, `ArpAgent`, PC (Tasks 3–4).
- Produces:
  - `rib.ts`: `class Rib { addConnected(prefix: Ipv4Prefix, outPort: PortId): void; addStatic(prefix: Ipv4Prefix, via: { nextHop: Ipv4 } | { outPort: PortId }): void; lookup(dst: Ipv4): { prefix: Ipv4Prefix; via: { nextHop: Ipv4 } | { outPort: PortId } } | null }` — longest-prefix match; tie: static beats connected.
  - `router.ts`: `class Router implements DeviceModel { constructor(id: string, portCount?: number); setInterface(port: PortId, cfg: { ip?: Ipv4; mask?: Ipv4; up?: boolean }): void; addStaticRoute(prefix: Ipv4Prefix, via: { nextHop: Ipv4 } | { outPort: PortId }): void; getState(): RouterState }` — ports `Gi0/0`..`Gi0/N-1` (default `ROUTER_PORT_COUNT = 4`), `interface RouterState { kind: 'router'; hostname: string; interfaces: { port: PortId; ip: Ipv4 | null; mask: Ipv4 | null; up: boolean }[]; routes: { prefix: Ipv4Prefix; via: string }[] }`.
- Forwarding rules: `frame.payload.kind === 'ipv4'` only (ARP handled via the ArpAgent); if `dst` is one of the router's interface IPs → answer ICMP echo; else `rib.lookup(dst)` → null drops with `log('no route to ' + dst)`; else decrement TTL (drop + log `ttl expired` at 0), ARP-resolve nextHop (or dst when directly connected), re-send. Interface map is keyed by exact `PortId`; P2 subinterfaces will extend the key space to `${port}.${vlan}` — keep lookups exact-name only so that seam stays open.

- [ ] **Step 1: Write the failing tests**

```ts
it('routes between two subnets (PC1-R1-PC2) with connected routes', ...)   // PC1 10.0.0.10 gw 10.0.0.1; R1 10.0.0.1/24 + 10.0.1.1/24; PC2 10.0.1.10 gw 10.0.1.1 → ping 5/5
it('forwards across two routers using static routes', ...)                 // PC1-R1-R2-PC2; ip route on each; ping 5/5
it('longest prefix match wins', ...)                                       // routes 10.0.0.0/16 and 10.0.1.0/24; lookup('10.0.1.5') picks /24
it('drops packets when TTL reaches zero (routing loop)', ...)              // R1 and R2 static-routed at each other; ping → received=0 and logs contain 'ttl expired'
it('answers ICMP echo addressed to an interface IP', ...)                  // ping R1's own IP → received=count
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/router.test.ts`
Expected: FAIL — `Router is not defined`.

- [ ] **Step 3: Implement `Rib` and `Router`**

Keep `Rib` a plain data structure (no engine dependency) so it unit-tests trivially; the router composes it with its ArpAgent and interface table. Per-interface IP membership test: `(ip & mask) === (ifIp & ifMask)` on all configured interfaces for on-subnet decisions.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/router.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/net/rib.ts src/core/devices/router.ts tests/core/router.test.ts
git commit -m "feat: router model with RIB, longest-prefix match, and TTL

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 8: Config-mode CLI and router commands

**Files:**
- Create: `src/core/cli/routerCommands.ts`, `tests/core/router-cli.test.ts`
- Modify: `src/core/cli/switchCommands.ts` (add interface-level commands)

**Interfaces:**
- Consumes: `CliEngine`, `CommandRegistry` (Task 5), `Router` (Task 7).
- Produces:
  - `routerCommands(r: Router): CommandDef[]`, `makeRouterCli(r: Router): CliEngine` (`initialMode 'user'`, `enableCommand: true`). Prompts come from the engine (Task 5): user `${name}>`, privileged `${name}#`, config `${name}(config)#`, config-if `${name}(config-if)#`.
- Router command set: `interface <name>` (enters `config-if`, fails with the pinned nomatch error for unknown ports), `ip address <ip> <mask>`, `no shutdown`, `shutdown`, `ip route <prefix> <nextHop | interface>`, `show ip route`, `show interfaces`, `show running-config` (subset: hostname + interface blocks + ip routes), `ping <ip>` (same semantics/output as Task 5).

- [ ] **Step 1: Write the failing tests**

```ts
it('walks the full mode ladder and applies config', ...)
// enable → 'R1#'; configure terminal → 'R1(config)#'; interface Gi0/0 → 'R1(config-if)#';
// ip address 10.0.0.1 255.255.255.0; end → 'R1#'; show running-config contains 'hostname R1' and 'ip address 10.0.0.1 255.255.255.0'
it('configures a full topology via CLI only and pings across it', ...)     // PC1-R1-PC2 built programmatically; all IPs via CLI exec lines; ping via CLI → '!'-heavy output
it('cli_error_recovery_keeps_mode_stack_sane', ...)                        // Review Focus 4: 'interface NoSuchPort', 'exit' at user mode, 'ip address garbage', 'show' alone → each prints pinned error, mode and prompt still correct, then 'hostname X' still works
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/router-cli.test.ts`
Expected: FAIL — config modes missing.

- [ ] **Step 3: Implement the mode ladder and router commands**

`interface <name>` is a `CommandDef` in `routerCommands` (and `switchCommands`) that validates the name against the device's ports and calls `ctx.setMode('config-if', { interface: name })` — the engine's `currentInterface()` comes from that. Invalid input never mutates the mode stack (the stack lives in the engine — Task 5). Register `interface <name>`, `no shutdown`, `shutdown`, `description <text>` in `switchCommands` too — no `ip address` on switch ports (SVIs are P3). `show running-config` output format is free beyond the `toContain` assertions above.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/router-cli.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/cli tests/core/router-cli.test.ts
git commit -m "feat: IOS config-mode CLI with router commands

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 9: Worker protocol and SimHost

**Files:**
- Create: `src/core/snapshot.ts`, `src/core/worker/protocol.ts`, `src/core/worker/host.ts`, `src/core/worker/sim.worker.ts`, `tests/core/host.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 2–8.
- Produces:
  - `snapshot.ts`: `interface SimSnapshot { now: number; devices: DeviceSnapshot[] }`, `interface DeviceSnapshot { id: string; kind: DeviceKind; state: PcState | SwitchState | RouterState; ports: { id: PortId; up: boolean; peer: EndpointRef | null }[] }`, `function snapshot(engine: SimulationEngine): SimSnapshot`.
  - `protocol.ts`:
    ```ts
    export type WorkerRequest =
      | { id: number; type: 'init'; topology: TopologySpec }
      | { id: number; type: 'add-device'; spec: DeviceSpec }
      | { id: number; type: 'remove-device'; deviceId: string }
      | { id: number; type: 'add-link'; spec: LinkSpec }
      | { id: number; type: 'remove-link'; a: EndpointRef }
      | { id: number; type: 'set-link-up'; a: EndpointRef; up: boolean }
      | { id: number; type: 'cli'; deviceId: string; line: string }
      | { id: number; type: 'advance'; ms: number }
      | { id: number; type: 'snapshot' };
    export interface DeviceSpec { id: string; kind: DeviceKind }
    export interface LinkSpec { a: EndpointRef; b: EndpointRef; latencyMs?: number }
    export interface TopologySpec { devices: DeviceSpec[]; links: LinkSpec[] }
    export type WorkerResponse =
      | { id: number; ok: true; snapshot: SimSnapshot; logs: string[]; cliOutput?: string; prompt?: string }
      | { id: number; ok: false; error: string };
    // `prompt` is the target device's CLI prompt after a `cli` request (so the console can echo it).
    ```
  - `host.ts`: `class SimHost { handle(req: WorkerRequest): WorkerResponse }` — builds devices via a factory (`createDevice(spec)` in `src/core/worker/factory.ts`, mapping kind → `Pc` | `Switch` | `Router`), creates one `CliEngine` per device on demand, advances after mutating requests so timers fire, returns `logs` as entries appended since the previous response.
  - `sim.worker.ts`: `onmessage = (e) => postMessage(host.handle(e.data))` — no logic.

- [ ] **Step 1: Write the failing tests**

```ts
it('runs the full request cycle: init, cli, advance, snapshot', ...)   // init 2 PCs + link; cli 'ip address ...' on both; cli 'ping 10.0.0.2' on A → cliOutput contains '!!!!!'; snapshot states show both IPs
it('returns ok:false (not throw) for unknown device and bad requests', ...)
it('remove-link kills connectivity', ...)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/core/host.test.ts`
Expected: FAIL — `SimHost is not defined`.

- [ ] **Step 3: Implement `snapshot`, `protocol`, `SimHost`, factory, worker glue**

Keep `handle` synchronous and exception-free: wrap the dispatch in try/catch and convert throws to `{ ok: false, error }`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/core/host.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/core/snapshot.ts src/core/worker tests/core/host.test.ts
git commit -m "feat: worker protocol and node-testable SimHost

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 10: UI scaffold, store, and worker client

**Files:**
- Create: `src/ui/state/topologyStore.ts`, `src/ui/state/workerClient.ts`, `tests/ui/topologyStore.test.ts`
- Modify: `src/ui/App.tsx` (layout shell: toolbar + placeholder canvas area + panels), `src/ui/main.tsx` if needed

**Interfaces:**
- Consumes: `WorkerRequest`/`WorkerResponse` (Task 9), `SimHost` (for tests).
- Produces:
  - `workerClient.ts`: `interface SimClient { request(req: Omit<WorkerRequest, 'id'>): Promise<WorkerResponse>; }`, `function createWorkerClient(handle: (req: WorkerRequest) => WorkerResponse): SimClient` (tests inject a `SimHost.handle` wrapper; the real app passes a `Worker`-backed handle with the same signature — one seam, both worlds).
  - `topologyStore.ts` (zustand): `interface TopologyState { devices: Record<string, { id: string; kind: DeviceKind; cell: [number, number] }>; selectedId: string | null; snapshot: SimSnapshot | null; logs: string[]; addDevice(kind: DeviceKind): string; removeDevice(id: string): void; moveDevice(id: string, cell: [number, number]): void; select(id: string | null): void; connect(a: EndpointRef, b: EndpointRef): void; removeCable(a: EndpointRef): void; sendCli(deviceId: string, line: string): Promise<void>; refresh(): Promise<void> }`.
- Device ID naming (used by `addDevice`): `PC-1`, `PC-2`, `SW-1`, `R-1`, … — prefix `PC` | `SW` | `R`, per-kind counter. Cells are integers (grid-snapped at the store layer).

- [ ] **Step 1: Write the failing tests**

```ts
it('addDevice assigns sequential ids per kind', ...)       // PC, PC, SW, R → 'PC-1','PC-2','SW-1','R-1'
it('moveDevice snaps to integer cells', ...)
it('sendCli reaches the host and merges the snapshot', ...) // fake client backed by a real SimHost with 1 PC
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/ui/topologyStore.test.ts`
Expected: FAIL — store not defined.

- [ ] **Step 3: Implement the store and client**

Store methods that talk to the engine do so through the injected `SimClient` (create the store with `createTopologyStore(client)`; export a default bound to the worker-backed client). `addDevice`/`connect`/`removeCable` fire the matching worker request and merge the returned snapshot.

- [ ] **Step 4: Run tests and verify they pass**

Run: `npm test -- tests/ui/topologyStore.test.ts`
Expected: PASS. Then `npm run build` passes.

- [ ] **Step 5: Commit**

```bash
git add src/ui tests/ui/topologyStore.test.ts
git commit -m "feat: UI topology store and injectable worker client

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 11: Minimal 3D scene

**Files:**
- Create: `src/ui/scene/Scene.tsx`, `src/ui/scene/FloorGrid.tsx`, `src/ui/scene/DeviceMesh.tsx`, `src/ui/scene/PortMarker.tsx`, `src/ui/scene/CableMesh.tsx`
- Modify: `src/ui/App.tsx` (render `<Scene />` in the canvas area)

**Interfaces:**
- Consumes: `topologyStore` (Task 10).
- Produces: a3D workspace where one world unit = one grid cell; each device is a chassis box at `cell`, with `PortMarker` hitboxes along one edge; cables are curved `CableMesh`es between endpoint positions. Interactions call store actions: click device → `select`, drag port→port → `connect`, click cable → select, `Delete` key → `removeCable`, drag device body → `moveDevice` (snapped). Hovering a port shows a tooltip with `port id`, `up/down`, and peer (from `snapshot`).

- [ ] **Step 1: Write the store-level interaction tests (the only logic worth unit-testing here)**

```ts
it('connect refuses two ports on the same device', ...)    // enforced in store: same deviceId → no request sent
it('connect refuses a port that already has a cable', ...)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/ui/topologyStore.test.ts`
Expected: the two new cases FAIL (guard not implemented).

- [ ] **Step 3: Implement the scene components and the store guards**

Rendering details (colors, camera, mesh proportions) are the builder's call — keep it plain: gray chassis, dark floor grid, black cables. `@react-three/drei` `OrbitControls` for the camera.

- [ ] **Step 4: Run tests and build, then verify manually**

Run: `npm test && npm run build` → PASS. Then `npm run dev` and check: add 2 PCs + 1 switch from the toolbar, drag each onto the grid, cable PC→SW→PC with the mouse, delete one cable with Delete, re-add it; ports show correct up/down in tooltips.

- [ ] **Step 5: Commit**

```bash
git add src/ui
git commit -m "feat: minimal 3D sandbox scene with device placement and cabling

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 12: CLI console, device panel, log panel

**Files:**
- Create: `src/ui/panels/CliConsole.tsx`, `src/ui/panels/DevicePanel.tsx`, `src/ui/panels/LogPanel.tsx`
- Modify: `src/ui/App.tsx` (side panel layout), `src/ui/state/workerClient.ts` if the worker bootstrap needs moving

**Interfaces:**
- Consumes: `topologyStore`, `SimClient` (Task 10), `CliEngine.prompt` semantics (Task 5).
- Produces: right-side panel stack — `CliConsole` (xterm bound to `selectedId`: each Enter line goes through `sendCli`, output appended, prompt echoed from the `prompt` field of the cli response), `DevicePanel` (id, kind, port list with peer, "ping" shortcut field calling `sendCli(deviceId, 'ping <ip>')`), `LogPanel` (tail of `logs`). The app starts an auto-advance loop: every 250ms, `request({ type: 'advance', ms: 250 })` while the tab is focused (virtual clock tracks real time at 1x).
- The real `Worker` bootstrap: `new Worker(new URL('../core/worker/sim.worker.ts', import.meta.url), { type: 'module' })` wired through `createWorkerClient`.

- [ ] **Step 1: Write the failing test for the line-buffer helper**

Extract a pure helper `splitLines(buffer: string): { lines: string[]; rest: string }` in `src/ui/panels/lineBuffer.ts`; test partial/complete lines.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/ui/topologyStore.test.ts` (new file `tests/ui/lineBuffer.test.ts` included)
Expected: FAIL.

- [ ] **Step 3: Implement the panels and worker bootstrap**

xterm styling is the builder's call (dark theme, monospace). The console shows the device's prompt before each input line.

- [ ] **Step 4: Run tests and build, then verify manually**

Run: `npm test && npm run build` → PASS. Then `npm run dev` and walk the golden path: PC1—SW1—PC2 cabled, `ip address` on both PCs via the console, `ping` from PC1 shows `!!!!!`; unplug a cable → ping fails (`.....`); replug → `!!!!!` again.

- [ ] **Step 5: Commit**

```bash
git add src/ui tests/ui
git commit -m "feat: xterm CLI console, device panel, and log panel

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```

### Task 13: Milestone integration test and docs

**Files:**
- Create: `tests/integration/p1-milestone.test.ts`, `docs/divergences.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `SimHost` (Task 9), everything above.
- Produces: the P1 acceptance record and user-facing docs.

- [ ] **Step 1: Write the failing integration test**

```ts
it('accepts the P1 milestone: two topologies configured and pinged via CLI only', ...)
// topology: PC1-SW1-PC2 (10.0.0.0/24) and PC3-R1-R2-PC4 (10.0.1.0/24 + 10.0.2.0/24 + 10.0.3.0/24)
// every config line goes through SimHost 'cli' requests (enable/config/if modes on R1,R2; ip address on PCs)
// then: cli ping PC1→PC2 and PC3→PC4 both contain 'Success rate is 100 percent'
it('identical_runs_produce_identical_snapshots', ...)   // Review Focus 5 — run the exact request sequence on two fresh SimHosts, expect deep-equal snapshots (modulo nothing — time is virtual)
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/integration/p1-milestone.test.ts`
Expected: FAIL (integration scenario not yet assembled / determinism not yet asserted).

- [ ] **Step 3: Implement the integration test and write docs**

Fix any wiring gaps the test exposes (it is the acceptance gate — do not weaken assertions). `README.md`: quickstart (`npm install`, `npm run dev`, `npm test`), current status (P0+P1 done: what works), link to the design doc and this plan, next up (P2 labs). `docs/divergences.md`: ARP cache timeout 300s (IOS default 4h), `MAX_FRAME_HOPS = 32` loop guard (no STP until P3), no ROMMON/IOS boot, `show` output formats are not IOS-identical, PC prompt is device-id based.

- [ ] **Step 4: Run the full suite**

Run: `npm run typecheck && npm test && npm run build`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add tests/integration README.md docs/divergences.md
git commit -m "test: P1 milestone acceptance and docs

Co-Authored-By: Claude Code <noreply@anthropic.com>"
```
