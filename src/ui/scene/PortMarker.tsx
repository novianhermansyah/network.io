import type { ThreeEvent } from "@react-three/fiber";
import type { EndpointRef } from "../../core/types";

/** A device port as the scene renders it: id plus link state from the snapshot. */
export interface PortInfo {
  id: string;
  /** Link carrier state (false when unlinked or the link is down). */
  up: boolean;
  /** The far endpoint of the attached cable, if any. */
  peer: EndpointRef | null;
}

/**
 * Visual state of one port during interaction: `green` highlights the
 * hovered port and every valid completion target of a pending cable,
 * `dim` fades non-connectable targets, `default` is the plain link state.
 */
export type PortTint = "default" | "green" | "dim";

/**
 * Plate colors per tint (green/dim override the link-state colors).
 * Canvas-bound literals — three.js materials need literal hex values.
 */
const PLATE_COLOR: Record<PortTint, { up: string; down: string }> = {
  default: { up: "#57a773", down: "#6d7683" },
  green: { up: "#7ce0a6", down: "#7ce0a6" },
  dim: { up: "#39404a", down: "#39404a" },
};

interface PortMarkerProps {
  deviceId: string;
  port: PortInfo;
  /** Position relative to the owning device's group origin. */
  position: [number, number, number];
  /** Visible plate size in world units (see `portHitboxSize`). */
  size: [number, number, number];
  /**
   * Invisible raycast-target size in world units (see
   * `portPickVolumeSize`): generous so a sloppy click still hits, while
   * the visible plate above stays small and readable.
   */
  pickSize: [number, number, number];
  /** Hover/pending-cable feedback state of this port. */
  tint: PortTint;
  /**
   * Press on this port (start of a cable gesture). Reports the raw
   * endpoint and the cursor position in client coordinates so Scene can
   * resolve the intended port in world space.
   */
  onPortDown: (ref: EndpointRef, x: number, y: number) => void;
  /**
   * Hover reporting for the tooltip: `null` on leave, otherwise the raw
   * endpoint under the cursor and the cursor position in client
   * coordinates. The tooltip itself is a DOM overlay owned by Scene —
   * rendering DOM over the canvas from inside it would steal the pointer
   * events that R3F needs to raycast with.
   */
  onPortHover: (ref: EndpointRef | null, x: number, y: number) => void;
}

/**
 * One port on a device chassis: a small visible plate plus a larger
 * invisible pick volume that carries the pointer events. Pressing the
 * volume starts a cable gesture (Scene resolves the release elsewhere);
 * the marker itself only reports the raw pointer events. Releases are
 * resolved globally by Scene via `pickNearestPort` snap, so no
 * pointer-up handler lives here.
 */
export function PortMarker({
  deviceId,
  port,
  position,
  size,
  pickSize,
  tint,
  onPortDown,
  onPortHover,
}: PortMarkerProps) {
  const ref: EndpointRef = { deviceId, port: port.id };
  const colors = PLATE_COLOR[tint];

  return (
    <group position={position}>
      {/* Visible plate: link state (or feedback tint), no pointer events. */}
      <mesh>
        <boxGeometry args={size} />
        <meshStandardMaterial
          color={port.up ? colors.up : colors.down}
        />
      </mesh>
      {/* Invisible pick volume: the actual raycast target. */}
      <mesh
        onPointerOver={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onPortHover(ref, e.clientX, e.clientY);
        }}
        onPointerOut={(e: ThreeEvent<PointerEvent>) =>
          onPortHover(null, e.clientX, e.clientY)
        }
        onPointerDown={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onPortDown(ref, e.clientX, e.clientY);
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => e.stopPropagation()}
      >
        <boxGeometry args={pickSize} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} />
      </mesh>
    </group>
  );
}
