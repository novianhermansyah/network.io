/**
 * P4 T5 — the 2D logical minimap's pure geometry.
 *
 * `logicalMap` is the whole contract: it projects store cells into an SVG
 * box, marks the selected node, and derives cables from the snapshot's port
 * peers — never from its own copy of the topology.
 */
import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import type { DeviceEntry } from "../../src/ui/state/topologyStore";
import { logicalMap } from "../../src/ui/scene/logicalMap";

function snapshotOf(
  links: [string, string, string, string][],
): SimSnapshot {
  const ports = new Map<
    string,
    { id: string; up: boolean; peer: { deviceId: string; port: string } | null }[]
  >();
  const push = (dev: string, port: string, peerDev: string, peerPort: string) => {
    const list = ports.get(dev) ?? [];
    list.push({ id: port, up: true, peer: { deviceId: peerDev, port: peerPort } });
    ports.set(dev, list);
  };
  for (const [aDev, aPort, bDev, bPort] of links) {
    push(aDev, aPort, bDev, bPort);
    push(bDev, bPort, aDev, aPort);
  }
  return {
    now: 0,
    devices: [...ports.entries()].map(([id, ps]) => ({
      id,
      kind: "pc" as const,
      state: { kind: "pc", ip: null, mask: null, gateway: null, arp: [], ipSource: "static" },
      ports: ps,
    })),
  };
}

function devices(
  cells: Record<string, [number, number]>,
): Record<string, DeviceEntry> {
  const out: Record<string, DeviceEntry> = {};
  for (const [id, cell] of Object.entries(cells)) {
    const kind = id.startsWith("SW") ? "switch" : id.startsWith("R") ? "router" : "pc";
    out[id] = { id, kind, cell };
  }
  return out;
}

describe("logicalMap", () => {
  it("returns an empty compact map when there are no devices", () => {
    const map = logicalMap({}, null, null);
    expect(map.nodes).toEqual([]);
    expect(map.edges).toEqual([]);
    expect(map.width).toBeGreaterThan(0);
    expect(map.height).toBeGreaterThan(0);
  });

  it("places a single device at the padded origin", () => {
    const map = logicalMap(devices({ "PC-1": [0, 0] }), null, null);
    expect(map.nodes).toHaveLength(1);
    expect(map.nodes[0]).toMatchObject({ id: "PC-1", kind: "pc", x: 24, y: 24 });
  });

  it("normalizes negative cells so the top-left device is at the origin", () => {
    const map = logicalMap(devices({ A: [-2, -1], B: [0, 0] }), null, null);
    const a = map.nodes.find((n) => n.id === "A")!;
    const b = map.nodes.find((n) => n.id === "B")!;
    expect([a.x, a.y]).toEqual([24, 24]);
    expect(b.x).toBeGreaterThan(a.x);
    expect(b.y).toBeGreaterThan(a.y);
  });

  it("grows the box with the spread of cells", () => {
    const one = logicalMap(devices({ A: [0, 0] }), null, null);
    const spread = logicalMap(devices({ A: [0, 0], B: [3, 2] }), null, null);
    expect(spread.width).toBeGreaterThan(one.width);
    expect(spread.height).toBeGreaterThan(one.height);
  });

  it("marks exactly the selected node", () => {
    const map = logicalMap(devices({ A: [0, 0], B: [1, 0] }), "B", null);
    expect(map.nodes.filter((n) => n.selected).map((n) => n.id)).toEqual(["B"]);
  });

  it("draws each cable once from the snapshot's peer links", () => {
    const map = logicalMap(
      devices({ A: [0, 0], B: [1, 0] }),
      null,
      snapshotOf([["A", "Eth0", "B", "Eth0"]]),
    );
    expect(map.edges).toHaveLength(1);
    expect(map.edges[0]).toMatchObject({ x1: 24, y1: 24, x2: 24 + 48, y2: 24 });
  });

  it("skips a cable whose peer device is gone", () => {
    const map = logicalMap(
      devices({ A: [0, 0] }),
      null,
      snapshotOf([["A", "Eth0", "GONE", "Eth0"]]),
    );
    expect(map.edges).toEqual([]);
  });

  it("has no edges without a snapshot", () => {
    expect(logicalMap(devices({ A: [0, 0], B: [1, 1] }), null, null).edges).toEqual([]);
  });
});