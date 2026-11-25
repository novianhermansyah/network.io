# Network.io — Design Doc (v1)

Date: 2026-11-23
Status: draft — pending builder check and owner approval
Working name: **Network.io** (branding open)

## 1. Intent & why

Build a free, open-source network engineering lab platform that combines:

- **Cisco Packet Tracer's model** — simulated devices with an IOS-like CLI that run entirely in the browser, with graded lab activities,
- **BuildTheNet's differentiator** — a real-time 3D physical sandbox where you rack devices, inspect ports, and cable them (copper/fiber) with physical consequences,

— and adds what neither offers: **first-class authoring and sharing of labs** as portable JSON files, so a community can grow a corpus of labs without a central paid platform.

Why this shape: every existing option fails one hard requirement. Packet Tracer is closed/proprietary and its files are not community-friendly. GNS3/EVE-NG need real OS images and a server. BuildTheNet/INE are paid content platforms. A pure client-side simulation makes "free" structural: zero server compute, runs offline, hostable as static files.

**Success** = the user can build a lab ("two VLANs, inter-VLAN routing, PC-A must reach PC-B") in the sandbox, set an objective, export a file, and a friend opens that file in their browser and passes the lab — nobody pays for anything. (Router subinterface support is confirmed for v1 — owner decision 2026-11-23, see §10.)

## 2. Goals (v1)

- **G1 — Simulated devices in-browser**: PC, L2 switch, L3 router with an IOS-like CLI subset (CCNA-level).
- **G2 — 3D physical sandbox**: racks, device placement, per-port inspection, drag-cabling copper/fiber, power state; wrong cabling = no link.
- **G3 — Lab authoring**: topology + initial configs + objectives with auto-checks; save/load/export/import JSON lab file; in-lab checklist with pass state.
- **G4 — Zero-cost operation**: no backend required for any core feature; works offline after load; static hosting or local file is enough.
- **G5 — Contributor-friendly**: table-driven CLI command registry and a documented Device-model API, so adding a device type or command is a PR, not a rewrite.

## 3. Non-goals (v1)

- No accounts, cloud sync, or any server component (file-based sharing only).
- No course content: learning paths, a 1428-lab corpus, mock exams, coaching, leaderboard. That is BuildTheNet's content business; we ship the factory, the community fills it. Later phases only.
- No real-OS emulation (containers / GNS3 mode) — simulated fidelity only.
- No real-time multi-user collaboration.
- No mobile-first UX (desktop browsers).

## 4. Anti-goals

- Not a content platform first — if we're writing curricula before the engine is good, we're off track.
- Core features must never require a paid or hosted component.
- Not bug-for-bug IOS compatibility — the fidelity bar is "enough for CCNA-level labs"; divergences are documented, not chased.
- No heavy GLTF asset pipeline in v1 — procedural device meshes only.

## 5. Constraints

- Dev machine: Windows 10. Target: latest Chrome/Edge/Firefox.
- Effort model: one primary dev (with AI assistance) → boring tech, phased delivery, high test coverage on the simulation core.
- License: MIT (my call; confirm at release).
- Lab files: human-readable, git-diffable JSON.

## 6. Approaches considered

**A — Full in-browser simulation (CHOSEN).** All devices are software objects written in TypeScript: IOS-like CLI parser, routing tables, protocol state machines (MAC learning, VLAN, ARP, static routing, later OSPF/STP/DHCP), discrete-event frame forwarding in a Web Worker. 3D rack via Three.js. Labs are JSON files. Any backend is optional and outside core.
- ✅ Operational cost ≈ 0 → genuinely free and easy to self-host (static files).
- ✅ Runs offline; community can extend device models via PRs.
- ❌ We write protocol behavior ourselves — not identical to real IOS; obscure IOS features are out.

**B — Real NOS in containers** (containerlab + FRRouting/VyOS, like GNS3/EVE-NG). The web UI is a remote shell onto real containers.
- ✅ Real protocols and CLIs; no networking engine to write.
- ❌ Every lab needs server-side Docker → compute cost, "free" depends on who hosts; heavy self-hosting; no browser-only use; the 3D rack becomes decoration in front of containers.

**C — Hybrid** (simulation plus an optional container mode). Flexible, but two engines to maintain — for a new community project this is a recipe for slowness.

**Why A:** the three requirements — free, community, open-source — are only satisfied structurally by A. The owner also chose the Packet Tracer approach explicitly (software simulation, not OS images). Bonus: physical cabling in the 3D rack becomes real simulation state (port-to-port; wrong port = no link), not an animation.

## 7. The how (decided parts)

### Stack

- TypeScript + Vite + React (UI panels) + @react-three/fiber & drei (3D) + Zustand (UI state) + xterm.js (CLI console).
- Simulation core runs in a Web Worker over a plain postMessage protocol (no RPC framework).
- Testing: Vitest (sim core + CLI golden tests); Playwright for UI smoke later.

### Simulation core

- Discrete-event engine (virtual clock, event queue) in a Web Worker.
- Fidelity: **protocol-level typed PDUs** (EthernetFrame, ArpPacket, Ipv4Packet, IcmpEcho, …) — like Packet Tracer; not bit-level, no real IOS images.
- A device is a class implementing `DeviceModel`: `ports[]`, CLI (parser + command handlers), event handlers (e.g. `onFrame(port, frame)`), and serializable state (used for lab save/load and config matching).
- Links connect port↔port with configurable bandwidth/latency/error-rate. Cable present + both ends admin-up = link up; link events propagate to protocols.
- Deterministic event ordering (reproducible runs); wall-clock decoupled — pause / 1x / fast-forward.

### CLI emulation

- IOS-like modes: user EXEC → privileged EXEC (`enable`) → configuration (`configure terminal`, `interface …`, `router ospf …`).
- Command registry: table of `{path, syntax, help, handler}` — new commands are data plus a handler function; community-extensible by design (G5).
- v1 command coverage (CCNA subset): `show running-config` / `startup-config` (subset), `show interfaces` / `ip route` / `mac address-table` / `vlan` / `arp`, `hostname`, interface config (`ip address`, `no shutdown`, `description`, `switchport mode access|trunk`, `switchport access vlan`, `switchport trunk allowed vlan`), `vlan`, `ip route`, router subinterfaces for router-on-a-stick (`interface Gi0/1.10`, `encapsulation dot1Q <vlan>`), `ping`, `traceroute` (basic), `enable password` / `banner` (cosmetic), `copy run start`. (`router ospf` + `network` is designed in but lands at P3 — see phases.)
- Divergences from real IOS are documented in a dedicated file (no ROMMON, no EtherChannel in v1, etc.).

### Protocols (v1 and near-v1)

- **v1**: Ethernet L2 (MAC learning, flooding, aging), VLAN + 802.1Q trunks (incl. 802.1Q termination on router subinterfaces — router-on-a-stick), ARP, IPv4 forwarding with connected + static routes, ICMP echo (ping).
- **P3 (designed-in, not blocking v1)**: OSPF single-area, STP (802.1D basics), DHCP server/client, simulated transport (TCP/UDP listeners on the PC model → `connectivity` checks gain `tcp`/`udp`), L3 switch + SVI.

### 3D sandbox

- One workspace: room → rack(s) → device units → ports; free-standing devices (PCs) on a floor grid.
- Interactions: place device; select/hover a port (highlight + tooltip: status, VLAN, speed); drag a cable port→port (copper/fiber choice — label and cosmetic difference in v1); click a cable to remove or inspect; power toggle per device.
- Procedural meshes (chassis box + port decals, labels via canvas textures). No GLTF assets in v1.
- A 2D logical overview/minimap is deferred to P4.

### Lab authoring & format

- Author mode lives in the same sandbox: set initial device configs (via CLI or a small form), define objectives and hints, give the lab a title/description.
- Objective check types — exactly three in v1, all matching against **structured device state**, never CLI output text (the wording of `show` output must stay free to change without breaking published labs):
  1. `connectivity` — from device A to device B must succeed. v1 supports `proto: "icmp"` only; the schema's `proto` field is reserved and validation rejects `tcp`/`udp` until a transport model ships (P3+), so a published lab never silently means something weaker than its author assumed. No simulated sockets in v1.
  2. `config-match` — structured predicate over **configured** state (the running-config as a tree): `{device, path, op, value}`, e.g. `interfaces.Gi0/1.switchport.accessVlan eq 10`.
  3. `state` — structured predicate over **derived/runtime** state with the same shape: interface up, VLAN exists, RIB contains prefix, ARP/MAC table entry.
- Authoring flow: a **"capture" action** — the author configures a device (CLI or form) to the desired end state, then snapshots the relevant state into a predicate. Authors never hand-write field paths. The exact matchable field-path vocabulary is schema surface; it gets enumerated before the `netlab/1` schema is frozen (see §9), and `output-regex`-style text checks are not in `netlab/1` at all.
- Lab JSON sketch:

```json
{
  "schema": "netlab/1",
  "meta": { "title": "...", "author": "...", "difficulty": 1, "tags": ["vlan", "ospf"] },
  "topology": { "devices": [], "links": [] },
  "initialConfig": { "R1": "hostname R1\n..." },
  "objectives": [
    { "id": "o1", "title": "...", "check": { "type": "connectivity", "from": "PC-A", "to": "PC-B", "proto": "icmp" } },
    { "id": "o2", "title": "...", "check": { "type": "config-match", "device": "SW1", "path": "interfaces.Gi0/1.switchport.accessVlan", "op": "eq", "value": 10 } }
  ],
  "hints": [ { "for": "o1", "text": "..." } ]
}
```

- Scoring: checklist UI; "lab passed" when every objective is green. No timers or penalties in v1.

### Physical state in lab files

- Device entries carry 3D placement — grid-snapped (rack U or floor cell) with 90°-step rotation — and admin power state, so importing a lab reproduces the author's room. Grid snapping keeps the JSON git-diffable (no float coordinates).
- `topology.links` is the **initial cabling** and may be empty or partial. A lab that starts uncabled grades physical cabling automatically: `connectivity` checks stay red until the student cables correctly. Whether a lab grades cabling is the author's choice per lab; both are supported by construction.

### Testing strategy

- Sim core is pure TypeScript with no DOM: unit tests for MAC learning, VLAN tagging/untagging, ARP resolution, static routing, and CLI parser golden tests (input → expected output).
- Determinism tests: same lab + same commands → same final-state hash.
- UI stays thin over the worker; smoke tests come later.

### Delivery phases

- **P0 — Skeleton**: repo, worker protocol, device/link/event-loop, CLI parser, 5–10 golden tests.
- **P1 — Alive**: minimal 3D (boxes + cables), xterm per device, PC—switch—PC ping works end to end; then a router with static routes (two subnets, PC—router—PC).
- **P2 — Labs**: VLANs + trunks + router subinterfaces (router-on-a-stick), authoring, the three check types, save/export/import, checklist UI. The success-criterion lab is authorable here.
- **P3 — Depth**: OSPF single-area, STP basics, DHCP, more `show` commands, simulated transport (tcp/udp connectivity checks), L3 switch + SVI.
- **P4 — Community polish**: lab template gallery (local folder), contributor docs, Device-model API docs, optional PWA/offline, 2D minimap.

## 8. BuildTheNet feature mapping (what "full fitur" means here)

| BuildTheNet feature | v1 | Later |
|---|---|---|
| 3D Network Sandbox (rack, cable, port inspect) | ✅ G2 | richer device models |
| Live packet delivery testing | ✅ via live ping + checks | |
| 1428 labs & exercises | ❌ | community corpus; we ship the factory + templates |
| 17 learning paths | ❌ | community/curators |
| Practice exams | ❌ | possible P5+ as a lab-type variant |
| Coaching / pass guarantee | ❌ | human service — never our scope |
| Networking tools (subnet calc etc.) | ❌ | small utilities — easy P4 wins |
| Leaderboard / live network | ❌ | needs a backend; revisit only if the community asks |

## 9. Left to the builder

- OSPF depth (full neighbor FSM vs simplified adjacency).
- STP scope (plain 802.1D vs per-VLAN).
- CLI parser technique (recursive descent vs token tables).
- Worker message schema internals; internal state encoding (the stable lab JSON schema above is fixed).
- `netlab/1` check field-path vocabulary (the exact list of matchable paths for `config-match` / `state`) — enumerate and document before the schema is frozen (P2).
- xterm theming, UI layout details, procedural mesh quality bar.
- Naming/branding beyond the working name.
- CI setup (e.g. GitHub Actions + Vitest).

## 10. Calls I made (owner: confirm while reading)

- English UI and English CLI (industry standard); i18n later.
- MIT license.
- React + @react-three/fiber instead of vanilla Three.js (contributor familiarity).
- 3D-first workspace — no separate 2D logical editor in v1.
- Lab sharing = file export/import; no server, no accounts.

## 11. Amendments

- **2026-11-25 (owner-authorized): accounts + optional cloud sync are ALLOWED.** The owner explicitly requested a login form (Sign in with Google, email/password, forgot password) and chose the hybrid progress model ("kek Steam": experience runs locally/offline, progress saved locally and backed up to the account). This supersedes the §3 non-goal "No accounts, cloud sync, or any server component" and the §10 call "no server, no accounts" for the optional auth/sync layer ONLY. The core guarantee is restated: **the sim, labs, and sandbox remain fully usable without any account or network** (guest mode; Supabase config absent = auth hidden). Provider: Supabase (free tier, open-source, self-hostable later) — first and only external service; see `2026-11-25-app-shell-auth-design.md`.
- Connectivity checks are ICMP-only in v1; the schema reserves `tcp`/`udp` but validation rejects them until a transport model ships (P3+). No simulated sockets/transport in v1.
- All objective checks match structured device state (config tree / runtime state), never CLI output text; authoring uses a "capture from device" action; `output-regex` checks are not in `netlab/1`.
- Lab files carry grid-snapped 3D placement + power state; `topology.links` is initial cabling and may be empty, so labs can grade physical cabling via ordinary connectivity checks.

### Owner decision (2026-11-23)

- **Inter-VLAN routing scope** — answered by the owner: follow CCNA lab needs, i.e. option (a). Router subinterfaces (`interface Gi0/1.10` + `encapsulation dot1Q`) ship in v1 (router-on-a-stick); SVI / L3 switch is deferred to P3.
