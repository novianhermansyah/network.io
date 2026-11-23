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

interface PortMarkerProps {
  deviceId: string;
  port: PortInfo;
  /** Position relative to the owning device's group origin. */
  position: [number, number, number];
  /** Hitbox size in world units (see `portHitboxSize`). */
  size: [number, number, number];
  onPortDown: (ref: EndpointRef) => void;
  onPortUp: (ref: EndpointRef) => void;
  /**
   * Hover reporting for the tooltip: `null` on leave, otherwise the
   * hovered port and the cursor position in client coordinates. The
   * tooltip itself is a DOM overlay owned by Scene — rendering DOM over
   * the canvas from inside it would steal the pointer events that R3F
   * needs to raycast with.
   */
  onPortHover: (port: PortInfo | null, x: number, y: number) => void;
}

/**
 * One port hitbox on a device chassis. Dragging from a marker starts a
 * cable gesture (Scene connects on release over another marker); the
 * markers themselves only report the raw pointer events.
 */
export function PortMarker({
  deviceId,
  port,
  position,
  size,
  onPortDown,
  onPortUp,
  onPortHover,
}: PortMarkerProps) {
  const ref: EndpointRef = { deviceId, port: port.id };

  return (
    <group position={position}>
      <mesh
        onPointerOver={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onPortHover(port, e.clientX, e.clientY);
        }}
        onPointerOut={() => onPortHover(null, 0, 0)}
        onPointerDown={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onPortDown(ref);
        }}
        onPointerUp={(e: ThreeEvent<PointerEvent>) => {
          e.stopPropagation();
          onPortUp(ref);
        }}
        onClick={(e: ThreeEvent<MouseEvent>) => e.stopPropagation()}
      >
        <boxGeometry args={size} />
        <meshStandardMaterial color={port.up ? "#57a773" : "#6d7683"} />
      </mesh>
    </group>
  );
}
