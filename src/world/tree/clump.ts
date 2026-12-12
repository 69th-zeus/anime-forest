import { rng } from '../../core/layout';

/** Per-vertex foliage data for the "Ghibli tree" shading. Pure (no three), so it can be checked in node. */
export interface Clumps {
  /** vec4 per vertex: clump centre xyz (object space), clump random 0..1 */
  clump: Float32Array;
  /** vec4 per vertex: leaf-card centre xyz (object space), card random 0..1 */
  card: Float32Array;
  /** k clump centres, xyz */
  centres: Float32Array;
  k: number;
  cards: number;
}

/**
 * Splits leaf geometry into cards (connected triangles) and k-means clusters the card centres into k clumps.
 * A whole card always lands in one clump, so no leaf is shaded by two balls.
 * ponytail: k-means++ seeding + Lloyd iterations over card centres, O(cards * k * iters); fine at build time for ~200k cards.
 */
export function clumpLeaves(pos: ArrayLike<number>, index: ArrayLike<number> | null, k: number, seed: number, iters = 16): Clumps {
  const nv = pos.length / 3;
  // --- cards: union-find over triangle edges
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a: number) => {
    while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
    return a;
  };
  const unite = (a: number, b: number) => { a = find(a); b = find(b); if (a !== b) parent[a] = b; };
  const ni = index ? index.length : nv;
  for (let t = 0; t + 2 < ni; t += 3) {
    const a = index ? index[t] : t, b = index ? index[t + 1] : t + 1, c = index ? index[t + 2] : t + 2;
    unite(a, b); unite(b, c);
  }
  const cardOf = new Int32Array(nv);
  const id = new Int32Array(nv).fill(-1);
  let nc = 0;
  for (let i = 0; i < nv; i++) { const r = find(i); if (id[r] < 0) id[r] = nc++; cardOf[i] = id[r]; }
  const cc = new Float64Array(nc * 3), cw = new Float64Array(nc);
  for (let i = 0; i < nv; i++) {
    const c = cardOf[i];
    cc[c * 3] += pos[i * 3]; cc[c * 3 + 1] += pos[i * 3 + 1]; cc[c * 3 + 2] += pos[i * 3 + 2]; cw[c]++;
  }
  for (let c = 0; c < nc; c++) { cc[c * 3] /= cw[c]; cc[c * 3 + 1] /= cw[c]; cc[c * 3 + 2] /= cw[c]; }

  // --- k-means++ seeding over card centres (weighted by vertex count)
  const r = rng(seed);
  k = Math.max(1, Math.min(k, nc));
  const cen = new Float64Array(k * 3);
  const d2 = new Float64Array(nc).fill(Infinity);
  const dist = (c: number, j: number) => {
    const x = cc[c * 3] - cen[j * 3], y = cc[c * 3 + 1] - cen[j * 3 + 1], z = cc[c * 3 + 2] - cen[j * 3 + 2];
    return x * x + y * y + z * z;
  };
  let pick = Math.floor(r() * nc);
  for (let j = 0; j < k; j++) {
    cen[j * 3] = cc[pick * 3]; cen[j * 3 + 1] = cc[pick * 3 + 1]; cen[j * 3 + 2] = cc[pick * 3 + 2];
    let sum = 0;
    for (let c = 0; c < nc; c++) { d2[c] = Math.min(d2[c], dist(c, j)); sum += d2[c] * cw[c]; }
    let target = r() * sum;
    pick = nc - 1;
    for (let c = 0; c < nc; c++) { target -= d2[c] * cw[c]; if (target <= 0) { pick = c; break; } }
  }

  // --- Lloyd iterations
  const lab = new Int32Array(nc);
  const acc = new Float64Array(k * 4);
  for (let it = 0; it < iters; it++) {
    acc.fill(0);
    for (let c = 0; c < nc; c++) {
      let best = 0, bd = Infinity;
      for (let j = 0; j < k; j++) { const d = dist(c, j); if (d < bd) { bd = d; best = j; } }
      lab[c] = best;
      acc[best * 4] += cc[c * 3] * cw[c]; acc[best * 4 + 1] += cc[c * 3 + 1] * cw[c]; acc[best * 4 + 2] += cc[c * 3 + 2] * cw[c]; acc[best * 4 + 3] += cw[c];
    }
    for (let j = 0; j < k; j++) {
      const w = acc[j * 4 + 3];
      if (w > 0) { cen[j * 3] = acc[j * 4] / w; cen[j * 3 + 1] = acc[j * 4 + 1] / w; cen[j * 3 + 2] = acc[j * 4 + 2] / w; }
    }
  }

  const clumpRand = Array.from({ length: k }, r);
  const cardRand = Array.from({ length: nc }, r);
  const clump = new Float32Array(nv * 4), card = new Float32Array(nv * 4);
  for (let i = 0; i < nv; i++) {
    const c = cardOf[i], j = lab[c];
    clump[i * 4] = cen[j * 3]; clump[i * 4 + 1] = cen[j * 3 + 1]; clump[i * 4 + 2] = cen[j * 3 + 2]; clump[i * 4 + 3] = clumpRand[j];
    card[i * 4] = cc[c * 3]; card[i * 4 + 1] = cc[c * 3 + 1]; card[i * 4 + 2] = cc[c * 3 + 2]; card[i * 4 + 3] = cardRand[c];
  }
  return { clump, card, centres: new Float32Array(cen), k, cards: nc };
}
