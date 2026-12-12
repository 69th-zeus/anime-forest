import * as THREE from 'three/webgpu';
import { rng } from '../../core/layout';

/**
 * The anime canopy: instead of the asset's thousands of small photo leaves, every clump becomes a ball of large leaf-cluster
 * cards facing outward. With the clump-sphere shading normal and the hard cel ramp each ball reads as one painted mass
 * (lit yellow-green cap, cool shaded underside) with a leafy, brush-like silhouette: the Ghibli / Shinkai tree.
 */

/** Painted leaf-cluster sprite: a fan of pointed leaves, value-varied grey (the shader tints it), alpha cut-out. */
export function leafTexture(seed = 3): THREE.CanvasTexture {
  const S = 512, c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d')!;
  const r = rng(seed);
  const leaf = (x: number, y: number, len: number, w: number, a: number, v: number) => {
    g.save();
    g.translate(x, y);
    g.rotate(a);
    g.beginPath();
    g.ellipse(0, -len * 0.5, w, len * 0.5, 0, 0, Math.PI * 2); // rounded leaf: soft scalloped silhouette, no spikes up close
    const k = Math.round(v * 255);
    g.fillStyle = `rgb(${k},${k},${k})`;
    g.fill();
    g.restore();
  };
  // a rounded mass of many small leaves: nearly flat fill (the shader paints the light), a fine scalloped edge
  for (let i = 0; i < 150; i++) {
    const a = r() * Math.PI * 2, d = Math.sqrt(r()) * S * 0.29;
    const x = S / 2 + Math.cos(a) * d, y = S / 2 + Math.sin(a) * d;
    const len = S * (0.07 + r() * 0.06), w = len * (0.36 + r() * 0.12);
    leaf(x, y, len, w, a + Math.PI / 2 + (r() - 0.5) * 1.2, 0.48 + (d / (S * 0.29)) * 0.05 + r() * 0.04);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = 8;
  return t;
}

export interface CrownOptions {
  /** cards per clump at radius 1 (scaled with clump area) */
  density: number;
  /** clump radius multiplier over the measured leaf spread */
  inflate: number;
  /** card edge length as a fraction of the clump radius */
  cardSize: number;
  seed: number;
}

/**
 * Builds card geometry for the clumps. `pos` = the original leaf vertices (to measure each clump's spread), `centres` = k xyz.
 * Attributes match leafMaterial: clump (centre xyz + random), card (card centre xyz + random), uv, normal (outward).
 */
export function crownGeometry(pos: ArrayLike<number>, centres: Float32Array, o: CrownOptions, fixedRadii?: number[]): THREE.BufferGeometry {
  const k = centres.length / 3;
  // spread of each clump: mean distance of (a sample of) leaf vertices to their nearest centre
  const sum = new Float64Array(k), cnt = new Float64Array(k);
  const nv = pos.length / 3, stride = Math.max(1, Math.floor(nv / 60000));
  for (let i = 0; i < nv; i += stride) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    let best = 0, bd = Infinity;
    for (let j = 0; j < k; j++) {
      const dx = x - centres[j * 3], dy = y - centres[j * 3 + 1], dz = z - centres[j * 3 + 2];
      const d = dx * dx + dy * dy + dz * dz;
      if (d < bd) { bd = d; best = j; }
    }
    sum[best] += Math.sqrt(bd);
    cnt[best]++;
  }
  const radii = fixedRadii ?? Array.from({ length: k }, (_, j) => (cnt[j] ? sum[j] / cnt[j] : 0.3) * 1.5 * o.inflate);

  const r = rng(o.seed);
  const P: number[] = [], N: number[] = [], U: number[] = [], C: number[] = [], D: number[] = [], I: number[] = [];
  const n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  for (let j = 0; j < k; j++) {
    const cx = centres[j * 3], cy = centres[j * 3 + 1], cz = centres[j * 3 + 2], R = radii[j];
    const cr = r();
    const cards = Math.max(12, Math.round(o.density * R * R));
    for (let i = 0; i < cards; i++) {
      // fibonacci sphere + jitter; flatten the bottom a little (anime clumps sit on their branches)
      const f = (i + 0.5) / cards, phi = Math.acos(1 - 2 * f), th = i * 2.399963 + r() * 0.6;
      n.set(Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th));
      if (n.y < -0.4) n.y *= 0.6;
      n.normalize();
      const d = R * (0.55 + 0.45 * Math.cbrt(r()));
      const px = cx + n.x * d, py = cy + n.y * d * 0.85, pz = cz + n.z * d;
      // card plane: perpendicular to the outward normal, random spin, tilted a little so edges show
      t.crossVectors(Math.abs(n.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : up, n).normalize();
      b.crossVectors(n, t);
      const spin = r() * Math.PI * 2, cs = Math.cos(spin), sn = Math.sin(spin);
      const ax = t.clone().multiplyScalar(cs).addScaledVector(b, sn), ay = t.clone().multiplyScalar(-sn).addScaledVector(b, cs);
      const h = R * o.cardSize * (0.7 + r() * 0.6) * 0.5;
      const base = P.length / 3, cardR = r();
      for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        P.push(px + (ax.x * u + ay.x * v) * h, py + (ax.y * u + ay.y * v) * h, pz + (ax.z * u + ay.z * v) * h);
        N.push(n.x, n.y, n.z);
        U.push((u + 1) / 2, (v + 1) / 2);
        C.push(cx, cy, cz, cr);
        D.push(px, py, pz, cardR);
      }
      I.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setAttribute('clump', new THREE.Float32BufferAttribute(C, 4));
  g.setAttribute('card', new THREE.Float32BufferAttribute(D, 4));
  g.setIndex(I);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}
