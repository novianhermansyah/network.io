import { describe, expect, it } from "vitest";
import type { EndpointRef } from "../../src/core/types";
import {
  isConnectable,
  pickNearestPort,
  SNAP_RADIUS,
} from "../../src/ui/scene/portPicking";

/** Shorthand endpoint ref. */
function ref(deviceId: string, port: string): EndpointRef {
  return { deviceId, port };
}

describe("pickNearestPort", () => {
  it("pickNearestPort snaps to the nearest port inside radius", () => {
    const a = ref("SW-1", "Gi0/1");
    const b = ref("SW-1", "Gi0/2");
    const ports = [
      { ref: a, pos: [0, 0, 0] as [number, number, number] },
      { ref: b, pos: [1, 0, 0] as [number, number, number] },
    ];
    // 0.2 from A, 0.8 from B — only A is in range, and it is nearest.
    expect(pickNearestPort([0.2, 0, 0], ports)).toEqual(a);
  });

  it("returns null when nothing is within radius", () => {
    const a = ref("SW-1", "Gi0/1");
    const ports = [{ ref: a, pos: [0, 0, 0] as [number, number, number] }];
    expect(pickNearestPort([5, 0, 0], ports)).toBeNull();
  });

  it("prefers the nearest when two ports are in range", () => {
    const a = ref("SW-1", "Gi0/1");
    const b = ref("SW-1", "Gi0/2");
    const ports = [
      { ref: a, pos: [0, 0, 0] as [number, number, number] },
      { ref: b, pos: [0.5, 0, 0] as [number, number, number] },
    ];
    // 0.35 from A, 0.15 from B — both inside the default radius; B wins.
    expect(pickNearestPort([0.35, 0, 0], ports)).toEqual(b);
  });

  it("uses SNAP_RADIUS as the default radius", () => {
    expect(SNAP_RADIUS).toBe(0.35);
    const a = ref("SW-1", "Gi0/1");
    const ports = [{ ref: a, pos: [0, 0, 0] as [number, number, number] }];
    // Just inside the snap radius picks; just outside does not.
    expect(pickNearestPort([0.35, 0, 0], ports)).toEqual(a);
    expect(pickNearestPort([0.36, 0, 0], ports)).toBeNull();
  });

  it("measures distance in 3D world space", () => {
    const a = ref("PC-1", "Eth0");
    const ports = [{ ref: a, pos: [0, 0, 0] as [number, number, number] }];
    // Vertically offset within 3D distance 0.35 counts as a hit.
    expect(pickNearestPort([0, 0.3, 0.1], ports)).toEqual(a);
    expect(pickNearestPort([0, 0.4, 0.1], ports)).toBeNull();
  });
});

describe("isConnectable", () => {
  it("isConnectable mirrors the store guards", () => {
    const a = ref("PC-1", "Eth0");
    const none = new Set<string>();

    // Same device: refused even with free ports.
    expect(isConnectable(a, ref("PC-1", "Eth1"), none)).toBe(false);

    // Either port busy: refused.
    const busyA = new Set(["PC-1/Eth0"]);
    expect(isConnectable(a, ref("SW-1", "Gi0/1"), busyA)).toBe(false);
    const busyB = new Set(["SW-1/Gi0/1"]);
    expect(isConnectable(a, ref("SW-1", "Gi0/1"), busyB)).toBe(false);

    // Different devices, both ports free: allowed.
    expect(isConnectable(a, ref("SW-1", "Gi0/1"), none)).toBe(true);
  });
});
