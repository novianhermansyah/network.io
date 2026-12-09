import { describe, expect, it } from "vitest";
import { MAX_LAB_CHARS, LabValidationError, parseLab } from "../../src/lab/schema";

/** A minimal valid netlab/1 document (meta + 2 devices + 1 link + 1 objective). */
function minimalLab(): Record<string, any> {
  return {
    schema: "netlab/1",
    meta: { title: "First lab" },
    topology: {
      devices: [
        { id: "pc-a", kind: "pc", cell: [0, 0] },
        { id: "sw1", kind: "switch", cell: [1, 0] },
      ],
      links: [{ a: { deviceId: "pc-a", port: "eth0" }, b: { deviceId: "sw1", port: "Gi0/1" } }],
    },
    objectives: [
      {
        id: "obj-1",
        title: "Cable the link",
        text: "Connect PC-A to the switch.",
        check: { type: "connectivity", from: "pc-a", to: "sw1" },
      },
    ],
  };
}

/** Run parseLab and return the LabValidationError it threw (fails the test otherwise). */
function expectValidationError(lab: unknown): LabValidationError {
  try {
    parseLab(lab);
  } catch (err) {
    expect(err).toBeInstanceOf(LabValidationError);
    return err as LabValidationError;
  }
  throw new Error("expected parseLab to throw LabValidationError, but it returned");
}

const NL = String.fromCharCode(10);

describe("parseLab", () => {
  it("parses a minimal valid lab", () => {
    const raw = minimalLab();
    const doc = parseLab(raw);
    expect(doc.schema).toBe("netlab/1");
    expect(doc.meta.title).toBe("First lab");
    expect(doc.topology.devices).toHaveLength(2);
    expect(doc.topology.devices[0].id).toBe("pc-a");
    expect(doc.topology.devices[0].kind).toBe("pc");
    expect(doc.topology.devices[0].cell).toEqual([0, 0]);
    expect(doc.topology.links).toHaveLength(1);
    expect(doc.topology.links[0].a).toEqual({ deviceId: "pc-a", port: "eth0" });
    expect(doc.objectives).toHaveLength(1);
    expect(doc.objectives[0].check).toEqual({ type: "connectivity", from: "pc-a", to: "sw1" });
  });

  it("accepts an optional meta.formatVersion", () => {
    const raw = minimalLab();
    raw.meta.formatVersion = 2;
    expect(parseLab(raw).meta.formatVersion).toBe(2);
    // Absent is fine — the field is strictly add-only.
    expect(parseLab(minimalLab()).meta.formatVersion).toBeUndefined();
  });

  it("rejects a malformed meta.formatVersion", () => {
    for (const bad of [0, -1, 1.5, "2", null]) {
      const raw = minimalLab();
      raw.meta.formatVersion = bad;
      const err = expectValidationError(raw);
      expect(err.errors.join(NL)).toContain("meta.formatVersion");
    }
  });

  it("names every supported device kind in the kind error", () => {
    const raw = minimalLab();
    raw.topology.devices[0].kind = "toaster";
    const err = expectValidationError(raw);
    const msg = err.errors.join(NL);
    for (const kind of ["pc", "switch", "router", "firewall", "ap", "server", "cloud", "laptop"]) {
      expect(msg).toContain(`"${kind}"`);
    }
    expect(msg).not.toContain('must be "pc", "switch", or "router"');
  });

  it("rejects an oversized lab document string", () => {
    const err = expectValidationError("x".repeat(MAX_LAB_CHARS + 1));
    expect(err.errors[0]).toContain(String(MAX_LAB_CHARS));
  });

  it("parses a lab with every optional field", () => {
    const raw = minimalLab();
    raw.meta = {
      title: "Full lab",
      author: "Ada",
      difficulty: 3,
      tags: ["vlan", "trunking"],
    };
    raw.topology.devices[0].rot = 90;
    raw.topology.devices[1].rot = 270;
    raw.initialConfig = { "pc-a": ["enable", "hostname pc-a"] };
    raw.hints = [{ for: "obj-1", text: "Use a straight-through cable." }];
    const doc = parseLab(raw);
    expect(doc.meta.difficulty).toBe(3);
    expect(doc.meta.tags).toEqual(["vlan", "trunking"]);
    expect(doc.topology.devices[1].rot).toBe(270);
    expect(doc.initialConfig).toEqual({ "pc-a": ["enable", "hostname pc-a"] });
    expect(doc.hints).toEqual([{ for: "obj-1", text: "Use a straight-through cable." }]);
  });

  it("invalid_lab_rejected_cleanly", () => {
    // Bad schema id + unknown check type + missing objective text + an
    // unsupported proto must all land in ONE LabValidationError; nothing
    // is loaded partially.
    const raw = minimalLab();
    raw.schema = "netlab/2";
    raw.objectives = [
      {
        id: "obj-1",
        title: "Broken check",
        check: { type: "frobnicate", device: "sw1", path: "hostname" },
      },
      {
        id: "obj-2",
        title: "Bad proto",
        text: "Ping across.",
        check: { type: "connectivity", from: "pc-a", to: "sw1", proto: "sctp" },
      },
    ];
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(4);
    expect(err.errors.some((e) => e.includes("schema"))).toBe(true);
    expect(err.errors.some((e) => e.includes("objectives[0].check.type"))).toBe(true);
    expect(err.errors.some((e) => e.includes("objectives[0].text"))).toBe(true);
    expect(err.errors.some((e) => e.includes("objectives[1].check.proto"))).toBe(true);
    expect(err.message).toContain("schema");
  });

  it("transport connectivity checks need a valid port", () => {
    // tcp/udp is accepted, but only WITH a port 1-65535.
    const raw = minimalLab();
    raw.objectives = [
      {
        id: "obj-1",
        title: "Transport",
        text: "Reach the web server.",
        check: { type: "connectivity", from: "pc-a", to: "sw1", proto: "tcp" },
      },
    ];
    const err = expectValidationError(raw);
    expect(err.errors.some((e) => e.includes("objectives[0].check.port"))).toBe(true);

    // A valid transport check parses; icmp must not carry a port.
    const valid = minimalLab();
    valid.objectives = [
      {
        id: "obj-1",
        title: "Transport",
        text: "Reach the web server.",
        check: { type: "connectivity", from: "pc-a", to: "sw1", proto: "tcp", port: 80 },
      },
    ];
    expect(parseLab(valid).objectives[0].check).toEqual({
      type: "connectivity",
      from: "pc-a",
      to: "sw1",
      proto: "tcp",
      port: 80,
    });

    const badIcmp = minimalLab();
    badIcmp.objectives = [
      {
        id: "obj-1",
        title: "Transport",
        text: "Ping.",
        check: { type: "connectivity", from: "pc-a", to: "sw1", port: 80 },
      },
    ];
    const err2 = expectValidationError(badIcmp);
    expect(err2.errors.some((e) => e.includes("objectives[0].check.port"))).toBe(true);
  });

  it("objective text is required and preserved verbatim", () => {
    // Missing text is a validation error...
    const missing = minimalLab();
    delete missing.objectives[0].text;
    const err = expectValidationError(missing);
    expect(err.errors.some((e) => e.includes("objectives[0].text"))).toBe(true);

    // ...and when present it is preserved exactly, whitespace and all.
    const verbatim = "  Line one\n\n\tLine two indented\nTrailing newline preserved.\n";
    const ok = minimalLab();
    ok.objectives[0].text = verbatim;
    expect(parseLab(ok).objectives[0].text).toBe(verbatim);
  });

  it("rejects duplicate device ids", () => {
    const raw = minimalLab();
    raw.topology.devices[1].id = "pc-a";
    const err = expectValidationError(raw);
    expect(err.errors.some((e) => e.includes("topology.devices[1].id") && e.includes("pc-a"))).toBe(true);
  });

  it("rejects a link that references an unknown device", () => {
    const raw = minimalLab();
    raw.topology.links[0].b.deviceId = "ghost";
    const err = expectValidationError(raw);
    expect(
      err.errors.some((e) => e.includes("topology.links[0].b.deviceId") && e.includes("ghost")),
    ).toBe(true);
  });

  it("rejects a hint that references an unknown objective id", () => {
    const raw = minimalLab();
    raw.hints = [{ for: "obj-99", text: "Keep trying." }];
    const err = expectValidationError(raw);
    expect(err.errors.some((e) => e.includes("hints[0].for") && e.includes("obj-99"))).toBe(true);
  });

  it("rejects checks and initialConfig that reference unknown devices", () => {
    for (const check of [
      { type: "config-match", device: "ghost", path: "hostname", op: "eq", value: "sw1" },
      { type: "state", device: "ghost", path: "interfaces[Gi0/1].mode", op: "eq", value: "access" },
    ]) {
      const raw = minimalLab();
      raw.objectives[0].check = check;
      raw.initialConfig = { ghost: ["hostname ghost"] };
      const err = expectValidationError(raw);
      expect(err.errors).toHaveLength(2);
      expect(
        err.errors.some((e) => e.includes("objectives[0].check.device") && e.includes("ghost")),
      ).toBe(true);
      expect(err.errors.some((e) => e.includes('initialConfig["ghost"]') && e.includes("ghost"))).toBe(
        true,
      );
    }
  });

  it("rejects connectivity from/to that reference unknown devices", () => {
    // A typo'd endpoint must fail validation at import time — not grade
    // red forever inside a loaded lab.
    const badFrom = minimalLab();
    badFrom.objectives[0].check = { type: "connectivity", from: "ghost", to: "pc-a" };
    const fromErr = expectValidationError(badFrom);
    expect(
      fromErr.errors.some((e) => e.includes("objectives[0].check.from") && e.includes("ghost")),
    ).toBe(true);

    const badTo = minimalLab();
    badTo.objectives[0].check = { type: "connectivity", from: "pc-a", to: "PC-Bb" };
    const toErr = expectValidationError(badTo);
    expect(
      toErr.errors.some((e) => e.includes("objectives[0].check.to") && e.includes("PC-Bb")),
    ).toBe(true);

    // Collect-all style: both bad endpoints land in one error listing.
    const bothBad = minimalLab();
    bothBad.objectives[0].check = { type: "connectivity", from: "ghost", to: "ghostr" };
    const bothErr = expectValidationError(bothBad);
    expect(bothErr.errors).toHaveLength(2);
  });

  it("rejects a non-array hints value with a single (got ...) wrap", () => {
    const raw = minimalLab();
    raw.hints = 5;
    const err = expectValidationError(raw);
    expect(err.errors).toEqual(["hints: must be an array (got 5)"]);
  });

  it("accepts config-match and state checks that reference known devices", () => {
    const raw = minimalLab();
    raw.objectives[0].check = { type: "config-match", device: "sw1", path: "hostname", op: "eq", value: "sw1" };
    raw.objectives.push({
      id: "obj-2",
      title: "Port up",
      text: "Bring the port up.",
      check: { type: "state", device: "sw1", path: "interfaces[Gi0/1].up", op: "eq", value: true },
    });
    const doc = parseLab(raw);
    expect(doc.objectives).toHaveLength(2);
  });

  it("rejects duplicate objective ids", () => {
    const raw = minimalLab();
    raw.objectives.push({ ...raw.objectives[0] });
    const err = expectValidationError(raw);
    expect(err.errors).toHaveLength(1);
    expect(err.errors.some((e) => e.includes("objectives[1].id") && e.includes("obj-1"))).toBe(true);
  });

  it("rejects difficulty outside 1..5", () => {
    for (const bad of [0, 6, 3.5]) {
      const raw = minimalLab();
      raw.meta.difficulty = bad;
      const err = expectValidationError(raw);
      expect(err.errors.some((e) => e.includes("meta.difficulty"))).toBe(true);
    }
  });

  it("rejects non-integer cell coordinates", () => {
    const raw = minimalLab();
    raw.topology.devices[0].cell = [0, 1.5];
    const err = expectValidationError(raw);
    expect(err.errors.some((e) => e.includes("topology.devices[0].cell"))).toBe(true);
  });

  it("collects problems from every section into one error", () => {
    const raw = minimalLab();
    raw.schema = "netlab/x";
    raw.meta.difficulty = 9;
    raw.topology.devices[1].id = "pc-a";
    raw.topology.links[0].b.deviceId = "ghost";
    raw.hints = [{ for: "nope", text: "hint" }];
    raw.objectives[0].text = "";
    const err = expectValidationError(raw);
    expect(err.errors.length).toBeGreaterThanOrEqual(6);
  });

  it("rejects a document that is not a JSON object", () => {
    for (const bad of [null, "netlab/1", 42, []]) {
      const err = expectValidationError(bad);
      expect(err.errors).toHaveLength(1);
      expect(err.errors[0]).toContain("lab");
    }
  });
});
