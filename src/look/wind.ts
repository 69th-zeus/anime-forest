import { vec2, vec3, float, sin, mx_noise_float, mx_fractal_noise_float, smoothstep } from 'three/tsl';
import { uTime } from '../core/clock';
import { L } from './light';
import type { N } from '../core/types';

/** normalised wind direction (xz) */
export const windDir = (): N => (L.windDir as N).normalize();

/**
 * 0..1 gust field at world xz: broad bright bands that travel downwind (the waves that run through the meadow in the refs).
 */
export function gust(xz: N): N {
  const d = windDir();
  const along = xz.dot(d), across = xz.dot(vec2(d.y.negate(), d.x));
  const p = vec2(along.sub(uTime.mul(L.gustSpeed).mul(6)), across.mul(0.35)).mul(L.gustScale);
  return smoothstep(-0.15, 0.55, mx_fractal_noise_float(vec3(p, uTime.mul(0.05)), 3, 2.0, 0.5, 1.0));
}

/**
 * World-space sway offset for a vertex. `bend` is 0 at the anchored base and ~1 at the free tip
 * (blade height fraction, branch distance from trunk...). `stiffness` 0 = grass, ~3 = big canopy.
 * Returns roughly -0.3..1.5 units: multiply by the plant's height (m). Deterministic in uTime.
 */
export function windSway(posWorld: N, bend: N, stiffness: N = float(0)): N {
  const d = windDir();
  const xz = vec2(posWorld.x, posWorld.z);
  const g = gust(xz);
  const k = float(1).div(float(1).add(stiffness));
  const t = uTime;
  // base lean + gust push + two flutter frequencies with a per-position phase
  const phase = (mx_noise_float as N)(vec3(xz.mul(0.7), 0)).mul(6.28);
  const flutter = sin(t.mul(2.3).add(phase)).mul(0.35).add(sin(t.mul(5.1).add(phase.mul(1.7))).mul(0.15));
  const push = float(0.25).add(g.mul(0.9)).add(flutter.mul(g.mul(0.6).add(0.4)));
  const amt: N = push.mul(L.wind).mul(k).mul(bend.mul(bend));
  const side: N = sin(t.mul(1.7).add(phase.mul(0.5))).mul(0.25).mul(amt);
  return vec3(d.x.mul(amt).sub(d.y.mul(side)), amt.mul(-0.25), d.y.mul(amt).add(d.x.mul(side)));
}
