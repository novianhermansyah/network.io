# Network.io

Network.io is an open-source, in-browser network lab simulator — a Packet Tracer-style 3D sandbox where you build topologies from real network devices (PCs, switches, routers), wire them up, and run a deterministic protocol simulation (ARP, MAC learning, IPv4 forwarding, ICMP) with a Cisco-style CLI on every device, all client-side with no backend.

## Quickstart

```bash
npm install    # install dependencies
npm run dev    # start the dev server (Vite)
npm test       # run the test suite (Vitest)
```

## Current status

P0 + P1 + P2 are done. What works today:

- **3D sandbox** — place PCs, switches, and routers on a 3D floor, cable them port to port (click-to-attach), and remove devices and cables.
- **IOS-like CLI on every device** — the full user/privileged/config/interface ladder on switches and routers (`enable`, `configure terminal`, `interface ...`, `end`), a single-mode CLI on PCs; `hostname` and `show` commands where applicable. Commands abbreviate IOS-style (`conf t`, `int gi0/1`) when unambiguous.
- **Ping** — `ping` from the PC and router CLIs, with pinned IOS-style output.
- **Static routing** — per-interface IPv4 addressing on routers (`ip address`), connected and static routes (`ip route <prefix> <nextHop>`), and PC gateways (`ip default-gateway`).
- **VLANs, trunks, and router-on-a-stick** — access and trunk ports with allowed-VLAN lists (`switchport mode ...`, `switchport trunk allowed vlan ...`), dot1Q subinterfaces on routers (`encapsulation dot1Q`), and VLAN-aware L2 switching (MAC learning, broadcast/unknown-unicast flooding, MAC table aging).
- **Guided labs** — portable `netlab/1` lab files with objectives and live red/green auto-checks: author in the app or by hand-editing JSON, import/export, and pass/fail grading as the learner works. Three sample labs ship in [`labs/`](labs) (inter-VLAN routing, VLAN basics, static routing). Authoring guide: [docs/lab-authoring.md](docs/lab-authoring.md).

The simulation is deterministic: identical request sequences produce identical snapshots (virtual time only — nothing wall-clock).

Known deviations from real IOS are documented in [docs/divergences.md](docs/divergences.md).

## Documentation

- Design doc: [docs/superpowers/specs/2026-11-23-network-lab-platform-design.md](docs/superpowers/specs/2026-11-23-network-lab-platform-design.md)
- Lab authoring guide: [docs/lab-authoring.md](docs/lab-authoring.md)
- P0+P1 implementation plan: [docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md](docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md)

## Supabase (cloud progress sync)

Progress is backed up to the user's account via Supabase. To set up:

1. Create a Supabase project.
2. Run [`supabase/schema.sql`](supabase/schema.sql) in the SQL editor (creates `progress` + `progress_meta` tables with RLS).
3. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env`.

## Next up

Phase P3, per the design doc: OSPF, STP, and DHCP.
