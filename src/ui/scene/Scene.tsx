import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ComponentRef } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import { useStore } from "zustand";
import type { TraceEntry } from "../../core/net/trace";
import type { SimSnapshot } from "../../core/snapshot";
import type { DeviceKind, EndpointRef } from "../../core/types";
import { defaultStore, type DeviceEntry } from "../state/topologyStore";
import { CableMesh } from "./CableMesh";
import { deleteAction } from "./deleteAction";
import { CHASSIS, DeviceMesh, portWorldPosition } from "./DeviceMesh";
import { FloorGrid } from "./FloorGrid";
import type { PortInfo, PortTint } from "./PortMarker";
import {
  isConnectable,
  pickNearestPort,
  SNAP_RADIUS,
  type PortCandidate,
} from "./portPicking";

/**
 * Screen-pixel movement beyond which a press is a drag (camera orbit,
 * device move, cable drag), not a click. Used both for the floor click
 * (R3F reports the press-to-release distance as the floor click event's
 * `delta`) and for the window-level release resolution below.
 */
const CLICK_MAX_DELTA_PX = 4;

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
  firewall: ["Gi0/0", "Gi0/1", "Gi0/2", "Gi0/3"],
  server: ["Eth0"],
  cloud: ["Wan0", "Wan1"],
  ap: ["Eth0", "Radio0"],
  laptop: ["Radio0"],
};

/**
 * Ports for one device: the snapshot's view when it is available (with
 * live up/peer state), otherwise the per-kind defaults (all down, no
 * peer) so port plates exist before the first response lands.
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

/** Hovered port tooltip state (DOM overlay position included). */
interface HoverState {
  ref: EndpointRef;
  info: PortInfo;
  x: number;
  y: number;
}

/**
 * The 3D topology workspace: floor grid, device chassis boxes with port
 * plates, and cables between connected ports. Cabling is click-to-attach
 * (click one port, click another — see `handlePortClick`), with the
 * original drag-to-connect kept as the secondary gesture. Both paths
 * resolve releases through `pickNearestPort` snap in world space, so a
 * sloppy release still lands on the intended port. During a cable
 * gesture every valid completion target highlights green and invalid
 * targets dim. Every gesture maps to a topology-store action — this
 * layer holds no topology state of its own beyond the transient drag and
 * the selected cable (cables have no id in the store, so their selection
 * lives here). The port tooltip is a plain DOM overlay NEXT TO the
 * canvas, not inside it: DOM over the canvas would become the event
 * target and poison R3F's `offsetX`-based raycasting.
 */
export function Scene() {
  const [selectedCable, setSelectedCable] = useState<EndpointRef | null>(null);
  const [hover, setHover] = useState<HoverState | null>(null);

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
        {/* three.js needs a literal color; mirrors the --bg token. */}
        <color attach="background" args={["#0f1725"]} />
        <ambientLight intensity={0.85} />
        <directionalLight position={[6, 12, 8]} intensity={1.1} />
        <SceneContents
          selectedCable={selectedCable}
          setSelectedCable={setSelectedCable}
          hoverRef={hover?.ref ?? null}
          onPortHover={setHover}
        />
      </Canvas>
      {hover && (
        <div
          style={{
            position: "fixed",
            left: hover.x + 14,
            top: hover.y + 14,
            background: "var(--panel)",
            border: "1px solid var(--border)",
            borderRadius: "var(--radius-sm)",
            padding: "6px 8px",
            font: "11px/1.5 system-ui, sans-serif",
            color: "var(--text)",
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
  hoverRef,
  onPortHover,
}: {
  selectedCable: EndpointRef | null;
  setSelectedCable: (ref: EndpointRef | null) => void;
  hoverRef: EndpointRef | null;
  onPortHover: (state: HoverState | null) => void;
}) {
  const devices = useStore(defaultStore, (s) => s.devices);
  const snapshot = useStore(defaultStore, (s) => s.snapshot);
  const selectedId = useStore(defaultStore, (s) => s.selectedId);
  const pendingPort = useStore(defaultStore, (s) => s.pendingPort);
  const selectedTrace = useStore(defaultStore, (s) => s.selectedTrace);
  const trace = useStore(defaultStore, (s) => s.trace);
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
  /**
   * The plane every port sits on (ports are all at chassis mid-height).
   * Snapping projects the pointer ray onto THIS plane, so the snap
   * distance is the true horizontal miss distance to a port — unlike a
   * floor projection, which is skewed by the camera angle.
   */
  const portPlane = useMemo(
    () => new THREE.Plane(new THREE.Vector3(0, 1, 0), -CHASSIS.h / 2),
    [],
  );
  const raycaster = useMemo(() => new THREE.Raycaster(), []);

  /**
   * OrbitControls instance, disabled imperatively and SYNCHRONOUSLY the
   * moment a device/port drag starts. The declarative `enabled={!drag}`
   * prop only lands on the next React render — OrbitControls' own
   * pointermove handlers run before that and would rotate the camera on
   * drag gestures (the "cabling is hard" quirk). Setting `enabled=false`
   * inside the pointerdown handler closes the window completely:
   * three-stdlib's `onPointerMove` bails immediately when disabled.
   */
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null);
  /** Press position of the current gesture (px) for click-vs-drag calls. */
  const pressAt = useRef<[number, number] | null>(null);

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

  /** Every pickable port with its world-space position. */
  function portCandidates(): PortCandidate[] {
    const out: PortCandidate[] = [];
    for (const entry of Object.values(devices)) {
      const ports = devicePorts(entry, snapshot);
      ports.forEach((p, i) => {
        out.push({
          ref: { deviceId: entry.id, port: p.id },
          pos: portWorldPosition(entry.cell, i, ports.length),
        });
      });
    }
    return out;
  }

  /**
   * Snap resolution: the port nearest to the pointer's world position on
   * the port plane, within `SNAP_RADIUS`, else null. Every port gesture
   * (press, hover, release, click) resolves through this one rule. Only
   * pointers over the canvas qualify — a window-level release over the
   * toolbar or panels must never resolve to a port whose projected
   * position happens to fall near its ray.
   */
  const snapPortAt = useCallback(
    (clientX: number, clientY: number): EndpointRef | null => {
      const rect = gl.domElement.getBoundingClientRect();
      if (
        clientX < rect.left ||
        clientX > rect.right ||
        clientY < rect.top ||
        clientY > rect.bottom
      ) {
        return null;
      }
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(portPlane, hit)) return null;
      return pickNearestPort([hit.x, hit.y, hit.z], portCandidates(), SNAP_RADIUS);
    },
    [camera, gl, portPlane, raycaster, devices, snapshot],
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

  /** Snapshot view of one port, or null if its device/port is gone. */
  function portInfoOf(ref: EndpointRef): PortInfo | null {
    const entry = devices[ref.deviceId];
    if (!entry) return null;
    return devicePorts(entry, snapshot).find((p) => p.id === ref.port) ?? null;
  }

  /**
   * Endpoints that already carry a cable (a port with a peer is busy) —
   * the same guard data `connect` enforces, derived from the snapshot.
   */
  const busyPorts = useMemo(() => {
    const out = new Set<string>();
    if (snapshot) {
      for (const d of snapshot.devices) {
        for (const p of d.ports) {
          if (p.peer) out.add(`${d.id}/${p.id}`);
        }
      }
    }
    return out;
  }, [snapshot]);

  /**
   * Hover/pending-cable feedback per port: during a cable gesture every
   * connectable target highlights green and non-connectable targets dim
   * (hovering a dim target does not light it up — the dimming is the
   * signal); the source port keeps its plain look. When idle, the
   * hovered port highlights green.
   */
  function tintOf(ref: EndpointRef): PortTint {
    const hovered =
      hoverRef !== null &&
      hoverRef.deviceId === ref.deviceId &&
      hoverRef.port === ref.port;
    const source =
      pendingPort ?? (drag?.kind === "port" ? drag.from : null);
    if (!source) return hovered ? "green" : "default";
    if (source.deviceId === ref.deviceId && source.port === ref.port) {
      return "default";
    }
    return isConnectable(source, ref, busyPorts) ? "green" : "dim";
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

  /**
   * The delivery the inspector selected, matched to its physical cable.
   * A trace entry names the two ports the frame crossed, so the cable
   * lights up whichever direction the delivery ran.
   */
  const tracedEntry: TraceEntry | null =
    selectedTrace !== null ? (trace[selectedTrace] ?? null) : null;
  const cableIsTraced = (c: CableEntry) =>
    tracedEntry !== null &&
    ((tracedEntry.from.deviceId === c.a.deviceId &&
      tracedEntry.from.port === c.a.port &&
      tracedEntry.to.deviceId === c.b.deviceId &&
      tracedEntry.to.port === c.b.port) ||
      (tracedEntry.from.deviceId === c.b.deviceId &&
        tracedEntry.from.port === c.b.port &&
        tracedEntry.to.deviceId === c.a.deviceId &&
        tracedEntry.to.port === c.a.port));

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
    if (delta > CLICK_MAX_DELTA_PX) return;
    clearSelection();
    cancelCable();
  }

  /**
   * Start a device move drag. OrbitControls is disabled synchronously —
   * see `controlsRef` — so an aggressive diagonal drag NEVER rotates the
   * camera.
   */
  function handleDeviceDown(id: string): void {
    if (controlsRef.current) controlsRef.current.enabled = false;
    select(id);
    setSelectedCable(null);
    setDrag({ kind: "device", id });
  }

  /**
   * Start a cable drag from `ref`. The raw hit is resolved through the
   * snap helper first, so the press always picks the intended port.
   */
  function handlePortDown(ref: EndpointRef, x: number, y: number): void {
    if (controlsRef.current) controlsRef.current.enabled = false;
    const from = snapPortAt(x, y) ?? ref;
    setDrag({ kind: "port", from });
    setCursor(endpointPosition(from));
  }

  /**
   * Click-to-attach routing (the no-drag primary flow): the first port
   * click starts the cable, the second finishes it — or, on the same port
   * again, abandons it.
   */
  const handlePortClick = useCallback(
    (ref: EndpointRef): void => {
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
    },
    [pendingPort, beginCable, cancelCable, completeCable],
  );

  function handlePortHover(
    ref: EndpointRef | null,
    x: number,
    y: number,
  ): void {
    // Resolve through the same snap rule as presses and releases, so the
    // tooltip and the green highlight always name the port a gesture
    // would actually pick.
    const resolved = ref ? (snapPortAt(x, y) ?? ref) : null;
    const info = resolved ? portInfoOf(resolved) : null;
    onPortHover(resolved && info ? { ref: resolved, info, x, y } : null);
  }

  /**
   * Track device drags (snapped cells) and cable previews (drag or
   * pending click-to-attach) — the cursor is the preview line's moving
   * endpoint — and resolve every release through the snap helper:
   * - a port press released as a near-stationary click acts on the
   *   pressed port (begin/cancel/complete), never on a neighbour a
   *   couple of pixels away;
   * - a port drag released anywhere near a port connects to it
   *   (`pickNearestPort` in world space — the sloppy-release fix);
   * - a clean release while a click-to-attach is pending completes (or
   *   cancels) at the snapped port even when the click hit the chassis
   *   or the floor instead of the port's pick volume;
   * - a moved press released elsewhere (camera orbit) resolves nothing.
   */
  useEffect(() => {
    function onDown(e: PointerEvent) {
      pressAt.current = [e.clientX, e.clientY];
    }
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
    function onUp(e: PointerEvent) {
      const p = pressAt.current;
      const moved = p ? Math.hypot(e.clientX - p[0], e.clientY - p[1]) : 0;
      const isClick = moved <= CLICK_MAX_DELTA_PX;
      if (drag?.kind === "port") {
        if (isClick) {
          handlePortClick(drag.from);
        } else {
          const snapped = snapPortAt(e.clientX, e.clientY);
          if (snapped) {
            const same =
              snapped.deviceId === drag.from.deviceId &&
              snapped.port === drag.from.port;
            // Released on its own port: a click, not a drag.
            if (same) handlePortClick(drag.from);
            else connect(drag.from, snapped);
          }
        }
      } else if (pendingPort && isClick) {
        // Sloppy click-to-attach completion: a near-stationary release
        // within SNAP_RADIUS of a port completes (or cancels) there —
        // even when the click hit the chassis or the floor instead of
        // the port's pick volume.
        const snapped = snapPortAt(e.clientX, e.clientY);
        if (snapped) handlePortClick(snapped);
      }
      setDrag(null);
      setCursor(null);
      if (controlsRef.current) controlsRef.current.enabled = true;
    }
    /** Aborted gesture (touch cancel, lost pointer): drop it cleanly so
     * OrbitControls can never stay disabled. */
    function onCancel() {
      setDrag(null);
      setCursor(null);
      if (controlsRef.current) controlsRef.current.enabled = true;
    }
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }, [
    drag,
    pendingPort,
    moveDevice,
    pointOnFloor,
    snapPortAt,
    handlePortClick,
    connect,
  ]);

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
          portTint={tintOf}
          onDeviceDown={handleDeviceDown}
          onPortDown={handlePortDown}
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
            traced={cableIsTraced(c)}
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
      {/* Pending click-to-attach: preview line to the cursor, with the
          green/dim port tinting above as the target feedback. */}
      {!drag && pendingPort && cursor && pendingStart && (
        <CableMesh preview start={pendingStart} end={cursor} />
      )}
      <OrbitControls
        ref={controlsRef}
        enabled={!drag}
        maxPolarAngle={Math.PI / 2 - 0.02}
      />
    </>
  );
}
