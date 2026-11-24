import { useCallback, useEffect, useMemo, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { useStore } from "zustand";
import type { SimSnapshot } from "../../core/snapshot";
import type { DeviceKind, EndpointRef } from "../../core/types";
import { defaultStore, type DeviceEntry } from "../state/topologyStore";
import { CableMesh } from "./CableMesh";
import { deleteAction } from "./deleteAction";
import { DeviceMesh, portWorldPosition } from "./DeviceMesh";
import { FloorGrid } from "./FloorGrid";
import type { PortInfo } from "./PortMarker";

/**
 * Screen-pixel movement beyond which a floor press is a drag (e.g. a
 * camera orbit), not a click. R3F reports the press-to-release distance
 * as the floor click event's `delta`.
 */
const FLOOR_CLICK_MAX_DELTA_PX = 4;

/** Fallback ports per kind so the scene renders before the first snapshot. */
const DEFAULT_PORTS: Record<DeviceKind, string[]> = {
  pc: ["Eth0"],
  switch: [
    "Gi0/1",
    "Gi0/2",
    "Gi0/3",
    "Gi0/4",
    "Gi0/5",
    "Gi0/6",
    "Gi0/7",
    "Gi0/8",
  ],
  router: ["Gi0/0", "Gi0/1", "Gi0/2", "Gi0/3"],
};

/**
 * Ports for one device: the snapshot's view when it is available (with
 * live up/peer state), otherwise the per-kind defaults (all down, no
 * peer) so port hitboxes exist before the first response lands.
 */
function devicePorts(
  entry: DeviceEntry,
  snapshot: SimSnapshot | null,
): PortInfo[] {
  const dev = snapshot?.devices.find((d) => d.id === entry.id);
  if (dev && dev.ports.length > 0) {
    return dev.ports.map((p) => ({ id: p.id, up: p.up, peer: p.peer }));
  }
  return DEFAULT_PORTS[entry.kind].map((id) => ({ id, up: false, peer: null }));
}

/** One cable as the scene draws it. `a` is the canonical endpoint. */
interface CableEntry {
  a: EndpointRef;
  b: EndpointRef;
}

/** The in-flight mouse gesture, if any. */
type DragState =
  | { kind: "device"; id: string }
  | { kind: "port"; from: EndpointRef };

/**
 * The 3D topology workspace: floor grid, device chassis boxes with port
 * hitboxes, and cables between connected ports. Cabling is click-to-attach
 * (click one port, click another — see `handlePortClick`), with the
 * original drag-to-connect kept as the secondary gesture. Every gesture
 * maps to a topology-store action — this layer holds no topology state of
 * its own beyond the transient drag and the selected cable (cables have no
 * id in the store, so their selection lives here). The port tooltip is a
 * plain DOM overlay NEXT TO the canvas, not inside it: DOM over the canvas
 * would become the event target and poison R3F's `offsetX`-based
 * raycasting.
 */
export function Scene() {
  const [selectedCable, setSelectedCable] = useState<EndpointRef | null>(null);
  const [hover, setHover] = useState<{
    info: PortInfo;
    x: number;
    y: number;
  } | null>(null);

  return (
    <>
      <Canvas
        camera={{ position: [7, 6, 7], fov: 45 }}
        style={{ position: "absolute", inset: 0 }}
        onPointerMissed={() => {
          setSelectedCable(null);
          defaultStore.getState().select(null);
        }}
      >
        <color attach="background" args={["#0f1216"]} />
        <ambientLight intensity={0.85} />
        <directionalLight position={[6, 12, 8]} intensity={1.1} />
        <SceneContents
          selectedCable={selectedCable}
          setSelectedCable={setSelectedCable}
          onPortHover={setHover}
        />
      </Canvas>
      {hover && (
        <div
          style={{
            position: "fixed",
            left: hover.x + 14,
            top: hover.y + 14,
            background: "rgba(20, 24, 30, 0.94)",
            border: "1px solid #3a4350",
            borderRadius: "4px",
            padding: "6px 8px",
            font: "11px/1.5 system-ui, sans-serif",
            color: "#e6e6e6",
            whiteSpace: "nowrap",
            pointerEvents: "none",
          }}
        >
          <div style={{ fontWeight: 600 }}>{hover.info.id}</div>
          <div>{hover.info.up ? "up" : "down"}</div>
          <div>
            peer:{" "}
            {hover.info.peer
              ? `${hover.info.peer.deviceId} ${hover.info.peer.port}`
              : "none"}
          </div>
        </div>
      )}
    </>
  );
}

function SceneContents({
  selectedCable,
  setSelectedCable,
  onPortHover,
}: {
  selectedCable: EndpointRef | null;
  setSelectedCable: (ref: EndpointRef | null) => void;
  onPortHover: (state: { info: PortInfo; x: number; y: number } | null) => void;
}) {
  const devices = useStore(defaultStore, (s) => s.devices);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const pendingPort = useStore(defaultStore, (s) => s.pendingPort);
  const select = useStore(defaultStore, (s) => s.select);
  const moveDevice = useStore(defaultStore, (s) => s.moveDevice);
  const connect = useStore(defaultStore, (s) => s.connect);
  const removeCable = useStore(defaultStore, (s) => s.removeCable);
  const removeDevice = useStore(defaultStore, (s) => s.removeDevice);
  const beginCable = useStore(defaultStore, (s) => s.beginCable);
  const cancelCable = useStore(defaultStore, (s) => s.cancelCable);
  const completeCable = useStore(defaultStore, (s) => s.completeCable);

  const [drag, setDrag] = useState<DragState | null>(null);
  const [cursor, setCursor] = useState<[number, number, number] | null>(null);

  const { camera, gl } = useThree();
  const floorPlane = useMemo(
    () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    [],
  );
  const raycaster = useMemo(() => new THREE.Raycaster(), []);

  /** Raycast one client-space point onto the floor plane → (x, z) cell. */
  const pointOnFloor = useCallback(
    (clientX: number, clientY: number): [number, number] | null => {
      const rect = gl.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(floorPlane, hit)
        ? [hit.x, hit.z]
        : null;
    },
    [camera, gl, floorPlane, raycaster],
  );

  /** World position of one endpoint, or null if its device/port is gone. */
  function endpointPosition(ref: EndpointRef): [number, number, number] | null {
    const entry = devices[ref.deviceId];
    if (!entry) return null;
    const ports = devicePorts(entry, snapshot);
    const index = ports.findIndex((p) => p.id === ref.port);
    if (index < 0) return null;
    return portWorldPosition(entry.cell, index, ports.length);
  }

  /**
   * Cables to draw, derived from the snapshot's `peer` links. Each link
   * is rendered once: a canonical endpoint is picked per pair so the
   * same cable is never drawn twice.
   */
  const cables = useMemo(() => {
    if (!snapshot) return [];
    const out: CableEntry[] = [];
    const seen = new Set<string>();
    for (const d of snapshot.devices) {
      for (const p of d.ports) {
        if (!p.peer) continue;
        const k1 = `${d.id}/${p.id}`;
        const k2 = `${p.peer.deviceId}/${p.peer.port}`;
        const key = k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ a: { deviceId: d.id, port: p.id }, b: p.peer });
      }
    }
    return out;
  }, [snapshot]);

  const cableIsSelected = (c: CableEntry) =>
    selectedCable !== null &&
    ((selectedCable.deviceId === c.a.deviceId &&
      selectedCable.port === c.a.port) ||
      (selectedCable.deviceId === c.b.deviceId &&
        selectedCable.port === c.b.port));

  function clearSelection(): void {
    setSelectedCable(null);
    select(null);
  }

  /**
   * Empty-floor click: deselect and abandon any click-to-attach gesture.
   * R3F synthesizes a floor "click" for ANY press/release pair over the
   * floor — camera-orbit drags included — so only a near-stationary press
   * counts; a moved press must do NOTHING, or orbiting would silently kill
   * a pending cable.
   */
  function handleFloorClick(delta: number): void {
    if (delta > FLOOR_CLICK_MAX_DELTA_PX) return;
    clearSelection();
    cancelCable();
  }

  function handleDeviceDown(id: string): void {
    select(id);
    setSelectedCable(null);
    setDrag({ kind: "device", id });
  }

  function handlePortDown(ref: EndpointRef): void {
    setDrag({ kind: "port", from: ref });
    setCursor(endpointPosition(ref));
  }

  /**
   * Click-to-attach routing (the no-drag primary flow): the first port
   * click starts the cable, the second finishes it — or, on the same port
   * again, abandons it.
   */
  function handlePortClick(ref: EndpointRef): void {
    if (!pendingPort) {
      beginCable(ref);
    } else if (
      pendingPort.deviceId === ref.deviceId &&
      pendingPort.port === ref.port
    ) {
      cancelCable();
    } else {
      completeCable(ref);
    }
  }

  function handlePortUp(ref: EndpointRef): void {
    if (drag?.kind === "port") {
      const same =
        drag.from.deviceId === ref.deviceId && drag.from.port === ref.port;
      // A press released on its own port is a click, not a drag.
      if (same) handlePortClick(ref);
      else connect(drag.from, ref);
    }
    setDrag(null);
    setCursor(null);
  }

  function handlePortHover(
    info: PortInfo | null,
    x: number,
    y: number,
  ): void {
    onPortHover(info ? { info, x, y } : null);
  }

  /** Track device drags (snapped cells) and cable previews (drag or pending
   * click-to-attach) — the cursor is the preview line's moving endpoint. */
  useEffect(() => {
    function onMove(e: PointerEvent) {
      if (!drag && !pendingPort) return;
      const cell = pointOnFloor(e.clientX, e.clientY);
      if (!cell) return;
      if (drag?.kind === "device") {
        moveDevice(drag.id, cell);
      } else {
        setCursor([cell[0], 0, cell[1]]);
      }
    }
    function onUp() {
      setDrag(null);
      setCursor(null);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [drag, pendingPort, moveDevice, pointOnFloor]);

  /** Escape abandons a pending click-to-attach; Delete removes the selected
   * cable or, failing that, the selected device (never while the user is
   * typing in a panel or the console). */
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        cancelCable();
        return;
      }
      const action = deleteAction(e.key, e.target, selectedCable, selectedId);
      if (action.kind === "remove-cable") {
        removeCable(action.ref);
        setSelectedCable(null);
      } else if (action.kind === "remove-device") {
        removeDevice(action.id);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedCable, selectedId, removeCable, removeDevice, setSelectedCable, cancelCable]);

  const previewStart =
    drag?.kind === "port" ? endpointPosition(drag.from) : null;
  const pendingStart = pendingPort ? endpointPosition(pendingPort) : null;

  return (
    <>
      <FloorGrid onFloorClick={handleFloorClick} />
      {Object.values(devices).map((entry) => (
        <DeviceMesh
          key={entry.id}
          entry={entry}
          ports={devicePorts(entry, snapshot)}
          selected={selectedId === entry.id}
          onDeviceDown={handleDeviceDown}
          onPortDown={handlePortDown}
          onPortUp={handlePortUp}
          onPortHover={handlePortHover}
        />
      ))}
      {cables.map((c) => {
        const start = endpointPosition(c.a);
        const end = endpointPosition(c.b);
        if (!start || !end) return null;
        return (
          <CableMesh
            key={`${c.a.deviceId}:${c.a.port}->${c.b.deviceId}:${c.b.port}`}
            start={start}
            end={end}
            selected={cableIsSelected(c)}
            onSelect={() => {
              setSelectedCable(c.a);
              select(null);
            }}
          />
        );
      })}
      {drag?.kind === "port" && cursor && previewStart && (
        <CableMesh preview start={previewStart} end={cursor} />
      )}
      {/* Pending click-to-attach: plain preview line to the cursor (Task 2
          polishes the visuals). */}
      {!drag && pendingPort && cursor && pendingStart && (
        <CableMesh preview start={pendingStart} end={cursor} />
      )}
      <OrbitControls enabled={!drag} maxPolarAngle={Math.PI / 2 - 0.02} />
    </>
  );
}
