import { Billboard, Text } from "@react-three/drei";
import type { ThreeEvent } from "@react-three/fiber";
import type { EndpointRef } from "../../core/types";
import type { DeviceEntry } from "../state/topologyStore";
import { PortMarker, type PortInfo, type PortTint } from "./PortMarker";

/** Chassis box size in world units (one world unit = one grid cell). */
export const CHASSIS = { w: 0.8, h: 0.35, d: 0.6 } as const;

/**
 * Port plate size: generous for a lone port (PCs), narrow for rows of
 * ports (switch/router) so adjacent plates never overlap — port rows sit
 * 0.08 world units apart. This is the VISIBLE size only; the raycast
 * target is the larger `portPickVolumeSize`.
 */
export function portHitboxSize(count: number): [number, number, number] {
  return count <= 1 ? [0.3, 0.28, 0.12] : [0.06, 0.16, 0.03];
}

/**
 * Invisible raycast-target size around one port: at least 0.25 world
 * units in every dimension — a much bigger hit area than the visible
 * plate — but never wider than the row pitch, so pick volumes of
 * adjacent ports in a row never overlap (an overlap would make hover
 * and press raycasts ambiguous).
 */
export function portPickVolumeSize(count: number): [number, number, number] {
  const [w, h, d] = portHitboxSize(count);
  const size: [number, number, number] = [
    Math.max(w, 0.25),
    Math.max(h, 0.25),
    Math.max(d, 0.25),
  ];
  if (count > 1) {
    const margin = 0.12;
    const span = CHASSIS.w - 2 * margin;
    const pitch = span / (count - 1);
    size[0] = Math.min(size[0], pitch);
  }
  return size;
}

/**
 * Local position (relative to the device's cell origin) of port `index`
 * out of `count`, spread evenly along the chassis' front edge.
 */
export function portLocalPosition(
  index: number,
  count: number,
): [number, number, number] {
  const margin = 0.12;
  const span = CHASSIS.w - 2 * margin;
  const x = count <= 1 ? 0 : -span / 2 + (span * index) / (count - 1);
  return [x, CHASSIS.h / 2, CHASSIS.d / 2 + 0.03];
}

/** World position of port `index` out of `count` for a device at `cell`. */
export function portWorldPosition(
  cell: [number, number],
  index: number,
  count: number,
): [number, number, number] {
  const [x, y, z] = portLocalPosition(index, count);
  return [cell[0] + x, y, cell[1] + z];
}

interface DeviceMeshProps {
  entry: DeviceEntry;
  ports: PortInfo[];
  selected: boolean;
  /** Hover/pending-cable feedback state per port. */
  portTint: (ref: EndpointRef) => PortTint;
  onDeviceDown: (id: string) => void;
  onPortDown: (ref: EndpointRef, x: number, y: number) => void;
  onPortHover: (ref: EndpointRef | null, x: number, y: number) => void;
}

/**
 * One device in the scene: a plain gray chassis at its grid cell with
 * `PortMarker` plates and pick volumes along the front edge and an id
 * label on top. Pressing the chassis selects the device and starts a
 * move drag.
 */
export function DeviceMesh({
  entry,
  ports,
  selected,
  portTint,
  onDeviceDown,
  onPortDown,
  onPortHover,
}: DeviceMeshProps) {
  return (
    <group position={[entry.cell[0], 0, entry.cell[1]]}>
      <mesh
        position={[0, CHASSIS.h / 2, 0]}
        onPointerDown={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onDeviceDown(entry.id);
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => e.stopPropagation()}
      >
        <boxGeometry args={[CHASSIS.w, CHASSIS.h, CHASSIS.d]} />
        {/* Canvas-bound literal (three.js material): chassis color. */}
        <meshStandardMaterial color={selected ? "#aab4c2" : "#7c8592"} />
      </mesh>
      {ports.map((p, i) => (
        <PortMarker
          key={p.id}
          deviceId={entry.id}
          port={p}
          position={portLocalPosition(i, ports.length)}
          size={portHitboxSize(ports.length)}
          pickSize={portPickVolumeSize(ports.length)}
          tint={portTint({ deviceId: entry.id, port: p.id })}
          onPortDown={onPortDown}
          onPortHover={onPortHover}
        />
      ))}
      <Billboard position={[0, CHASSIS.h + 0.15, 0]}>
        <Text
          fontSize={0.18}
          color="#c9d2dd" // canvas-bound literal (drei Text): label color.
          anchorX="center"
          anchorY="bottom"
        >
          {entry.id}
        </Text>
      </Billboard>
    </group>
  );
}
