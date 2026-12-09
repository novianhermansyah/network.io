# Device-model API reference

This reference documents the public contracts a device model implements and
the engine services it receives. It is accurate to `src/core/` as of the P3
release; if source and this page disagree, the source wins — please open a PR
to fix the page.

Related reading: [divergences from real IOS](divergences.md) (why the model
behaves the way it does), [lab authoring](lab-authoring.md) (how device state
becomes a graded objective).

## Layering

```
SimulationEngine            virtual clock + event queue + device/link registry
  └── Link                  fixed-latency delivery between two ports
  └── DeviceModel           one simulated device (Pc, Switch, Router)
        └── DeviceContext   services handed to the device on attach
```

Everything runs synchronously on one thread. The Web Worker
(`src/core/worker/`) is a transport around `SimHost`; it adds no semantics.
`SimHost` is also what tests drive directly — no DOM, no timers, no network.

## `DeviceModel`

```ts
interface DeviceModel {
  readonly id: string;
  readonly kind: DeviceKind;      // "pc" | "switch" | "router"
  readonly ports: PortInfo[];     // [{ id: PortId }, ...]
  attach(ctx: DeviceContext): void;
  onFrame(port: PortId, frame: EthernetFrame): void;
  onLinkState(port: PortId, up: boolean): void;
  getState(): unknown;
}
```

| Member | Contract |
|---|---|
| `id` | Unique within one engine. `addDevice` throws on a duplicate. |
| `kind` | Drives `createDevice` and the snapshot's `kind` field. |
| `ports` | Fixed at construction. The engine only routes to ports you list; a port that is not in `ports` can still be linked, but nothing will read the link's `peer` correctly — list every port you intend to use. |
| `attach` | Called exactly once by `addDevice`, immediately, before any frame can arrive. Capture `ctx` here; do nothing that assumes a link exists. |
| `onFrame` | Called at `now() + linkLatency` when a peer sends a frame to one of your ports. |
| `onLinkState` | Called when a link to `port` goes up or down (`Link.setUp`). May be called before/after attach-ordering matters — do not assume frames stop arriving synchronously with this callback. |
| `getState` | Pure read of device state as JSON-serializable data. Called per snapshot, so it must be cheap and side-effect free. |

### `DeviceContext`

```ts
interface DeviceContext {
  readonly deviceId: string;
  now(): number;                                       // virtual ms
  send(port: PortId, frame: EthernetFrame): void;      // silently drops if unlinked
  schedule(delayMs: number, run: () => void): void;    // virtual-time timer
  log(msg: string): void;
}
```

- **`now()`** returns virtual simulation time in milliseconds. It never
  advances on its own — the host advances it via `advance(ms)` (the app's UI
  driver ticks 250 ms; tests call `advance` explicitly).
- **`send`** hands the frame to the link attached to `port`. If the port has no
  link, or the link is down, the frame is dropped with no error. Incrementing
  `frame.forwardCount` and the hop limit happen inside `Link.deliver`.
- **`schedule`** queues `run` after `delayMs` of virtual time. Timers are
  deterministic: equal delays fire in scheduling order, and nothing fires for
  a delay longer than the advance window.
- **`log`** appends to the engine log; `SimHost` returns new entries to the
  client and snapshots do not include them.

### Determinism rules

1. Never read wall-clock time (`Date.now`, `performance.now`) inside a device.
   Use `ctx.now()`.
2. Never use `Math.random()` for anything observable. Derive stable ids from
   inputs instead — `deriveMac(deviceId, portId)` (`src/core/types.ts`) is the
   canonical example: FNV-1a over `"${deviceId}/${portId}"`.
3. Iteration order is observable. Prefer arrays/maps populated in a defined
   order; tie-break elections by lowest id, never by insertion accident.
4. Never create a self-rescheduling timer that has no terminating condition —
   `drain()` throws after `MAX_EVENTS_PER_DRAIN` (1,000,000) events. This is a
   bug guard, not a limit to design around.
5. `DeviceContext.advance` exists only on the CLI command context, never on
   `DeviceContext`. Do not try to run nested simulation from a frame handler.

## Frames

```ts
interface EthernetFrame {
  kind: "ethernet";
  srcMac: Mac;                  // "aa:bb:cc:dd:ee:ff"
  dstMac: Mac;                  // or "ff:ff:ff:ff:ff:ff"
  vlan: number | null;          // null = untagged
  forwardCount: number;         // hop counter, engine-owned
  payload:
    | ArpPacket
    | Ipv4Packet      // proto: "icmp" (IcmpEcho) | "tcp" (TcpSegment) | "udp" (UdpDatagram)
    | DhcpMessage
    | OspfHello
    | Bpdu;
}
```

`src/core/frame.ts` is the union you extend for a new protocol. The existing
models show the pattern: read `frame.dstMac`, check `frame.payload.kind`,
branch, and either `ctx.send(...)` a reply or forward.

A device that forwards a frame *must* pass the same `EthernetFrame` object
back through `ctx.send`; the link mutates `forwardCount` on delivery. Never
construct a synthetic frame when forwarding; build a new one only when you are
the origin.

## Links and latency

`Link` (`src/core/link.ts`) is bidirectional and fixed-latency
(`LINK_LATENCY_MS = 1` by default, configurable per link via
`addLink(a, b, { latencyMs })`). A frame over `MAX_FRAME_HOPS = 32` deliveries
is dropped with a `"frame dropped: hop limit"` log entry — this is what keeps
a cabled loop from hanging the engine in the absence of a blocking port.

## State snapshots

`snapshot(engine)` (`src/core/snapshot.ts`) returns:

```ts
interface SimSnapshot {
  now: number;
  devices: {
    id: string;
    kind: DeviceKind;
    state: unknown;          // VERBATIM getState() output
    ports: { id: PortId; up: boolean; peer: EndpointRef | null }[];
  }[];
}
```

`state` is exactly what your `getState()` returned — it is not filtered,
cloned for safety, or normalized. Lab checks (`src/lab/checks.ts`) read it by
JSON path, so **your state shape is a public contract**. Adding a field is
fine; renaming or removing one can break published labs. Prefer adding.

`ports` is derived from the engine's links, not from your model — `up` means
"the attached link is up", and `peer` is the far endpoint. A device does not
report its own ports here.

## Adding a CLI

The CLI registry (`src/core/cli/registry.ts`) is table-driven. A device
contributes `CommandDef`s via a `make*Cli` function (see
`src/core/cli/pcCommands.ts` for the smallest complete example):

```ts
interface CommandDef {
  pattern: string;          // "ip address <ip> <mask>"
  modes: CliMode[];         // "user" | "privileged" | "config" | "config-if"
  help: string;
  run(args, ctx): string | void;
}
```

- `<name>` parameters capture one raw token; literal tokens match a
  case-insensitive prefix, which gives IOS-style abbreviation for free.
- `run` returns output text, or `void` for commands that only change state.
- Register the CLI in `SimHost.addDevice` and (if you add a kind) in
  `createDevice` (`src/core/worker/factory.ts`).

Keep `run` free of simulation side effects beyond device mutation and the two
sanctioned calls (`ctx.advance` on the CLI path, device methods that schedule
through `DeviceContext`).

## Testing a new device

Drive the real seam, not a copy of it. The milestone tests show the pattern
(`tests/core/dhcp.test.ts` is a good compact example):

```ts
import { SimHost } from "../../src/core/worker/host";

const host = new SimHost();
host.handle({ id: 0, type: "init", topology: { devices: [...], links: [...] } });
host.handle({ id: 0, type: "cli", deviceId: "PC1", line: "ping 10.0.0.2" });
const snap = host.handle({ id: 0, type: "snapshot" }).snapshot;
```

Guidelines:

1. Advance virtual time explicitly (`{ type: "advance", ms }`); never `await`
   a timer. A test that depends on wall-clock duration is a flake.
2. Assert on structured `getState()` output, not CLI output text. CLI output
   is presentation and may change; state is a contract.
3. Cover the failure paths: unlinked port, administratively down interface,
   unknown neighbor, hop-limit drop, and a loop that must terminate.
4. Pin determinism: run the same sequence twice in one test and compare
   snapshots.

## Handy invariants

| Invariant | Where |
|---|---|
| A port has at most one link | `SimulationEngine.addLink` throws |
| Endpoints must be distinct | `SimulationEngine.addLink` throws |
| Duplicate device ids are rejected | `SimulationEngine.addDevice` throws |
| A dropped frame is silent unless it hit the hop limit | `Link.deliver` |
| State is verbatim, never filtered | `snapshot()` |
| Sim time only moves on demand | `SimulationEngine.advance/drain` |

If a change needs to break one of these, it is a design change — document it
in [divergences.md](divergences.md) in the same PR, as P0–P3 did.