# Network.io

Network.io is an open-source, in-browser network lab simulator — a Packet Tracer-style 3D sandbox where you build topologies from real network devices (PCs, switches, routers), wire them up, and run a deterministic protocol simulation (ARP, MAC learning, IPv4 forwarding, ICMP) with a Cisco-style CLI on every device, all client-side with no backend.

## Quickstart

```bash
npm install    # install dependencies
npm run dev    # start the dev server (Vite)
npm test       # run the test suite (Vitest)
```

## Current status

P0 + P1 are done. What works today:

- **3D sandbox** — place PCs, switches, and routers on a 3D floor, cable them port to port, and remove devices and cables.
- **IOS-like CLI on every device** — the full user/privileged/config/interface ladder on switches and routers (`enable`, `configure terminal`, `interface ...`, `end`), a single-mode CLI on PCs; `hostname` and `show` commands where applicable.
- **Ping** — `ping` from the PC and router CLIs, with pinned IOS-style output.
- **Static routing** — per-interface IPv4 addressing on routers (`ip address`), connected and static routes (`ip route <prefix> <nextHop>`), and PC gateways (`ip default-gateway`).
- **VLAN-less L2 switching** — MAC learning, broadcast/unknown-unicast flooding, and MAC table aging.

The simulation is deterministic: identical request sequences produce identical snapshots (virtual time only — nothing wall-clock).

Known deviations from real IOS are documented in [docs/divergences.md](docs/divergences.md).

## Documentation

- Design doc: [docs/superpowers/specs/2026-11-23-network-lab-platform-design.md](docs/superpowers/specs/2026-11-23-network-lab-platform-design.md)
- P0+P1 implementation plan: [docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md](docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md)

## Next up

Phase P2, per the design doc: VLANs, 802.1Q trunks, and router-on-a-stick (router subinterfaces), plus lab authoring — topologies with objectives and auto-checks, save/export/import of portable lab files.
