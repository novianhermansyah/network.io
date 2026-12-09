# Network.io

Network.io is an open-source, in-browser network lab simulator — a Packet Tracer-style 3D sandbox where you build topologies from real network devices (PCs, switches, routers), wire them up, and run a deterministic protocol simulation (ARP, MAC learning, IPv4 forwarding, ICMP) with a Cisco-style CLI on every device, all client-side with no backend required (accounts and cloud sync are optional add-ons).

## Quickstart

```bash
npm install    # install dependencies
npm run dev    # start the dev server (Vite)
npm test       # run the test suite (Vitest)
```

## Current status

P0 + P1 + P2 and the app shell are done. What works today:

- **3D sandbox** — place PCs, switches, and routers on a 3D floor, cable them port to port (click-to-attach), and remove devices and cables.
- **IOS-like CLI on every device** — the full user/privileged/config/interface ladder on switches and routers (`enable`, `configure terminal`, `interface ...`, `end`), a single-mode CLI on PCs; `hostname` and `show` commands where applicable. Commands abbreviate IOS-style (`conf t`, `int gi0/1`) when unambiguous.
- **Ping** — `ping` from the PC and router CLIs, with pinned IOS-style output.
- **Static routing** — per-interface IPv4 addressing on routers (`ip address`), connected and static routes (`ip route <prefix> <nextHop>`), and PC gateways (`ip default-gateway`).
- **DHCP** — router DHCP server pools (`ip dhcp pool`, `network`, `default-router`) with deterministic lowest-free allocation; PCs lease with `ip address dhcp` (`show dhcp binding`).
- **OSPF single-area** — `router ospf <pid>` + `network <prefix> area <n>`, hello-based adjacency, and learned O routes in the RIB (`show ip ospf`, `show ip ospf neighbor`).
- **Spanning tree** — 802.1D basics: root election, root/designated/blocking roles, one blocked port per loop (`show spanning-tree`).
- **L3 switch + SVI** — `interface Vlan<id>` + `ip address` gives a switch inter-VLAN routing without an external router.
- **VLANs, trunks, and router-on-a-stick** — access and trunk ports with allowed-VLAN lists (`switchport mode ...`, `switchport trunk allowed vlan ...`), dot1Q subinterfaces on routers (`encapsulation dot1Q`), and VLAN-aware L2 switching (MAC learning, broadcast/unknown-unicast flooding, MAC table aging).
- **Guided labs** — portable `netlab/1` lab files with objectives and live red/green auto-checks: author in the app or by hand-editing JSON, import/export, and pass/fail grading as the learner works. Thirteen sample labs ship in [`content/en/labs/`](content/en/labs), covering VLANs, addressing, static/dynamic routing, DHCP, STP, wireless, firewall security, TCP/UDP service reachability, and NAT overload. Authoring guide: [docs/lab-authoring.md](docs/lab-authoring.md).
- **Learning Paths** — the bundled `netpath/1` CCNA starter path has twelve courses and ordered text/lab lessons across VLANs, routing, DHCP, OSPF, STP, wireless, and firewall ACLs. Browse the catalog, read lessons with a markdown-lite reader, mark text lessons complete, open lab lessons in the existing simulator, and see progress/continue targets update. Lab passes complete their referencing lesson automatically; path reset clears lesson and lab progress.
- **English + Bahasa Indonesia content** — the path and all ten labs ship in both locales. Technical terms and inline CLI code spans are locked byte-for-byte across translations, with glossary parity and denylist tests.
- **Accounts & progress sync (optional)** — sign in with Google or email over a Supabase project of your own; forgot-password emails a link that opens a set-new-password panel in the app. Progress is local-first and backs up to the account when signed in. Without any configuration the app stays fully guest (setup in [Accounts & sync](#accounts--sync-optional) below).
- **Dashboard home** — greeting, "lessons done / labs passed" stat cards, and — when you sign in with guest progress on the device — an explicit "Import guest progress?" prompt that never fires automatically.
- **i18n** — visible UI strings resolve through `t()` against English and Bahasa Indonesia dictionaries; the header language picker displays native language names.
- **Sample-lab gallery** — the Labs view lists every shipped lab with its topic and a short description, plus a search box and topic chips. Selection still loads the chosen lab through the same validator as an imported file.
- **Extra device kinds** — besides PCs, switches, and routers, the workspace offers **firewalls** (stateful extended ACLs — including port-restricted tcp/udp rules — bound per interface direction, with permit/deny counters), **access points** (SSID + radio, association-gated wireless bridging), **servers** (switchable dns/http/dhcp services), **laptops** (wireless clients with a `Radio0` port), and **WAN clouds** (configurable latency and deterministic packet loss).
- **TCP/UDP transport** — servers run real transport listeners (HTTP → TCP 80, DNS → TCP+UDP 53, DHCP → UDP 67), and lab connectivity checks can probe a service port (`proto: "tcp" | "udp"` + `port`), passing only when a SYN/ACK or datagram reply comes back. ICMP ping is unchanged.
- **NAT overload (PAT)** — firewalls can mark interfaces `ip nat inside`/`outside` and translate private client flows to the public interface address with deterministic port allocation; the translation table is inspectable (`show ip nat translations`) and gradeable. A dedicated sample lab walks the full setup.
- **Optional offline support** — production builds register a service worker, so after one successful load the app shell and its hashed assets open offline. Account/API traffic is never cached; development mode never registers a worker.

The simulation is deterministic: identical request sequences produce identical snapshots (virtual time only — nothing wall-clock).

Known deviations from real IOS are documented in [docs/divergences.md](docs/divergences.md).

## Documentation

- Design doc: [docs/superpowers/specs/2026-11-23-network-lab-platform-design.md](docs/superpowers/specs/2026-11-23-network-lab-platform-design.md)
- Lab authoring guide: [docs/lab-authoring.md](docs/lab-authoring.md)
- Device-model API reference: [docs/device-model-api.md](docs/device-model-api.md)
- Contributing guide: [CONTRIBUTING.md](CONTRIBUTING.md)
- P0+P1 implementation plan: [docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md](docs/superpowers/plans/2026-11-23-sandbox-engine-p0-p1.md)

## Accounts & sync (optional)

The app is fully usable without any account or network; login is optional. Signing in (Google or email) adds an account that backs up your progress and syncs it across devices — progress always saves locally first, and a failed sync never blocks or loses work.

To enable login and sync, point the app at a Supabase project of your own:

1. Create a free project at [supabase.com](https://supabase.com) (pick any name and region; keep the database password you set).
2. In the project dashboard, open **Project Settings → API** and copy the **Project URL** and the **anon (public) key**.
3. In the repo root, create a `.env.local` file (there is a template in [`.env.example`](.env.example)) and paste the two values in:

   ```bash
   VITE_SUPABASE_URL=https://YOUR-PROJECT-REF.supabase.co
   VITE_SUPABASE_ANON_KEY=your-anon-public-key
   ```

4. In the Supabase dashboard, open the **SQL editor**, paste in the whole of [`supabase/schema.sql`](supabase/schema.sql), and run it. It creates two tables — `progress` (your completions) and `progress_meta` (path resets) — each locked to its own owner by row-level security.
5. Restart (or start) `npm run dev`. The login screen and sync turn on automatically.

Email sign-in works out of the box. Google sign-in additionally needs the Google provider enabled under **Authentication → Providers** in the Supabase dashboard (with its own Google OAuth credentials).

Leave the two variables unset — or skip `.env.local` entirely — and none of the above is needed: the app creates no Supabase client, makes no network calls, and hides the login UI. Your progress stays on your machine in the guest bucket and is only merged into an account after you explicitly confirm **Import guest progress?** — signing in never moves it silently.

## Next up

**P4 community polish is complete**: lab gallery, contributor guide, device-model API reference, 2D logical minimap, extra device kinds, a firewall lab, and optional PWA/offline. The phase plan is at [docs/superpowers/plans/2026-12-08-p4-community-polish.md](docs/superpowers/plans/2026-12-08-p4-community-polish.md).

Likely next: more labs built on the new device kinds, and transport (TCP/UDP) modelling so checks can go beyond ICMP.
