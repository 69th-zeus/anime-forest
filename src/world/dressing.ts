import * as THREE from 'three/webgpu';
import { uniform, color, vec3, vec4, mix, positionLocal, texture, smoothstep, mrt, packNormalToRGB, normalViewGeometry } from 'three/tsl';
import { SimplexNoise } from 'three/addons/math/SimplexNoise.js';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import type { Ctx, Part, N } from '../core/types';
import { TREE, KNIGHT, CLEARING, height, heightNode, rng } from '../core/layout';
import { animeify, type AnimeOptions } from '../look/anime-material';
import { windSway } from '../look/wind';
import { G as GRASS } from './grass';
import { colorProxy } from '../look/light';

/**
 * Static dressing: roots + moss at the hero trunk, meadow flowers, the tree-line understory, rocks, stump, log, mushrooms, twigs.
 * Everything is placed once at build time with seeded rng and drawn as InstancedMeshes (one per asset primitive).
 * Plants sway in the vertex shader (wind.ts), deterministic in uTime.
 */

const U = {
  /** MRT mask.r on flower petals (extra bloom) */
  flowerGlow: uniform(0.45),
  /** multiplies the sway of every plant and flower */
  plantWind: uniform(1),
  /** multiplies the albedo of understory, ground cover and moss */
  plantTint: uniform(color(0xdce8d4)),
};

const TAU = Math.PI * 2;
const CAM = { x: 4.5, z: 10 }; // home camera (main.ts): its sight line to the knight stays clear of tall dressing
const KF = { x: Math.sin(KNIGHT.rotY), z: Math.cos(KNIGHT.rotY) }; // knight forward = where his legs go

// ---------------------------------------------------------------- placement rules (build time, deterministic)

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const sstep = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = clamp01(((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz));
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}
/** margin (m) outside the knight's keep-out: r 0.9 around the hips, r 0.7 along the legs (1.3 m forward) */
const knightGap = (x: number, z: number) => Math.min(
  Math.hypot(x - KNIGHT.x, z - KNIGHT.z) - 0.9,
  segDist(x, z, KNIGHT.x, KNIGHT.z, KNIGHT.x + KF.x * 1.3, KNIGHT.z + KF.z * 1.3) - 0.7,
);
// ponytail: mirrors pathX() in world/ground.ts (footpath from the camera to the knight's feet); keep in sync if that changes
const pathGap = (x: number, z: number) =>
  z < 1.5 || z > 26 ? 9 : Math.abs(x - (1.3 + 0.13 * z + 0.55 * Math.sin(0.5 * z - 0.6))) - 0.55;
const treeR = (x: number, z: number) => Math.hypot(x - TREE.x, z - TREE.z);
/** 1 behind the tree (-Z, away from the camera), 0 on the meadow side */
const behind = (x: number, z: number) => 0.5 - 0.5 * (z - TREE.z) / Math.max(treeR(x, z), 1e-3);

/** false where nothing of footprint radius `rad` / height `h` may go: trunk, knight, footpath, home sight line (tall only) */
function free(x: number, z: number, rad: number, h: number) {
  if (treeR(x, z) < TREE.trunkRadius + 0.25 + rad * 0.5) return false;
  if (knightGap(x, z) < rad * 0.6) return false;
  if (pathGap(x, z) < rad * 0.4) return false;
  return h < 0.35 || segDist(x, z, CAM.x, CAM.z, KNIGHT.x, KNIGHT.z) > 1.3 + rad;
}

/** lowest ground under a footprint of radius r, so wide things don't float on slopes */
const ground = (x: number, z: number, r: number) =>
  Math.min(height(x, z), height(x + r, z), height(x - r, z), height(x, z + r), height(x, z - r));

const noise = new SimplexNoise({ random: rng(11) });
/** -1..1 patches with feature size ~1/f m; `o` decorrelates layers */
const clump = (x: number, z: number, f: number, o = 0) => noise.noise(x * f + o * 17.3, z * f - o * 9.1);

/** uniform-area ring sampler around (cx, cz) */
const ring = (r0: number, r1: number, cx: number = TREE.x, cz: number = TREE.z) => (r: () => number): [number, number] => {
  const a = r() * TAU, d = Math.sqrt(r0 * r0 + r() * (r1 * r1 - r0 * r0));
  return [cx + Math.sin(a) * d, cz + Math.cos(a) * d];
};

/** tree-line band: starts ~22 m out on the meadow side, ~12 m behind the tree, with a ragged inner edge */
const band = (x: number, z: number) => {
  const inner = CLEARING - 4 - 10 * behind(x, z);
  return sstep(inner, inner + 3, treeR(x, z) + clump(x, z, 0.15, 3) * 2.5);
};
/** under the canopy edge: r ~4..9, denser behind the tree */
const canopyEdge = (x: number, z: number) => {
  const r = treeR(x, z);
  return sstep(2.5, 4.5, r) * (1 - sstep(8, 9.5, r)) * (0.25 + 0.75 * behind(x, z));
};

// ---------------------------------------------------------------- assets

interface Variant { geo: THREE.BufferGeometry; mat: THREE.Material; local: THREE.Matrix4; h: number; r: number; bottom: number }

/** every LOD0 mesh of a glTF as a placeable variant, centred on its xz bounds (node translation dropped, rotation/scale kept) */
async function variants(ctx: Ctx, url: string): Promise<Variant[]> {
  const scene = (await ctx.load(url)).scene as unknown as THREE.Object3D;
  scene.updateMatrixWorld(true);
  const out: Variant[] = [];
  scene.traverse((o) => {
    const m = o as THREE.Mesh;
    // ponytail: every dressing asset has one primitive per node, so one Mesh = one variant
    if (!m.isMesh || /LOD[1-9]/.test(m.name)) return;
    const local = m.matrixWorld.clone().setPosition(0, 0, 0);
    m.geometry.computeBoundingBox();
    const b = m.geometry.boundingBox!.clone().applyMatrix4(local);
    // some assets are authored off their pivot (shrub_01 / shrub_04 extend 2.5 m / 0.5 m to one side): centre the footprint
    const cx = (b.min.x + b.max.x) / 2, cz = (b.min.z + b.max.z) / 2;
    local.premultiply(new THREE.Matrix4().makeTranslation(-cx, 0, -cz));
    b.translate(new THREE.Vector3(-cx, 0, -cz));
    out.push({
      geo: m.geometry, mat: m.material as THREE.Material, local,
      h: b.max.y, bottom: b.min.y, r: Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z),
    });
  });
  return out;
}

interface P { v: number; x: number; z: number; s: number; ry: number; y?: number }

interface Spec {
  n: number;
  seed: number;
  area: (r: () => number) => [number, number];
  /** acceptance probability 0..1; `free()` is applied on top */
  accept: (x: number, z: number) => number;
  scale: [number, number];
  weights?: number[];
}

/** rejection-sample up to n placements; the output order is spatially random, so any prefix is an even thinning */
function scatter(vs: Variant[], o: Spec): P[] {
  const r = rng(o.seed), out: P[] = [];
  const w = o.weights ?? vs.map(() => 1), sum = w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < o.n * 40 && out.length < o.n; i++) {
    const [x, z] = o.area(r);
    let u = r() * sum, v = 0;
    while (u > w[v] && v < w.length - 1) u -= w[v++];
    const s = o.scale[0] + r() * (o.scale[1] - o.scale[0]);
    const ry = r() * TAU;
    if (r() < o.accept(x, z) && free(x, z, vs[v].r * s, vs[v].h * s)) out.push({ v, x, z, s, ry });
  }
  return out;
}

/** deterministic in-place shuffle, so a prefix of a concatenated placement list is still an even thinning */
function shuffle<T>(a: T[], seed: number): T[] {
  const r = rng(seed);
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** how a group is shaded: anime options, wind (sway height m, amplitude), petal glow, tint, shadow casting */
interface Dress {
  o: AnimeOptions;
  sway?: [number, number];
  flower?: 'yellow' | 'blue';
  tint?: boolean;
  shadow?: boolean;
  /** paint with the meadow's root -> tip ramp instead of the texture colour (atlas cards whose average is near black) */
  paint?: boolean;
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0);

/**
 * One InstancedMesh per variant. Base sits at the ground minus `sink` x height; `rest` lifts the lowest point onto the ground
 * instead (twigs). The meshes stay at identity so positionLocal in the sway shader is world space.
 */
function instances(vs: Variant[], ps: P[], d: Dress, { sink = 0.04, rest = false } = {}) {
  const out: THREE.InstancedMesh[] = [];
  vs.forEach((v, i) => {
    const mine = ps.filter((o) => o.v === i);
    if (!mine.length) return;
    const im = new THREE.InstancedMesh(v.geo, v.mat, mine.length);
    mine.forEach((o, k) => {
      const y = o.y ?? ground(o.x, o.z, v.r * o.s * 0.5) - sink * v.h * o.s - (rest ? v.bottom * o.s : 0);
      _m.compose(_p.set(o.x, y, o.z), _q.setFromAxisAngle(Y, o.ry), _s.setScalar(o.s)).multiply(v.local);
      im.setMatrixAt(k, _m);
    });
    im.computeBoundingSphere();
    im.userData.dress = d;
    out.push(im);
  });
  return out;
}

// ---------------------------------------------------------------- shading patches

/** vertex sway: bend grows from the ground (heightNode) to `H` m above it */
function sway(H: number, amp: number): N {
  const p: N = positionLocal;
  const bend = p.y.sub(heightNode(p.xz)).div(H).clamp(0, 1);
  return p.add(windSway(p, bend).mul(H * amp).mul(U.plantWind));
}

/** bloom mask only on petals (yellow: r ~ g >> b, blue: b >> g; linear albedo), never ink */
function flowerMrt(map: THREE.Texture | null, kind: 'yellow' | 'blue'): N {
  const c: N = map ? (texture(map) as N).rgb : vec3(1);
  // r/g keeps bright yellow-green leaves (linear r/g ~0.4-0.5) out of the yellow mask; petals sit at r/g ~1-1.5
  const petal = kind === 'yellow'
    ? smoothstep(0.08, 0.25, c.r.min(c.g).sub(c.b)).mul(smoothstep(0.6, 0.85, c.r.div(c.g.max(1e-3))))
    : smoothstep(0.08, 0.25, c.b.sub(c.g));
  return mrt({ mask: vec4(petal.mul(U.flowerGlow), 0, 0, 1), normal: vec4(packNormalToRGB(normalViewGeometry), 0) });
}

// ---------------------------------------------------------------- build

export async function build(ctx: Ctx): Promise<Part> {
  const ph = (id: string) => variants(ctx, `/assets/ph/${id}.glb`);
  const [
    root1, root2, moss, dandelion, celandine, periwinkle, shrub1, shrub2, shrub3, shrub4, fern, nettle, weed, grassM,
    boulder, stone, rockSet, branches, stump, log, agaric,
  ] = await Promise.all([
    ph('root_cluster_01'), ph('root_cluster_02'), ph('moss_01'), ph('dandelion_01'), ph('celandine_01'), ph('periwinkle_plant'),
    ph('shrub_01'), ph('shrub_02'), ph('shrub_03'), ph('shrub_04'), ph('fern_02'), ph('nettle_plant'), ph('weed_plant_02'),
    ph('grass_medium_02'), ph('boulder_01'), ph('stone_01'), ph('rock_moss_set_01'), ph('dry_branches_medium_01'),
    ph('tree_stump_01'), variants(ctx, '/assets/props/mossy_log.glb'), variants(ctx, '/assets/props/fly_agaric.glb'),
  ]);

  const group = new THREE.Group();
  group.name = 'dressing';
  const add = (...o: THREE.Object3D[]) => { group.add(...o); return o; };
  const plant = (o: AnimeOptions = {}) => ({ translucency: 0.45, ...o });

  // ---- roots: root_cluster_01 is a trunk-base wedge (tall back at local -Z, arms spreading to +Z).
  // The main copy sits behind the knight so he rests in the low channel between two of its arms, back against the tall part.
  // Top-down height map (scale 1): the wide channel is x 0.3..1.7 (arms at x ~0 and ~1.9, 0.6-0.9 m tall), floor z 0.4..1.4,
  // back wall ~0.8 m at z ~0. At scale 1.25 that is a ~1.7 m wide seat; the narrower channel at x -1.1..-0.5 is too tight for armour.
  const rootDress: Dress = { o: { detail: 0.1 } };
  const R1 = root1[0]; // ponytail: single node with identity transform, so a plain Mesh with its own transform is enough
  const rootMesh = (s: number) => { const m = new THREE.Mesh(R1.geo, R1.mat); m.scale.setScalar(s); m.userData.dress = rootDress; return m; };
  const rootCfg = { yaw: 0, scale: 0.95, x: 0, z: 0 };
  const NOOK = { x: 0.9, z: 0.45 }; // local xz of the hips in that channel (scale 1); the back wall then sits inside the trunk
  const main = rootMesh(rootCfg.scale);
  const placeMain = () => {
    const a = KNIGHT.rotY + rootCfg.yaw, s = rootCfg.scale, c = Math.cos(a), sn = Math.sin(a);
    const lx = NOOK.x * s, lz = NOOK.z * s;
    const x = KNIGHT.x - (lx * c + lz * sn) + rootCfg.x, z = KNIGHT.z - (-lx * sn + lz * c) + rootCfg.z;
    main.position.set(x, height(x, z) - 0.05 * s, z);
    main.rotation.y = a;
    main.scale.setScalar(s);
    main.updateMatrixWorld(true);
  };
  placeMain();
  // two more right-behind and left-behind (the main copy covers the front), back wall buried in the trunk so the flare reads as one mass
  const others = ([[2.3, 1.05], [-2.3, 1.1]] as const).map(([a, s]) => {
    const m = rootMesh(s), d = 0.99 * s - 0.35; // wall line ~0.35 m behind the trunk axis
    m.position.set(TREE.x + Math.sin(a) * d, 0, TREE.z + Math.cos(a) * d);
    m.position.y = height(m.position.x, m.position.z) - 0.05 * s;
    m.rotation.y = a;
    m.updateMatrixWorld(true);
    return m;
  });
  const roots = [main, ...others];
  add(...roots);
  // the scanned root clusters read as dirt mounds in the cel look: kept for the GUI, hidden by default (the trunk flare is enough)
  for (const m of roots) m.visible = false;

  // smaller root pieces radiating outward
  const rp = scatter(root2, { n: 16, seed: 21, area: ring(TREE.trunkRadius + 0.7, 4.6), accept: () => 1, scale: [1.1, 1.7] });
  const rr = rng(22);
  for (const p of rp) p.ry = Math.atan2(p.x - TREE.x, p.z - TREE.z) + (rr() - 0.5) * 0.7; // long axis (local z) radial
  add(...instances(root2, rp, rootDress, { sink: 0.3 }));

  // ---- moss: upward-facing points on the root surfaces, parented to each root so it follows the root GUI
  const mossDress: Dress = { o: plant({ translucency: 0.3 }), tint: true, shadow: false };
  roots.forEach((rm, i) => {
    const smp = new MeshSurfaceSampler(rm);
    // setRandomGenerator exists at runtime (r187) but is missing from @types/three
    (smp as unknown as { setRandomGenerator(f: () => number): void }).setRandomGenerator(rng(300 + i));
    smp.build();
    const r = rng(310 + i), p = new THREE.Vector3(), n = new THREE.Vector3(), w = new THREE.Vector3();
    const per: THREE.Matrix4[][] = moss.map(() => []);
    for (let k = 0; k < 1400; k++) {
      smp.sample(p, n);
      if (n.y < 0.55) continue;
      w.copy(p).applyMatrix4(rm.matrixWorld);
      if (knightGap(w.x, w.z) < 0.1) continue;
      const v = Math.floor(r() * moss.length);
      const q = new THREE.Quaternion().setFromUnitVectors(Y, n).multiply(_q.setFromAxisAngle(Y, r() * TAU));
      per[v].push(new THREE.Matrix4().compose(p.clone(), q, _s.setScalar((4 + r() * 5) / rm.scale.x)).multiply(moss[v].local));
    }
    per.forEach((ms, v) => {
      if (!ms.length) return;
      const im = new THREE.InstancedMesh(moss[v].geo, moss[v].mat, ms.length);
      ms.forEach((m, k) => im.setMatrixAt(k, m));
      im.computeBoundingSphere();
      im.userData.dress = mossDress;
      rm.add(im);
    });
  });

  // ---- flowers (counts at density 1; the GUI thins them live)
  const flowers: THREE.InstancedMesh[] = [];
  const yellow = (H: number): Dress => ({ o: { translucency: 0.5, saturation: 1.15 }, sway: [H, 0.5], flower: 'yellow', shadow: false });
  const blue: Dress = { o: { translucency: 0.45, saturation: 1.15 }, sway: [0.4, 0.45], flower: 'blue', shadow: false };
  // meadow: noise patches of a few metres plus a thin sprinkle, mostly on the camera side of the tree
  const meadow = (o: number) => (x: number, z: number) =>
    (sstep(0.1, 0.6, clump(x, z, 0.12, o)) + 0.07) * sstep(-8, 2, z - TREE.z) * sstep(3.5, 6, treeR(x, z)) * (1 - band(x, z));
  flowers.push(
    ...instances(dandelion, scatter(dandelion, {
      n: 2400, seed: 31, area: ring(3.5, CLEARING), accept: meadow(1), scale: [1, 1.6], weights: [0.12, 0.12, 0.26, 0.26, 0.24],
    }), yellow(0.22)),
    ...instances(celandine, scatter(celandine, {
      // celandine likes the half shade: nearer the canopy
      n: 1800, seed: 32, area: ring(3, 16), accept: (x, z) => meadow(2)(x, z) * (1 - sstep(10, 16, treeR(x, z))) + 0.03, scale: [1, 1.7],
    }), yellow(0.24)),
    ...instances(periwinkle, shuffle([
      // around the knight
      ...scatter(periwinkle, { n: 160, seed: 33, area: ring(0.9, 2.5, KNIGHT.x, KNIGHT.z), accept: () => 1, scale: [1, 1.5] }),
      // canopy edge patches
      ...scatter(periwinkle, {
        n: 300, seed: 34, area: ring(3.5, 9.5), accept: (x, z) => canopyEdge(x, z) * sstep(-0.1, 0.4, clump(x, z, 0.3, 4)), scale: [1, 1.6],
      }),
    ], 35), blue),
  );
  for (const f of flowers) f.userData.cap = f.count;
  add(...flowers);

  // ---- tree line + understory (alpha-tested cards: ink off by default)
  const tl = (x: number, z: number, k: number, o: number) => band(x, z) * (0.3 + 0.7 * behind(x, z)) * (0.55 + 0.45 * clump(x, z, k, o));
  const edge = (x: number, z: number, o: number) => canopyEdge(x, z) * sstep(-0.3, 0.3, clump(x, z, 0.35, o));
  const BAND = ring(11, 34), EDGE = ring(3.2, 9.5);
  const both = (a: Spec, b: Spec, vs: Variant[]) => [...scatter(vs, a), ...scatter(vs, b)];
  add(
    ...instances(shrub2, scatter(shrub2, { n: 380, seed: 41, area: BAND, accept: (x, z) => tl(x, z, 0.18, 1), scale: [1.2, 2.6] }),
      { o: plant(), tint: true, sway: [3.2, 0.12] }),
    ...instances(shrub3, both(
      { n: 260, seed: 43, area: BAND, accept: (x, z) => tl(x, z, 0.3, 3), scale: [2, 3.5] },
      { n: 60, seed: 44, area: EDGE, accept: (x, z) => edge(x, z, 1), scale: [1.6, 2.6] }, shrub3),
    { o: plant(), tint: true, sway: [0.95, 0.3] }),
    ...instances(shrub4, scatter(shrub4, { n: 120, seed: 45, area: BAND, accept: (x, z) => tl(x, z, 0.3, 4), scale: [2.5, 4] }),
      { o: plant(), tint: true, sway: [0.7, 0.3] }),
    ...instances(fern, both(
      { n: 260, seed: 46, area: BAND, accept: (x, z) => tl(x, z, 0.25, 5), scale: [1.4, 2.4] },
      { n: 70, seed: 47, area: EDGE, accept: (x, z) => edge(x, z, 2), scale: [1.3, 2.2] }, fern),
    { o: plant(), tint: true, sway: [0.75, 0.35], paint: true }),
    ...instances(grassM, both(
      { n: 300, seed: 52, area: ring(1.2, 9.5), accept: (x, z) => edge(x, z, 5) + 0.2, scale: [1.2, 2] },
      { n: 200, seed: 53, area: BAND, accept: (x, z) => tl(x, z, 0.4, 8), scale: [1.4, 2.2] }, grassM),
    { o: plant(), tint: true, sway: [0.48, 0.5], shadow: false, paint: true }),
  );

  // ---- rocks & props (opaque: inked)
  const solid: Dress = { o: { detail: 0.12 } };
  add(
    ...instances(boulder, [{ v: 0, x: -3.3, z: 2.2, s: 1.3, ry: 0.6 }], solid, { sink: 0.06 }),
    ...instances(rockSet, scatter(rockSet, {
      n: 10, seed: 61, area: ring(8, 24), accept: (x, z) => (0.3 + 0.7 * behind(x, z)) * (1 - band(x, z) * 0.5), scale: [0.35, 0.8],
    }), solid, { sink: 0 }),
    ...instances(stone, scatter(stone, {
      n: 80, seed: 62, area: ring(1.2, 20), accept: (x, z) => 0.25 + 0.75 * sstep(0.1, 0.6, clump(x, z, 0.3, 9)), scale: [1.5, 4.5],
    }), solid, { sink: 0.15 }),
    ...instances(branches, scatter(branches, { n: 18, seed: 63, area: ring(1.5, 10), accept: () => 1, scale: [1, 1.5] }),
      solid, { sink: 0, rest: true }),
    // mid-ground composition for the home camera: stump screen-right, log entering from the left edge
    ...instances(stump, [{ v: 0, x: 4.05, z: 3.2, s: 1.5, ry: 2.1 }], solid, { sink: 0.1 }),
    ...instances(log, [{ v: 0, x: 0.39, z: 5.78, s: 1, ry: 1.0 }], solid, { sink: 0.12 }),
  );

  // fly agarics on the knight's left (screen right), sitting on whatever root is there
  const ray = new THREE.Raycaster(), down = new THREE.Vector3(0, -1, 0);
  const top = (x: number, z: number) => {
    ray.set(new THREE.Vector3(x, 8, z), down);
    const hit = ray.intersectObjects(roots, false)[0];
    return Math.max(height(x, z), hit && hit.object.visible ? hit.point.y : -Infinity);
  };
  const cx = KNIGHT.x + 1.25 * KF.z + 0.3 * KF.x, cz = KNIGHT.z - 1.25 * KF.x + 0.3 * KF.z; // knight-local (1.25, 0.3)
  const ra = rng(71), shrooms: P[] = [];
  for (let i = 0; i < 9; i++) {
    const a = ra() * TAU, d = 0.45 * Math.sqrt(ra()), x = cx + Math.sin(a) * d, z = cz + Math.cos(a) * d;
    if (knightGap(x, z) > 0.05) shrooms.push({ v: 0, x, z, s: 0.55 + ra() * 0.45, ry: ra() * TAU, y: top(x, z) - 0.01 });
  }
  add(...instances(agaric, shrooms, { o: { saturation: 1.1 } }));

  // ---- anime materials, then the per-group patches
  animeify(group, (m) => (m.userData.dress as Dress | undefined)?.o ?? {});
  const done = new Set<THREE.Material>();
  group.traverse((o) => {
    const mesh = o as THREE.Mesh, d = mesh.userData.dress as Dress | undefined;
    if (!mesh.isMesh || !d) return;
    mesh.castShadow = d.shadow ?? true;
    const mat = mesh.material as THREE.MeshStandardNodeMaterial;
    if (done.has(mat)) return;
    done.add(mat);
    if (d.sway) mat.positionNode = sway(...d.sway);
    if (d.tint) { const c: N = mat.colorNode; mat.colorNode = vec4(c.rgb.mul(U.plantTint), c.a); }
    if (d.flower) mat.mrtNode = flowerMrt(mat.map, d.flower);
    if (d.paint) {
      // positionLocal is world space here (instances sit at identity, see instances())
      const k: N = (positionLocal as N).y.sub(heightNode((positionLocal as N).xz)).div(d.sway?.[0] ?? 0.5).clamp(0, 1);
      mat.colorNode = vec4(mix(GRASS.root, GRASS.tip, k).mul(U.plantTint), (mat.colorNode as N).a);
    }
  });
  ctx.scene.add(group);

  // ---- GUI
  const state = { flowerDensity: 0.6 };
  const thin = () => { for (const f of flowers) f.count = Math.round((f.userData.cap as number) * state.flowerDensity); };
  thin();
  const f = ctx.gui.addFolder('Dressing');
  f.add(state, 'flowerDensity', 0, 1, 0.01).name('flower density').onChange(thin);
  f.add(U.flowerGlow, 'value', 0, 1.5, 0.01).name('flower glow');
  f.add(U.plantWind, 'value', 0, 3, 0.01).name('plant wind');
  f.addColor(colorProxy(U.plantTint), 'hex').name('plant tint');
  const rf = f.addFolder('Knight roots (moss follows; mushrooms do not)');
  rf.add(rootCfg, 'yaw', -1.5, 1.5, 0.01).onChange(placeMain);
  rf.add(rootCfg, 'scale', 0.8, 2, 0.01).onChange(placeMain);
  rf.add(rootCfg, 'x', -1.5, 1.5, 0.01).name('shift x').onChange(placeMain);
  rf.add(rootCfg, 'z', -1.5, 1.5, 0.01).name('shift z').onChange(placeMain);
  rf.close();

  return { name: 'dressing' };
}
