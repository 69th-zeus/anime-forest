import { float, sin, cos, vec2 } from 'three/tsl';
import type { N } from './types';

/**
 * Scene layout contract shared by every module. Metres, Y up.
 * The camera's home view looks from the meadow (+Z) toward the hero tree at the origin (-Z).
 * The sun sits high behind-left of the tree, so the canopy shade falls toward +X/+Z where the knight rests.
 */
export const TREE = { x: 0, z: 0, scale: 2.6, trunkRadius: 0.9 };
/** knight hips, sitting back against the roots on the shaded side; rotY 0 = facing +Z (the camera) */
export const KNIGHT = { x: 0.86, z: 0.9, rotY: 0.62 };
/** half size of the built ground (square) */
export const WORLD = 60;
/** meadow clearing: grass density falls off past this radius from the tree into the tree line */
export const CLEARING = 26;

/** deterministic PRNG (mulberry32) */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ground: gentle rolling meadow, flattened near the tree, rising softly behind it
const flat = (r: number) => Math.min(1, Math.max(0, (r - 3) / 6));
/** ground height at (x, z), metres */
export function height(x: number, z: number): number {
  const r = Math.hypot(x - TREE.x, z - TREE.z);
  const roll = 0.35 * Math.sin(x * 0.13 + 1.3) * Math.cos(z * 0.11 - 0.4) + 0.18 * Math.sin(x * 0.31 - z * 0.27);
  const rise = Math.max(0, -z - 8) * 0.06; // the far side climbs into the tree line
  return roll * flat(r) + rise + 0.12 * Math.exp(-r * r / 6); // small mound under the tree
}

/** same as height(), as a TSL node of a vec2 (x, z) */
export function heightNode(p: N): N {
  const d = vec2(p.x.sub(TREE.x), p.y.sub(TREE.z));
  const r = d.length();
  const f = r.sub(3).div(6).clamp(0, 1);
  const roll = float(0.35).mul(sin(p.x.mul(0.13).add(1.3))).mul(cos(p.y.mul(0.11).sub(0.4)))
    .add(float(0.18).mul(sin(p.x.mul(0.31).sub(p.y.mul(0.27)))));
  const rise = p.y.negate().sub(8).max(0).mul(0.06);
  return roll.mul(f).add(rise).add(r.mul(r).div(-6).exp().mul(0.12));
}
