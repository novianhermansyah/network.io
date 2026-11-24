/**
 * The author view's export composition (`buildAuthorDoc`): the loaded
 * lab's fields — `meta` extras, device `rot`, unknown fields everywhere —
 * must survive an import→export round trip (the `netlab/1` compatibility
 * promise), with the form's fields as overrides.
 */
import { describe, expect, it } from "vitest";
import type { SimSnapshot } from "../../src/core/snapshot";
import type { EndpointRef } from "../../src/core/types";
import type { LabDoc } from "../../src/lab/schema";
import { parseLab } from "../../src/lab/schema";
import {
  buildAuthorDoc,
  type AuthorDraft,
} from "../../src/ui/panels/LabAuthorPanel";

/** A loaded lab carrying every optional field plus unknown extras. */
function loadedDoc(): LabDoc {
  return parseLab({
    schema: "netlab/1",
    futureTopLevel: { note: "unknown but preserved" },
    meta: {
      title: "Round trip",
      author: "Ada",
      difficulty: 3,
      tags: ["vlan"],
      description: "A lab with extras.",
      futureMeta: 42,
    },
    topology: {
      futureTopology: "kept",
      devices: [
        { id: "PC-A", kind: "pc", cell: [0, 0], rot: 90, icon: "laptop" },
        { id: "SW1", kind: "switch", cell: [1, 0] },
      ],
      links: [
        {
          a: { deviceId: "PC-A", port: "Eth0" },
          b: { deviceId: "SW1", port: "Gi0/1" },
          medium: "copper",
        },
      ],
    },
    initialConfig: { "PC-A": ["ip address 10.0.0.1 255.255.255.0"] },
    objectives: [
      {
        id: "obj-1",
        title: "One",
        text: "Do one.",
        difficulty: 2,
        check: {
          type: "config-match",
          device: "SW1",
          path: "hostname",
          op: "eq",
          value: "SW1",
        },
      },
    ],
    hints: [{ for: "obj-1", text: "A hint." }],
  });
}

/** The author form's seeded state after importing `doc` (zero edits). */
function seededDraft(doc: LabDoc): AuthorDraft {
  return {
    title: doc.meta.title,
    description: (doc.meta as { description?: string }).description ?? "",
    rows: doc.objectives.map((o) => ({
      id: o.id,
      title: o.title,
      text: o.text,
      check: o.check,
    })),
    hints: doc.hints ?? [],
    initialConfig: doc.initialConfig,
  };
}

/** The sandbox view of a booted lab: placement plus cabled port peers. */
function sandboxOf(doc: LabDoc): {
  devices: { id: string; kind: LabDoc["topology"]["devices"][number]["kind"]; cell: [number, number] }[];
  snapshot: SimSnapshot;
} {
  const devices = doc.topology.devices.map((d) => ({
    id: d.id,
    kind: d.kind,
    cell: [d.cell[0], d.cell[1]] as [number, number],
  }));
  const portsBy = new Map<
    string,
    { id: string; up: boolean; peer: EndpointRef | null }[]
  >();
  const addPort = (self: EndpointRef, peer: EndpointRef) => {
    const ports = portsBy.get(self.deviceId) ?? [];
    ports.push({ id: self.port, up: true, peer });
    portsBy.set(self.deviceId, ports);
  };
  for (const link of doc.topology.links) {
    addPort(link.a, link.b);
    addPort(link.b, link.a);
  }
  const snapshot = {
    now: 0,
    devices: doc.topology.devices.map((d) => ({
      id: d.id,
      kind: d.kind,
      state: {},
      ports: portsBy.get(d.id) ?? [],
    })),
  } as unknown as SimSnapshot;
  return { devices, snapshot };
}

describe("buildAuthorDoc", () => {
  it("round-trips an untouched import with every field preserved", () => {
    const loaded = loadedDoc();
    const sandbox = sandboxOf(loaded);
    const out = buildAuthorDoc(loaded, seededDraft(loaded), sandbox.devices, sandbox.snapshot);

    // The documented promise: author/difficulty/tags/rot/unknown fields
    // survive an import→export round trip.
    expect(out.meta.author).toBe("Ada");
    expect(out.meta.difficulty).toBe(3);
    expect(out.meta.tags).toEqual(["vlan"]);
    expect(out.topology.devices[0]).toHaveProperty("rot", 90);
    expect(out).toEqual(loaded);
  });

  it("lets the form fields override while the rest rides along", () => {
    const loaded = loadedDoc();
    const sandbox = sandboxOf(loaded);
    const draft = seededDraft(loaded);
    draft.title = "Renamed";
    draft.description = "New text";
    draft.rows[0] = { ...draft.rows[0], title: "Uno" };

    const out = buildAuthorDoc(loaded, draft, sandbox.devices, sandbox.snapshot);

    expect(out.meta.title).toBe("Renamed");
    expect((out.meta as { description?: string }).description).toBe("New text");
    expect(out.objectives[0].title).toBe("Uno");
    // The loaded extras are still there under the overrides.
    expect(out.meta.author).toBe("Ada");
    expect(out.meta).toHaveProperty("futureMeta", 42);
    expect(out.topology.devices[0]).toHaveProperty("rot", 90);
    expect(out.topology.devices[0]).toHaveProperty("icon", "laptop");
    expect(out.objectives[0]).toHaveProperty("difficulty", 2);
    expect(out).toHaveProperty("futureTopLevel");
  });

  it("drops a cleared description and keeps pruning hints/config", () => {
    const loaded = loadedDoc();
    const sandbox = sandboxOf(loaded);
    const draft = seededDraft(loaded);
    draft.description = "";
    // The objective is removed: its hint must not come back on export.
    draft.rows = [];

    const out = buildAuthorDoc(loaded, draft, sandbox.devices, sandbox.snapshot);

    expect(out.meta).not.toHaveProperty("description");
    expect(out.meta.author).toBe("Ada");
    expect(out.hints).toBeUndefined();
  });
});
