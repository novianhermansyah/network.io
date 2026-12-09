# Lab authoring guide (`netlab/1`)

Network.io labs are portable JSON documents: a topology, starter
configuration, ordered learning objectives, and an auto-check per
objective. The lab engine grades each objective red/green against the
running simulation as the learner works. This guide is the complete
reference for authoring lab files — whether you build them in the app's
author view or hand-edit the JSON.

Three working examples ship with the app in [`content/en/labs/`](../content/en/labs):
`success-criterion-inter-vlan.json`, `vlan-basics.json`, and
`static-routing.json`. When in doubt, copy one and adapt it.

## Authoring workflow

### In the app (author view)

1. **Build the topology** in the 3D sandbox: place devices, cable them
   port to port. The lab export snapshots the *current* sandbox topology
   (devices, placement, and links).
2. **Open the Lab tab, Author view.** Set the title (and optional
   description), then add objectives:
   - **Capture from device** — "configure the device right once, capture
     the answer." Select a device in the scene, pick a suggested path
     (or type one), and capture: the current value at that path becomes
     an `eq` check (or an `exists` check when the leaf is missing).
   - **Manual** — type a path with an op and value, or add a
     connectivity objective with `from`/`to` device ids.
3. **Export lab JSON** — downloads a validated `netlab/1` file named
   after the title. Exports run through the validator first, so a
   downloaded file always re-imports cleanly.

### Hand-editing the JSON

The exported file is plain JSON — edit it in any editor. A few things
are only authorable this way (the author view preserves them on export
but does not edit them):

- **`initialConfig`** — CLI lines applied device-by-device, in order,
  when the lab starts. Use it to pre-configure the parts the lab is not
  about (e.g. give the PCs addresses so the learner only configures the
  router).
- **`hints`** — optional per-objective hints (`{ "for": <objectiveId>,
  "text": ... }`) the learner can reveal in the run view.
- **Optional `meta` fields** — `author`, `difficulty`, `tags`, and any
  unknown future fields ride through the author view untouched.

Objective guide text (`objectives[].text`) is multi-line and preserved
verbatim — write real instructions, not one-liners.

### Import

**Import lab JSON** loads a file: it is parsed and validated, and every
problem is shown verbatim. A valid file re-seeds the author form and
loads into the Lab run view for grading.

## Anatomy of a lab document

```json
{
  "schema": "netlab/1",
  "meta": {
    "title": "VLAN Basics: PC-to-PC Connectivity",
    "author": "your name",
    "difficulty": 1,
    "tags": ["vlan"]
  },
  "topology": {
    "devices": [
      { "id": "PC-A", "kind": "pc", "cell": [0, 0] },
      { "id": "SW1", "kind": "switch", "cell": [1, 0] }
    ],
    "links": [
      { "a": { "deviceId": "PC-A", "port": "Eth0" },
        "b": { "deviceId": "SW1", "port": "Gi0/1" } }
    ]
  },
  "initialConfig": {
    "PC-A": ["ip address 10.0.10.10 255.255.255.0"]
  },
  "objectives": [
    {
      "id": "access-vlan-10",
      "title": "Put SW1 Gi0/1 in VLAN 10",
      "text": "Multi-line guide text shown to the learner...",
      "check": {
        "type": "config-match",
        "device": "SW1",
        "path": "interfaces[Gi0/1].accessVlan",
        "op": "eq",
        "value": 10
      }
    }
  ],
  "hints": [
    { "for": "access-vlan-10", "text": "One hint per objective id." }
  ]
}
```

- `schema` — must be exactly `"netlab/1"`.
- `meta` — `title` (required), `author`, `difficulty` (integer 1–5),
  `tags` (array of strings); all but `title` optional.
- `topology.devices` — unique `id`, `kind` (`"pc"`, `"switch"`,
  `"router"`), `cell` (`[x, y]` placement), optional `rot` (`0`, `90`,
  `180`, `270`).
- `topology.links` — each endpoint is `{ "deviceId", "port" }` and must
  reference a declared device.
- `initialConfig` — device id → CLI line array (device ids must exist).
- `objectives` — ordered; each has a unique `id`, `title`, multi-line
  `text`, and one `check`. Verdicts track the checks in this order.
- `hints` — `{ "for", "text" }`; `for` must name an objective id.

## The three check types

Every objective pins exactly one check. There are three kinds:

### `connectivity`

```json
{ "type": "connectivity", "from": "PC-A", "to": "PC-B" }
```

Runs a real `ping` from the `from` device's CLI to the `to` device's
current IP address and passes when the output contains
`Success rate is 100 percent`. For transport reachability, set `proto`
to `"tcp"` or `"udp"` and add `port` (1–65535); the check then runs a
real probe and passes only when a reply comes back:

```json
{ "type": "connectivity", "from": "PC1", "to": "SRV1", "proto": "tcp", "port": 80 }
```

Pins: the `to` device must be a PC, laptop, or server; `from` must be a
PC, laptop, server, or router (for `proto: "icmp"`). A transport check
requires the target service to be running (e.g. `service http on` on the
server) — a closed port stays silent and the check stays red. `icmp`
must not carry a `port`.

### `config-match`

```json
{
  "type": "config-match",
  "device": "R1",
  "path": "interfaces[Gi0/0.10].encapVlan",
  "op": "eq",
  "value": 10
}
```

A structured predicate over the device's current state. The
`config-match` name signals *authorial intent*: the check asserts a
configuration fact (addressing, VLAN binding, routes).

### `state`

```json
{
  "type": "state",
  "device": "R1",
  "path": "interfaces[Gi0/0.10].up",
  "op": "eq",
  "value": true
}
```

Evaluated exactly like `config-match` — the two are identical by design
and the distinction is purely authorial intent. Use `state` for live
simulation state (interface `up`, ARP cache, MAC table) and
`config-match` for configuration.

## Field paths (the `netlab/1` path grammar)

`config-match` and `state` paths resolve over the device's `getState()`
JSON — the same mirror the `show` commands render. The grammar:

- Paths are **dot-separated segments**: `hostname`, `interfaces`,
  `routes`.
- A segment may carry a **bracket key**: `interfaces[Gi0/1]` selects,
  from the array at that segment, the entry whose **`port` field**
  equals the key. This works uniformly on switches and routers, and the
  key may itself contain dots (`Gi0/0.10` is one key, not two segments).
- A bracketed segment may be followed by more segments: the row's
  fields, e.g. `interfaces[Gi0/1].mode`.
- Resolution never throws. An unknown or malformed path simply reports
  "not found" and the check fails.
- **`null` is a value.** A path that resolves to `null` has been *found*
  (`allowedVlans: null` means ALL; `encapVlan: null` means a physical
  interface). Only a missing property or a missing `interfaces[]` row is
  "not found".

### Vocabulary table

| Path | Device kind | Resolves to | Example |
| --- | --- | --- | --- |
| `hostname` | switch, router | Device hostname (string) | `hostname` `matches` `"^R[0-9]"` |
| `ip` | pc | Configured IPv4 address (string) or `null` | `ip` `eq` `"10.0.10.10"` |
| `mask` | pc | Configured subnet mask or `null` | `mask` `eq` `"255.255.255.0"` |
| `gateway` | pc | Default gateway or `null` | `gateway` `eq` `"10.0.10.1"` |
| `arp` | pc | ARP cache: array of `{ ip, mac }` | `arp` `exists` |
| `macTable` | switch | MAC table: array of `{ mac, port, vlan, expiresAt }` | `macTable` `exists` |
| `routes` | router | RIB snapshot: array of `{ prefix, via }` | `routes` `contains` `{ "prefix": "10.0.2.0/24", "via": "via 10.0.12.2" }` |
| `interfaces[Gi0/1]` | switch, router | The whole `interfaces[]` row with `port` `"Gi0/1"` | `interfaces[Gi0/1]` `exists` |
| `interfaces[Gi0/1].mode` | switch | `"access"` or `"trunk"` | `interfaces[Gi0/1].mode` `eq` `"trunk"` |
| `interfaces[Gi0/1].accessVlan` | switch | Access VLAN id (number) | `interfaces[Gi0/1].accessVlan` `eq` `10` |
| `interfaces[Gi0/1].allowedVlans` | switch | Trunk allowed VLAN ids (array of numbers), or `null` = ALL | `interfaces[Gi0/1].allowedVlans` `contains` `20` |
| `interfaces[Gi0/0.10].ip` | router | Subinterface IPv4 address (string) or `null` | `interfaces[Gi0/0.10].ip` `eq` `"10.0.10.1"` |
| `interfaces[Gi0/0.10].encapVlan` | router | dot1Q VLAN binding (number); `null` on physical interfaces | `interfaces[Gi0/0.10].encapVlan` `eq` `10` |
| `interfaces[Gi0/0.10].up` | router | Admin state: `true` up, `false` shutdown | `interfaces[Gi0/0.10].up` `eq` `true` |

Row shapes for reference: switch `interfaces[]` rows carry
`{ port, mode, accessVlan, allowedVlans }`; router `interfaces[]` rows
carry `{ port, ip, mask, up, encapVlan }` — so `interfaces[Gi0/0].ip`,
`interfaces[Gi0/0].mask`, and `interfaces[Gi0/0].up` address a physical
router port the same way, and `interfaces[Gi0/1].mask` / `up` on the
router follow the same grammar. Arrays (`arp`, `macTable`, `routes`,
`allowedVlans`) are terminal values: check them with `contains`, `eq`,
or `exists` as a whole. One caveat: whole-row `contains` on `macTable`
also compares the volatile `expiresAt` timestamp, so the only stable
MAC-table objective in `netlab/1` is `exists`.

## The five ops

| Op | Passes when | Notes |
| --- | --- | --- |
| `eq` | The value deep-equals `value` | Strict structural equality — `10` is not `"10"`; arrays and objects compare element by element |
| `contains` | An array holds a member deep-equal to `value`, or a string contains `value` as a substring | **Pinned rule:** `allowedVlans: null` means ALL — ALL contains everything |
| `matches` | A string value matches the RegExp in `value` | `value` must be a string pattern; an invalid pattern fails the check |
| `exists` | The path resolves to a defined value | No `value` needed; `null` counts as existing |
| `gte` | The numeric value is `>=` the numeric `value` | Both sides must be numbers |

`value` is required for every op except `exists`. An op without its
value fails with `op '...' requires a value` rather than guessing.

## The `netlab/1` compatibility promise

`netlab/1` is the frozen community file format:

- **Check paths are stable.** Every path and meaning in the vocabulary
  table above is pinned; labs written against it keep grading the same.
- **Evolution is add-only.** Future versions may add new *optional*
  fields. Existing documents keep validating and keep working — a lab
  written today never breaks tomorrow.
- **Unknown fields are ignored but preserved.** The validator never
  rejects a field it does not know, and such fields survive an
  import→export round trip: the run view's export returns the loaded
  document, and the author view spreads the loaded fields (`meta`
  extras, device `rot`, unknown fields everywhere) under its form
  fields.

## Validation

`parseLab` validates the *shape* of a document: schema id, field types,
enums (`kind`, `rot`, `difficulty` 1–5, `proto` `"icmp"|"tcp"|"udp"`, and `port` required for tcp/udp), unique
device and objective ids, and referential integrity — link endpoints,
`initialConfig` keys, `check.device`, connectivity `check.from` and
`check.to`, and hint `for` must all name declared devices/objectives.
Check `path` strings are opaque here; their grammar belongs to the check
engine (above).

Validation failure throws `LabValidationError` listing **every** problem
in one pass — a document is never partially loaded. The import button
shows those errors verbatim.

Documents are also size-bounded: `MAX_LAB_CHARS` (1 MiB) caps the import
button before it reads a file, and `parseLab` rejects an oversized raw
string. `meta.formatVersion` (optional, positive integer) records which
minor format revision a document was written against so future readers
can warn instead of fail on newer documents — it is validated but has
no behaviour today.

On lab start, `initialConfig` lines run in order per device; any output
on a line is surfaced as that device's config error — a clean lab boots
with none.

## Sharing labs with others (external labs)

Lab files are self-contained, so sharing one is sharing JSON. What
already works today:

- **A file**: send `my-lab.json`; the recipient uses **Import lab JSON**
  in the Lab tab. The file is validated before it loads, and nothing
  runs until the user chooses it.
- **A gist / static host**: the same JSON served at any URL is the same
  lab. The recipient downloads it and imports it — no server code.
- **Permalinks**: every lab is deterministic, so the same document always
  boots the same world.

What a lab file may contain, and what it must never assume:

- **Topology and `initialConfig` only.** `initialConfig` is a list of CLI
  lines, so it can only configure the lab's own devices through the same
  commands a learner could type. There is no hook for running arbitrary
  script, reading storage, or making network calls.
- **Only the eight device kinds** in `DEVICE_KINDS` (`pc`, `switch`,
  `router`, `firewall`, `ap`, `server`, `cloud`, `laptop`) — the error
  message enumerates them, so a future reader always sees the real list.
- **No hidden answers.** Checks read configuration/state only; hints are
  plain text under `hints`.

### Loading from a URL

The Lab tab's **Load from URL** accepts any `http(s)` link to a
`netlab/1` document (a gist raw link, a static host, a CDN). The body
goes through the exact same checks as a file import — size guard first
(`MAX_LAB_CHARS`), then `parseLab`. A URL import has no registry pin, so
the panel shows the body's SHA-256 and labels the lab **unverified**:
compare that hash against a registry entry before trusting it long-term.

### Registries (`netlabs-registry/1`)

Anyone can host a registry: a static JSON file listing labs. The Lab
tab's **Browse registry** takes its URL, lists the entries, and loads
one on click. Shape:

```json
{
  "schema": "netlabs-registry/1",
  "labs": [
    {
      "id": "vlan-basics",
      "title": "VLAN basics",
      "url": "./labs/vlan-basics.json",
      "sha256": "…64 lowercase hex characters…",
      "author": "…",
      "formatVersion": 1,
      "tags": ["vlan"]
    }
  ]
}
```

- `url` is absolute, or relative to the registry's own URL.
- `sha256`, when present, is enforced: the fetched bytes must hash to it
  or the lab is refused (`integrity check failed`). Entries without it
  load but are labelled **unpinned** — shown, never hidden.
- The registry is validated in one pass (wrong schema id, duplicate ids,
  malformed entries all reported together).

A registry is a discovery aid, not a trust anchor: whoever hosts it can
change the `sha256` at will. Pin entries you care about in a registry you
control, and compare hashes across sources when in doubt.

### Trusting a lab you did not write

Import is a deliberate, local action: nothing downloads or runs a lab on
its own. When you import someone else's file, skim it first — the whole
document is human-readable JSON, and the sections above are the complete
list of what it can do. A lab can *instruct* a learner to type anything;
it can only *execute* `initialConfig` CLI lines against its own devices.

## Grading and probe side effects

What a check may and may not do is pinned:

> Checks are read-only over configuration/topology; connectivity probes
> are real traffic — they advance the virtual clock and fill ARP caches;
> determinism means identical request sequences replay identically.

In practice: `config-match`/`state` never change anything — they only
read the device state mirror. A `connectivity` check sends actual
frames: it is attributed exactly like a learner-typed `ping`, including
its ARP and virtual-clock traces. Determinism is about replay: the same
sequence of requests (learner commands *and* check evaluations) always
produces the same snapshots.

## Export/import workflow (summary)

1. Author in the app (capture or manual) and/or hand-edit the JSON.
2. **Export lab JSON** — validates first, then downloads the file.
3. Share the file; learners use **Import lab JSON**.
4. The run view boots the lab (topology + `initialConfig`), shows the
   objectives and hints, and keeps every verdict live-red/green as the
   learner configures and tests.

The shipped samples in [`content/en/labs/`](../content/en/labs) are the fastest way to learn
the format — open one side by side with this guide.
