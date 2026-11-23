/**
 * The work floor: a dark one-world-unit grid (one cell = one grid cell)
 * over a large dark plane. The plane is the click target for
 * click-empty-to-deselect; device and cable handlers stop propagation so
 * clicks on them never fall through to the floor.
 */
export function FloorGrid({ onFloorClick }: { onFloorClick?: () => void }) {
  return (
    <group>
      <mesh
        rotation-x={-Math.PI / 2}
        position-y={-0.02}
        onClick={(e) => {
          e.stopPropagation();
          onFloorClick?.();
        }}
      >
        <planeGeometry args={[120, 120]} />
        <meshBasicMaterial color="#12161b" />
      </mesh>
      <gridHelper args={[48, 48, 0x2f3742, 0x20262e]} />
    </group>
  );
}
