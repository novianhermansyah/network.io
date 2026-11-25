/**
 * The work floor: a dark one-world-unit grid (one cell = one grid cell)
 * over a large dark plane. The plane is the click target for
 * click-empty-to-deselect; device and cable handlers stop propagation so
 * clicks on them never fall through to the floor. R3F synthesizes a floor
 * click for ANY press/release pair over the floor — camera-orbit drags
 * included — so the handler also reports the click's screen-pixel `delta`
 * (pointer-down to pointer-up distance) and leaves click-vs-drag
 * discrimination to the caller.
 */
export function FloorGrid({
  onFloorClick,
}: {
  onFloorClick?: (delta: number) => void;
}) {
  return (
    <group>
      <mesh
        rotation-x={-Math.PI / 2}
        position-y={-0.02}
        onClick={(e) => {
          e.stopPropagation();
          onFloorClick?.(e.delta);
        }}
      >
        <planeGeometry args={[120, 120]} />
        {/* Canvas-bound literals (three.js): floor + grid colors. */}
        <meshBasicMaterial color="#12161b" />
      </mesh>
      <gridHelper args={[48, 48, 0x2f3742, 0x20262e]} />
    </group>
  );
}
