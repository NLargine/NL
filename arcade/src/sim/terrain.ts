export const MAP_SIZE = 128;
export const HALF_MAP = MAP_SIZE / 2;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic tactical heightmap:
 * - Two elevated HQ plateaus at SW (-44, 40) and NE (44, -40)
 * - Central contested basin with a low raised citadel ridge
 * - Flanking ridgelines creating natural lanes and choke points
 */
export function getTerrainHeight(x: number, z: number): number {
  const nx = x / HALF_MAP;
  const nz = z / HALF_MAP;

  // Base gentle tactical undulation
  let h =
    Math.sin(nx * 3.1 + 0.4) * Math.cos(nz * 2.7 - 0.3) * 1.45 +
    Math.sin((nx + nz) * 4.5) * 0.48 +
    Math.cos((nx - nz) * 6.2) * 0.22;

  // Subtle rim elevation around outer border of the theater
  const edgeDist = Math.max(Math.abs(nx), Math.abs(nz));
  h += smoothstep(0.76, 1.0, edgeDist) * 6.5;

  // Two tactical mid-flank ridges framing the central valley
  const ridge1 = Math.exp(-((x + 14) * (x + 14) + (z + 18) * (z + 18)) / 240) * 3.6;
  const ridge2 = Math.exp(-((x - 14) * (x - 14) + (z - 18) * (z - 18)) / 240) * 3.6;
  h += ridge1 + ridge2;

  // Flatten HQ plateaus cleanly so bases sit flush
  const swDist = Math.hypot(x + 42, z - 38);
  const neDist = Math.hypot(x - 42, z + 38);
  const swBlend = 1 - smoothstep(8, 20, swDist);
  const neBlend = 1 - smoothstep(8, 20, neDist);

  // Flatten center node slightly
  const centerDist = Math.hypot(x, z);
  const centerBlend = 1 - smoothstep(6, 16, centerDist);

  h = h * (1 - swBlend) + 2.4 * swBlend;
  h = h * (1 - neBlend) + 2.4 * neBlend;
  h = h * (1 - centerBlend) + 1.0 * centerBlend;

  return h;
}

export function clampToMap(x: number, z: number, margin = 6): { x: number; z: number } {
  const limit = HALF_MAP - margin;
  return {
    x: Math.max(-limit, Math.min(limit, x)),
    z: Math.max(-limit, Math.min(limit, z)),
  };
}
