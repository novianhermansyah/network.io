import { Billboard, Text } from "@react-three/drei";
import type { ThreeEvent } from "@react-three/fiber";
import type { EndpointRef } from "../../core/types";
import type { DeviceEntry } from "../state/topologyStore";
import { PortMarker, type PortInfo } from "./PortMarker";

/** Chassis box size in world units (one world unit = one grid cell). */
export const CHASSIS = { w: 0.8, h: 0.35, d: 0.6 } as const;

/**
 * Port hitbox size: generous for a lone port (PCs), narrow for rows of
 * ports (switch/router) so adjacent hitboxes never overlap — port rows
 * sit 0.08 world units apart.
 */
export function portHitboxSize(count: number): [number, number, number] {
  return count <= 1 ? [0.3, 0.28, 0.12] : [0.06, 0.16, 0.03];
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
  onDeviceDown: (id: string) => void;
  onPortDown: (ref: EndpointRef) => void;
  onPortUp: (ref: EndpointRef) => void;
  onPortHover: (port: PortInfo | null, x: number, y: number) => void;
}

/**
 * One device in the scene: a plain gray chassis at its grid cell with
 * `PortMarker` hitboxes along the front edge and an id label on top.
 * Pressing the chassis selects the device and starts a move drag.
 */
export function DeviceMesh({
  entry,
  ports,
  selected,
  onDeviceDown,
  onPortDown,
  onPortUp,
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
        <meshStandardMaterial color={selected ? "#aab4c2" : "#7c8592"} />
      </mesh>
      {ports.map((p, i) => (
        <PortMarker
          key={p.id}
          deviceId={entry.id}
          port={p}
          position={portLocalPosition(i, ports.length)}
          size={portHitboxSize(ports.length)}
          onPortDown={onPortDown}
          onPortUp={onPortUp}
          onPortHover={onPortHover}
        />
      ))}
      <Billboard position={[0, CHASSIS.h + 0.15, 0]}>
        <Text
          fontSize={0.18}
          color="#c9d2dd"
          anchorX="center"
          anchorY="bottom"
        >
          {entry.id}
        </Text>
      </Billboard>
    </group>
  );
}
