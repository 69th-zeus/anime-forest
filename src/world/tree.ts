import * as THREE from 'three/webgpu';
import {
  float, vec2, vec3, vec4, uniform, attribute, varying, texture, mix, smoothstep, luminance, hue, sin, cos, mx_noise_float, mx_fractal_noise_float, mx_worley_noise_float, positionWorld,
  positionLocal, positionGeometry, normalLocal, normalGeometry, modelWorldMatrix, modelWorldMatrixInverse, modelPosition, modelScale,
  transformNormalToView, cameraViewMatrix,
} from 'three/tsl';
import type { Ctx, Part, N } from '../core/types';
import { TREE, height, rng } from '../core/layout';
import { uTime } from '../core/clock';
import { L, colorProxy } from '../look/light';
import { animeFromLoaded } from '../look/anime-material';
import { windSway, gust } from '../look/wind';
import { clumpLeaves } from './tree/clump';
import { crownGeometry, leafTexture } from './tree/crown';

/**
 * Hero tree + background tree line, converted to anime foliage ("Ghibli tree"): leaf cards are k-means clustered into clumps and
 * every vertex shades with the normal of its clump's sphere, so each clump reads as one cel-shaded ball.
 */

const HERO = { url: '/assets/ph/island_tree_01.glb', clumps: 90, seed: 11 };
const BG = { urls: ['/assets/ph/island_tree_02.glb', '/assets/ph/island_tree_03.glb', '/assets/ph/tree_small_02.glb'], clumps: 32, count: 10, seed: 9157 };
/** trunk base sinks this far below the ground (local units, scaled with the tree) so roots never float */
const SINK = 0.04;

/** Foliage look uniforms, shared by every tree. */
const F = {
  normalBlend: uniform(0.08), // original card normal mixed into the clump normal
  canopyBlend: uniform(0.3), // canopy-wide sphere normal mixed in (keeps the whole crown reading as one mass)
  litColor: uniform(new THREE.Color(0x7fb347)),
  darkColor: uniform(new THREE.Color(0x2b6459)),
  hueJitter: uniform(0.18), // radians per clump
  valueJitter: uniform(0.12),
  texDetail: uniform(0.2), // how much of the leaf texture's value variation survives
  translucency: uniform(0.7),
  wind: uniform(0.03), // crown sway, fraction of tree height
  bob: uniform(0.12), // per-clump bob, m
  flutter: uniform(0.025), // per-leaf flutter, m
  leafSize: uniform(1.0), // leaf cards scaled about their centre: denser clumps
  edgeNoise: uniform(0.15), // breaks the alpha edges with object-space noise
  // bark, sampled from Ghibli stills (Totoro, Mononoke, Arrietty): muted olive grey-brown that goes cool teal-grey in
  // shade and ochre-olive in sun, with patches of moss. The texture only gives value; these give the hue
  barkTint: uniform(new THREE.Color(0xcdb877)), // olive-ochre: the blue shade light cools it to Ghibli's grey-brown
  mossTint: uniform(new THREE.Color(0x86a84a)),
  moss: uniform(0.45), // share of the trunk covered in moss
  barkLight: uniform(0.27), // bark luminance floor: the value of the painted bark
  gaps: uniform(0.55), // komorebi: how much sunlight leaks through the crown (holes cut in the shadow pass only)
  gapSize: uniform(1), // >1 = bigger light spots
};

const v3 = (v: THREE.Vector3): N => vec3(v.x, v.y, v.z);
const toLocal = (offWorld: N): N => (modelWorldMatrixInverse as N).mul(vec4(offWorld, 0)).xyz;

interface Kind {
  meshes: { geometry: THREE.BufferGeometry; material: THREE.Material }[];
  leaves: THREE.MeshStandardNodeMaterial;
  leafGeometry: THREE.BufferGeometry;
  /** object space: trunk base, canopy centre; tree height and crown radius in local units */
  base: THREE.Vector3;
  canopy: THREE.Vector3;
  height: number;
  radius: number;
}

/** glTF KHR_texture_transform is lost when animeFromLoaded samples with an explicit uv(); bake it into the UVs instead. */
function bakeUvTransform(mesh: THREE.Mesh) {
  const m = mesh.material as THREE.MeshStandardMaterial;
  if (!m.map) return;
  m.map.updateMatrix();
  if (m.map.matrix.equals(new THREE.Matrix3())) return;
  const uv = mesh.geometry.getAttribute('uv') as THREE.BufferAttribute;
  const v = new THREE.Vector2();
  for (let i = 0; i < uv.count; i++) { v.fromBufferAttribute(uv, i).applyMatrix3(m.map.matrix); uv.setXY(i, v.x, v.y); }
  for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) if (t) { t.offset.set(0, 0); t.repeat.set(1, 1); t.rotation = 0; t.updateMatrix(); }
}

/** (re)computes the clump / card attributes of a leaf geometry */
function assignClumps(g: THREE.BufferGeometry, k: number, seed: number) {
  // the Poly Haven GLBs are interleaved (stride 32): attribute.array is the whole interleaved buffer, so unpack xyz
  const pos = g.getAttribute('position');
  const xyz = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) { xyz[i * 3] = pos.getX(i); xyz[i * 3 + 1] = pos.getY(i); xyz[i * 3 + 2] = pos.getZ(i); }
  const c = clumpLeaves(xyz, g.index ? g.index.array : null, k, seed);
  return { xyz, centres: c.centres };
}

/** crown look: cards per clump (x radius^2), clump inflation, card size (fraction of clump radius) */
const CROWN = { density: 70, inflate: 1.3, cardSize: 0.95 };
let leafTex: THREE.CanvasTexture | null = null;

/** World-space crown sway: one coherent motion for the whole tree, bend grows with height above the base and distance from the trunk. */
function crownSway(p: N, k: Pick<Kind, 'base' | 'height' | 'radius'>): N {
  const up = p.y.sub(k.base.y).div(k.height).clamp(0, 1);
  const out = vec2(p.x, p.z).sub(vec2(k.base.x, k.base.z)).length().div(k.radius).clamp(0, 1);
  return windSway(modelPosition, up.mul(0.7).add(out.mul(0.3))).mul(F.wind).mul(k.height).mul((modelScale as N).y);
}

/**
 * Shadow-pass mask for the crown cards (false = discard): round holes laid out on the plane perpendicular to the sun, so
 * every leaf layer along a sun ray opens at the same place and a pool of light reaches the ground / the knight. Clustered by
 * a large noise (some areas leak a lot, some none) and swaying with the wind, so the dapples drift like real komorebi.
 */
function komorebi(): N {
  const s: N = (L.sunDir as N).normalize();
  const u = vec3(0, 1, 0).cross(s).normalize();
  const v = s.cross(u);
  const w: N = positionWorld;
  const q: N = vec2(w.dot(u), w.dot(v)).div(F.gapSize);
  const t: N = uTime.mul(L.goboSpeed);
  const sway: N = vec2(sin(t.mul(1.3).add(q.y.mul(0.4))), cos(t.mul(1.1).add(q.x.mul(0.3)))).mul(0.12);
  const cluster: N = mx_fractal_noise_float(vec3(q.mul(0.35), t.mul(0.05)), 2, 2, 0.5, 1);
  const r: N = smoothstep(-0.15, 0.45, cluster).mul(0.42).mul(F.gaps);
  const cell: N = mx_worley_noise_float(q.mul(2.2).add(sway));
  return cell.greaterThan(r);
}

/** bark hue: barkTint with crisp-edged moss patches, streaked along the trunk (texture saturation is zeroed: value only) */
function barkPaint(): N {
  const p: N = positionGeometry;
  const n: N = mx_fractal_noise_float(p.mul(vec3(4, 1.2, 4)), 3, 2, 0.5, 1);
  const m: N = smoothstep(0.12, 0.16, n.add((F.moss as N).sub(0.5).mul(0.8)).add(normalGeometry.y.mul(0.15)));
  return mix(F.barkTint as N, F.mossTint as N, m);
}

function leafMaterial(src: THREE.MeshStandardMaterial, k: Omit<Kind, 'meshes' | 'leaves' | 'leafGeometry'>) {
  const clump: N = attribute('clump', 'vec4'), card: N = attribute('card', 'vec4');
  const P: N = positionGeometry;

  // shading normal: clump sphere, blended toward the canopy sphere and the original card normal; to view space in the vertex stage
  let n: N = P.sub(clump.xyz).normalize();
  n = (mix(n, P.sub(v3(k.canopy)).normalize(), F.canopyBlend) as N).normalize();
  n = (mix(n, normalGeometry, F.normalBlend) as N).normalize();
  const shadingNormal: N = varying(transformNormalToView(n)).normalize();

  // ponytail: translucency is typed as a number in AnimeOptions; a uniform node works at runtime and makes it a live slider
  const m = animeFromLoaded(src, { shadingNormal, translucency: F.translucency as unknown as number, ink: false });

  // colour: anime palette picked by how the clump faces the sun (lit yellow-green, shade deep green), per-clump hue/value jitter,
  // a little of the (flattened) leaf texture's value. ponytail: 0.2 = approx mean linear luminance of the Poly Haven leaf atlases
  const map = src.map!;
  const tex: N = texture(map);
  const sunV: N = (cameraViewMatrix as N).mul(vec4(L.sunDir, 0)).xyz.normalize();
  const facing = smoothstep(-0.1, 0.35, shadingNormal.dot(sunV)); // narrow: each clump reads as a lit cap over a shaded body
  const j: N = clump.w.mul(2).sub(1), j2: N = clump.w.mul(7.31).fract().mul(2).sub(1);
  let col: N = mix(F.darkColor, F.litColor, facing);
  col = hue(col, j.mul(F.hueJitter)).mul(j2.mul(F.valueJitter).add(1));
  col = col.mul(mix(float(1), luminance(tex.rgb).div(0.2).clamp(0.4, 1.8), F.texDetail));
  const alpha: N = (texture(map) as N).a.add((mx_noise_float as N)(P.mul(30)).mul(F.edgeNoise));
  m.colorNode = vec4(col, alpha);
  m.opacityNode = null;
  // the lighting model's ambient reads normalWorld: drive it from the clump normal too, else shaded clumps speckle per card
  m.normalNode = shadingNormal;
  // map unset: the shadow pass then takes alpha from colorNode only (same noisy edge as the beauty pass); unused maps never upload
  m.map = null; m.normalMap = null; m.roughnessMap = null; m.metalnessMap = null;

  // wind: inflated card -> crown sway + per-clump bob + per-leaf flutter (also drives the shadow pass, so the dapples move)
  const p: N = card.xyz.add((positionLocal as N).sub(card.xyz).mul(F.leafSize));
  const cw: N = (modelWorldMatrix as N).mul(vec4(clump.xyz, 1)).xyz;
  const cBend = clump.y.sub(k.base.y).div(k.height).clamp(0, 1);
  const nW: N = (modelWorldMatrix as N).mul(vec4(normalLocal, 0)).xyz.normalize();
  const flut: N = sin(uTime.mul(7.3).add(card.w.mul(6.283)).add((positionLocal as N).sub(card.xyz).length().mul(40)))
    .mul(F.flutter).mul(gust(vec2(cw.x, cw.z)).add(0.3));
  const off: N = crownSway(p, k).add(windSway(cw, cBend).mul(F.bob)).add(nW.mul(flut));
  m.positionNode = p.add(toLocal(off));
  m.maskShadowNode = komorebi();
  return m;
}

async function convert(ctx: Ctx, url: string, clumps: number, seed: number, detail: boolean): Promise<Kind> {
  const gltf = await ctx.load(url);
  const src: THREE.Mesh[] = [];
  gltf.scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) src.push(o as THREE.Mesh); });
  const role = (m: THREE.Mesh) => {
    const name = (m.material as THREE.Material).name;
    return /leaves/.test(name) ? 'leaves' : /branches/.test(name) ? 'branches' : 'trunk';
  };
  const trunk = src.find((m) => role(m) === 'trunk')!;
  const leafMesh = src.find((m) => role(m) === 'leaves')!;

  // trunk base = centre of the lowest trunk vertices (the asset origin is not the trunk)
  const tp = trunk.geometry.getAttribute('position') as THREE.BufferAttribute;
  let minY = Infinity;
  for (let i = 0; i < tp.count; i++) minY = Math.min(minY, tp.getY(i));
  const base = new THREE.Vector3(0, minY, 0);
  let nb = 0;
  for (let i = 0; i < tp.count; i++) if (tp.getY(i) < minY + 0.05) { base.x += tp.getX(i); base.z += tp.getZ(i); nb++; }
  base.x /= nb; base.z /= nb;

  const lg = leafMesh.geometry;
  lg.computeBoundingBox();
  const lb = lg.boundingBox!;
  const canopy = lb.getCenter(new THREE.Vector3());
  const radius = ((lb.max.x - lb.min.x) + (lb.max.z - lb.min.z)) / 4;
  const box = new THREE.Box3();
  for (const m of src) { m.geometry.computeBoundingBox(); box.union(m.geometry.boundingBox!); }
  const k = { base, canopy, radius, height: box.max.y - minY };

  // anime crown: the photo leaves only tell us where the clumps are; they are replaced by big painted leaf-cluster cards
  const { xyz, centres } = assignClumps(lg, clumps, seed);
  const crown = crownGeometry(xyz, centres, { ...CROWN, seed });
  leafTex ??= leafTexture();
  const crownSrc = new THREE.MeshStandardMaterial({ name: 'crown_leaves', map: leafTex, alphaTest: 0.5, side: THREE.DoubleSide });
  let leaves!: THREE.MeshStandardNodeMaterial;
  const meshes = src.map((mesh) => {
    let material: THREE.MeshStandardNodeMaterial;
    if (mesh === leafMesh) {
      material = leaves = leafMaterial(crownSrc, k);
      return { geometry: crown, material };
    }
    else {
      bakeUvTransform(mesh);
      material = animeFromLoaded(mesh.material as THREE.Material, { ink: true, detail: 0.35, tint: barkPaint(), floor: F.barkLight, saturation: 0 }); // bark: flat paint with some painted texture (no normal map)
      material.roughnessMap = null; material.metalnessMap = null; // the anime lighting has no roughness term
      material.positionNode = (positionLocal as N).add(toLocal(crownSway(positionLocal, k)));
    }
    return { geometry: mesh.geometry, material };
  });
  lg.dispose();
  return { meshes, leaves, leafGeometry: crown, ...k };
}

/** one tree: trunk base on the ground at (x, z), shared geometry + materials */
function place(k: Kind, x: number, z: number, rotY: number, s: number) {
  const g = new THREE.Group();
  g.position.set(x, height(x, z) - SINK * s, z);
  g.rotation.y = rotY;
  g.scale.setScalar(s);
  for (const { geometry, material } of k.meshes) {
    const m = new THREE.Mesh(geometry, material);
    m.position.copy(k.base).negate();
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

export async function build(ctx: Ctx): Promise<Part> {
  const [hero, ...bgKinds] = await Promise.all([
    convert(ctx, HERO.url, HERO.clumps, HERO.seed, true),
    ...BG.urls.map((u, i) => convert(ctx, u, BG.clumps, BG.seed + i, false)),
  ]);

  const heroGroup = place(hero, TREE.x, TREE.z, 0, TREE.scale);
  ctx.scene.add(heroGroup);
  heroGroup.updateMatrixWorld(true);
  const cc = heroGroup.children[0].localToWorld(hero.canopy.clone());
  (L.goboCenter.value as THREE.Vector2).set(cc.x, cc.z);
  L.goboRadius.value = hero.radius * TREE.scale;

  // background ring: mostly behind (-Z) and far to the sides, never in the home view between camera and knight
  const bg = new THREE.Group();
  const r = rng(BG.seed);
  const spots: [number, number][] = [];
  for (let tries = 0; spots.length < BG.count && tries < 4000; tries++) {
    const a = r() * Math.PI * 2, R = 16 + r() * 24, s = 2 + r() * 1.5, rot = r() * Math.PI * 2;
    const x = Math.sin(a) * R, z = -Math.cos(a) * R;
    const k = bgKinds[spots.length % bgKinds.length];
    // crown reach from the trunk (the crowns are off-centre, any rotation): the whole disc must stay out of z>3 && |x|<10
    const reach = s * (Math.hypot(k.canopy.x - k.base.x, k.canopy.z - k.base.z) + k.radius);
    if (z + reach > 3 && Math.abs(x) - reach < 10) continue;
    if (z > 0 && r() > 0.35) continue; // mostly the -Z half
    if (spots.some(([px, pz]) => Math.hypot(px - x, pz - z) < 9)) continue;
    spots.push([x, z]);
    bg.add(place(k, x, z, rot, s));
  }
  ctx.scene.add(bg);

  // tree line: painted bushes (a few crown clumps sitting on the ground), the anime replacement for scanned shrubs
  const bushK = { base: new THREE.Vector3(), canopy: new THREE.Vector3(0, 0.9, 0), height: 2, radius: 1.6 };
  leafTex ??= leafTexture();
  const bushMat = leafMaterial(new THREE.MeshStandardMaterial({ name: 'bush_leaves', map: leafTex, alphaTest: 0.5, side: THREE.DoubleSide }), bushK);
  const br = rng(777);
  const bushGeos = Array.from({ length: 8 }, (_, v) => {
    const n = 3 + Math.floor(br() * 4), cs = new Float32Array(n * 3), radii: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = br() * Math.PI * 2, d = i === 0 ? 0 : 0.4 + br() * 0.6;
      cs[i * 3] = Math.cos(a) * d; cs[i * 3 + 1] = 0.55 + br() * 0.7 + (i === 0 ? 0.3 : 0); cs[i * 3 + 2] = Math.sin(a) * d;
      radii.push(0.55 + br() * 0.5);
    }
    return crownGeometry([], cs, { ...CROWN, seed: 900 + v }, radii);
  });
  const bushes = new THREE.Group();
  const bushSpots: [number, number][] = [];
  for (let tries = 0; bushSpots.length < 90 && tries < 6000; tries++) {
    const a = br() * Math.PI * 2, R = 12 + br() * 22, x = Math.sin(a) * R, z = -Math.cos(a) * R;
    if (z > 2 && Math.abs(x) < 13) continue; // keep the meadow toward the home camera open
    if (bushSpots.some(([px, pz]) => Math.hypot(px - x, pz - z) < 2.2)) continue;
    bushSpots.push([x, z]);
    const m = new THREE.Mesh(bushGeos[bushSpots.length % bushGeos.length], bushMat);
    const s = 1 + br() * 1.4;
    m.position.set(x, height(x, z) - 0.1, z);
    m.rotation.y = br() * Math.PI * 2;
    m.scale.set(s, s * (0.8 + br() * 0.4), s);
    m.castShadow = m.receiveShadow = true;
    bushes.add(m);
  }
  ctx.scene.add(bushes);

  const leafMats = [...[hero, ...bgKinds].map((k) => k.leaves), bushMat];
  const s = { alphaCutoff: hero.leaves.alphaTest, background: true };
  const f = ctx.gui.addFolder('Foliage');
  f.add(F.normalBlend, 'value', 0, 1, 0.01).name('normal blend');
  f.add(F.canopyBlend, 'value', 0, 1, 0.01).name('canopy blend');
  f.addColor(colorProxy(F.litColor), 'hex').name('lit colour');
  f.addColor(colorProxy(F.darkColor), 'hex').name('dark colour');
  f.add(F.hueJitter, 'value', 0, 1, 0.01).name('hue jitter');
  f.add(F.valueJitter, 'value', 0, 0.5, 0.01).name('value jitter');
  f.add(F.texDetail, 'value', 0, 1, 0.01).name('texture detail');
  f.add(F.translucency, 'value', 0, 2, 0.01).name('translucency');
  f.add(F.wind, 'value', 0, 0.15, 0.001).name('wind amount');
  f.add(F.bob, 'value', 0, 0.5, 0.005).name('clump bob (m)');
  f.add(F.flutter, 'value', 0, 0.1, 0.001).name('flutter (m)');
  f.add(F.leafSize, 'value', 0.6, 2, 0.01).name('leaf size');
  f.add(F.edgeNoise, 'value', 0, 0.5, 0.01).name('edge noise');
  f.addColor(colorProxy(F.barkTint), 'hex').name('bark colour');
  f.addColor(colorProxy(F.mossTint), 'hex').name('moss colour');
  f.add(F.moss, 'value', 0, 1, 0.01).name('moss');
  f.add(F.barkLight, 'value', 0, 0.6, 0.01).name('bark lightness');
  f.add(F.gaps, 'value', 0, 1.5, 0.01).name('light through leaves');
  f.add(F.gapSize, 'value', 0.3, 3, 0.01).name('light spot size');
  f.add(s, 'alphaCutoff', 0.05, 0.95, 0.01).name('leaf alpha cutoff').onChange((v: number) => { for (const m of leafMats) m.alphaTest = v; });
  f.add(s, 'background').name('background trees').onChange((v: boolean) => { bg.visible = v; bushes.visible = v; });

  return { name: 'tree' };
}
