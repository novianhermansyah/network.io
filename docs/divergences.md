# Divergences from real IOS

Network.io models a CCNA-style subset of IOS behavior. This page documents every known deviation from real Cisco IOS (and from real PCs), so simulator output is never mistaken for the real thing.

1. **ARP cache timeout is 300 seconds.** Real IOS keeps ARP entries for roughly 4 hours by default; the simulator expires them after 5 minutes (`ARP_TIMEOUT_MS` in `src/core/net/arp.ts`).

2. **No spanning tree — a hop limit breaks loops instead.** A frame is dropped after `MAX_FRAME_HOPS = 32` link deliveries (`src/core/link.ts`), so looped topologies terminate by hop limit rather than by blocked ports. STP is planned for P3.

3. **No ROMMON/IOS boot process.** Devices are instantly powered on and configurable when created; there is no boot sequence, POST, or image load.

4. **`show` output formats are not IOS-identical.** `show ip route`, `show interfaces`, `show running-config`, `show arp`, `show ip`, `show mac-address-table`, and `show vlan` use simulator formats that carry the same information as their IOS counterparts but not the same layout or wording. `show vlan` in particular is a compact VLAN → ports grouping (with trunks listed separately), not IOS's VLAN table with names, status, and per-port columns.

5. **The PC prompt is device-id based.** A PC's CLI prompt is its device id (e.g. `PC1>`), a simulator convenience — a real PC runs no IOS at all. Router and switch prompts follow their hostname like IOS.

6. **Device labels in the 3D scene use a one-time CDN font fetch.** The 3D text renderer loads its default font from a public font CDN; when offline, device labels are hidden and all core features (CLI, cabling, simulation) still work.

7. **`description <text>` accepts a single token only.** The CLI registry matches one token per parameter, so multi-word interface descriptions are rejected (real IOS accepts a full string).

8. **Router CLI `ping` does not fill `PingResult.rtts`.** The round-trip time list of router-originated pings stays empty; the displayed ping output is unaffected (PC pings do record RTTs).

9. **Connected routes of admin-down interfaces remain listed.** `show ip route` and device state keep the connected routes of administratively down interfaces; real IOS removes them from the routing table.

10. **Malformed `ip address`/`ip route` values are now rejected up front, but `ip route` syntax and `ip address` mask strictness still differ from IOS.** Bad octets, malformed prefixes, and unknown next hops/ports return `% Invalid input detected at '^' marker.` like real IOS (nothing is stored). Still divergent: `ip route` takes one `a.b.c.d/len` prefix instead of IOS's separate `network mask`; a next hop is stored regardless of reachability (real IOS rejects an unreachable next hop); and `ip address` masks are checked for octet range but not contiguity, so a degenerate `0.0.0.0` mask is accepted and yields a `0.0.0.0/0` connected route.

11. **`exit` at user EXEC is a silent no-op.** Real IOS logs the session out on `exit` from user EXEC; the simulator keeps the session open and leaves the prompt unchanged.

12. **Physical shutdown does not gate subinterface traffic.** `shutdown Gi0/0` only brings the physical interface down; `Gi0/0.10` keeps sending and receiving tagged traffic, because each subinterface is its own interface with its own admin state. Real IOS brings every subinterface down with its physical port.

13. **Subinterfaces carry their own derived MAC address.** Every interface (subinterfaces included) derives a deterministic MAC from its full name, so `Gi0/0.10` and `Gi0/0` have different MACs. Real IOS subinterfaces normally share the physical port's MAC.

14. **`show running-config` renders subinterfaces as their own blocks, but coverage stays partial.** A subinterface with an address shows `interface Gi0/0.10`, its `encapsulation dot1Q <vlan>`, and its `ip address`; still divergent: an up subinterface with no IP address is omitted from the output entirely (even right after `encapsulation dot1Q` — real IOS lists every created subinterface), the `encapsulation dot1Q <vlan> native` form is not modeled, and the encapsulation line reflects the derived binding (see below) rather than a literal command history.

15. **Subinterfaces bind to their VLAN without an `encapsulation` command.** `interface Gi0/0.10` is bound to VLAN 10 as soon as the subinterface exists — the dot1Q binding derives from the name, so `ip address` alone makes it carry VLAN 10 traffic, and `encapsulation dot1Q 10` merely confirms a binding (a mismatched id is rejected). Real IOS requires `encapsulation dot1Q 10` before the subinterface carries tagged frames.

16. **DHCP is a four-message simplification.** The client/server exchange is DISCOVER → OFFER → REQUEST → ACK only; there is no T1/T2 renewal timer (leases refresh on the next REQUEST, expiry is lazy at `getState()`), no DHCP relay, no options beyond mask and default-router, and allocation takes the lowest free host excluding router interface addresses. The lease lifetime is `LEASE_TIME_MS` of virtual time.

17. **OSPF has no DBD/LSU/SPF.** Adjacency is hello-only, and each hello carries the sender's OSPF-enabled networks; neighbors install those prefixes with the advertising neighbor's address as the next hop. There is no area topology database, no DR/BDR election, no multi-area, and no equal-cost multipath. `show ip ospf neighbor` always reports `FULL` for a learned neighbor.

18. **STP is a deterministic topology model, not a BPDU FSM.** Port roles are computed from the neighbor bridge ids each switch has heard (lowest id wins ties), convergence is event-driven on link changes and role changes, and the port roles are `root`/`designated`/`blocking` (no listening/learning timers, no per-VLAN STP). Blocking ports drop data frames but still receive BPDUs.

19. **L3 switch SVIs are router-like interfaces on a switch.** `interface Vlan<id>` + `ip address` creates an SVI; inter-VLAN routing happens in the switch model (ARP + per-SVI MAC). There is no `ip routing` toggle, no static routes on the switch, and the first ping through cold SVIs can lose its first echoes while ARP resolves (a real first-ping warm-up).

20. **Servers expose services as state, not as traffic.** A server's `dns`/`http`/`dhcp` service is a switchable flag (`service <name> on`) that labs verify through device state; there is no simulated HTTP or DNS request/response.

21. **Wireless association replaces the 802.11 join.** A laptop's `Radio0` port links to the AP's `Radio0` and the AP relays frames between that radio and its wired uplink, but only for MACs that are associated (`associate <mac>`) while the radio is on and an SSID is set. There are no beacons, channels, rates, or 802.11 frames, and the AP carries no VLAN configuration.

22. **The firewall NAT-overloads TCP/UDP, not ICMP.** Interfaces marked `ip nat inside`/`outside` translate a transit TCP/UDP packet's source to the outside interface address with a deterministically allocated port (first 1024, then sequential); replies are translated back through the recorded entry. There is no address-pool NAT, no static mappings, and ICMP transits untranslated — PAT only makes sense where ports exist.

23. **Offline support caches the app shell and hashed assets only.** A production build registers a service worker that caches the shell, the manifest, the icons, and the hash-named assets under `/assets/`. It never caches account, progress, or any cross-origin (Supabase) traffic, and it is not registered in development. The first visit must be online; later deploys replace the cache because every asset URL changes.

24. **Transport is a probe, not a session.** A TCP check sends a single SYN and counts a SYN+ACK as reachable; a UDP check sends one datagram and counts the reply. There is no three-way handshake state, no retransmission, no data transfer, and no congestion control. Server services map to listeners (HTTP → TCP 80, DNS → TCP+UDP 53, DHCP → UDP 67); a port with no running service stays silent. Probes time out on virtual time (1000 ms), so outcomes are deterministic.

25. **ACLs can match a destination port.** Extended ACL rules accept a destination-port field (CLI form `deny port tcp <src> <dst> <port>`) that matches tcp/udp destination ports; port-specific rules never match ICMP. The connectivity check also accepts `expect: "fail"`, so a lab can require that a probe be blocked.
