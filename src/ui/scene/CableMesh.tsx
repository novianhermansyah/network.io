import { useMemo } from "react";
import * as THREE from "three";
import type { ThreeEvent } from "@react-three/fiber";

interface CableMeshProps {
  start: [number, number, number];
  end: [number, number, number];
  /** Selection highlight (the selected cable is what Delete removes). */
  selected?: boolean;
  /** Lightweight drag preview: no hitbox, no selection. */
  preview?: boolean;
  /** The packet inspector's selected delivery runs over this cable. */
  traced?: boolean;
  onSelect?: () => void;
}

/**
 * A curved cable between two endpoint positions. The visible tube is thin
 * and black; a wider transparent tube around it is the click hitbox, so
 * cables stay easy to select despite their small radius.
 */
export function CableMesh({
  start,
  end,
  selected = false,
  preview = false,
  traced = false,
  onSelect,
}: CableMeshProps) {
  const curve = useMemo(() => {
    const a = new THREE.Vector3(...start);
    const b = new THREE.Vector3(...end);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    // Sag/arc height grows with span so long runs stay readable.
    mid.y = 0.12 + a.distanceTo(b) * 0.12;
    return new THREE.QuadraticBezierCurve3(a, mid, b);
  }, [start[0], start[1], start[2], end[0], end[1], end[2]]);

  return (
    <group>
      <mesh>
        <tubeGeometry args={[curve, 24, 0.03, 8, false]} />
        {/* Canvas-bound literals (three.js material): cable colors. */}
        <meshStandardMaterial
          color={preview ? "#8a93a0" : traced ? "#22d3ee" : selected ? "#4f8ff7" : "#111111"}
          emissive={traced ? "#22d3ee" : "#000000"}
          emissiveIntensity={traced ? 0.8 : 0}
        />
      </mesh>
      {!preview && (
        <mesh
          onPointerDown={(e: ThreeEvent<PointerEvent>) => {
            e.stopPropagation();
            onSelect?.();
          }}
          onClick={(e: ThreeEvent<MouseEvent>) => e.stopPropagation()}
        >
          <tubeGeometry args={[curve, 24, 0.12, 8, false]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}
