import * as THREE from 'three/webgpu';
import {
  float, vec2, vec3, vec4, uniform, color, texture, mix, smoothstep, sin, cos, saturation,
  positionWorld, normalLocal, transformNormalToView, mx_fractal_noise_float,
} from 'three/tsl';
import type { Ctx, Part, N } from '../core/types';
import { TREE, WORLD, height, rng } from '../core/layout';
import { L, colorProxy } from '../look/light';
import { animeMaterial } from '../look/anime-material';

/**
 * Ground: the CPU-displaced terrain (meadow / canopy dirt / worn footpath, textures flattened into an anime palette)
 * and a procedural horizon ring of low forest hills and far mountains for the fog to haze out.
 */

const G = {
  meadow: uniform(color(0x6aa63c)),
  /** sunny yellow-green patches mixed into the meadow by the colour-variation noise */
  meadow2: uniform(color(0x8fb446)),
  dirt: uniform(color(0x6f6450)),
  path: uniform(color(0xa38f6c)),
  hill: uniform(color(0x3e6f5c)),
  mountain: uniform(color(0x7f93bf)),
  pathStrength: uniform(0.7),
  pathWidth: uniform(0.55),
  /** metres per texture tile */
  texScale: uniform(3.5),
  /** 0 = flat tint, 1 = full texture value/hue detail around the tint */
  detail: uniform(0.25),
  variation: uniform(0.6),
  dirtRadius: uniform(4.5),
  normal: uniform(0.05),
};

/** worn footpath centreline x(z): from the home camera area (z ~ 14) winding to the knight's feet (z ~ 2.5), as TSL. */
const pathX = (z: N) => float(1.3).add(z.mul(0.13)).add(sin(z.mul(0.5).sub(0.6)).mul(0.55));
const pathSlope = (z: N) => float(0.13).add(cos(z.mul(0.5).sub(0.6)).mul(0.275));

async function loadSet(ctx: Ctx, name: string) {
  const loader = new THREE.TextureLoader();
  const [map, nor] = await Promise.all(['diffuse', 'nor_gl'].map((k) => loader.loadAsync(`/assets/tex/${name}_${k}_2k.jpg`)));
  map.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, nor]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = Math.min(8, ctx.renderer.getMaxAnisotropy());
  }
  return { map, nor };
}

function groundMaterial(sets: { meadow: Tex; dirt: Tex; path: Tex }) {
  const p: N = positionWorld.xz;
  const wuv = vec2(p.x, p.y.negate()).div(G.texScale); // matches the plane's own uv orientation (v = -z)
  // albedo = tint * (texture / texture average): the tint owns the palette, the texture only adds flattened detail
  const layer = (t: Tex, tint: N) => {
    const s: N = texture(t.map, wuv).rgb;
    const avg: N = texture(t.map, vec2(0.5)).level(float(11)).rgb; // 2k -> mip 11 is the 1x1 average
    return tint.mul(mix(vec3(1), s.div(avg.max(1e-3)), G.detail).max(0)); // detail > 1 extrapolates: keep albedo >= 0
  };
  const nrm = (t: Tex) => texture(t.nor, wuv).rgb.mul(2).sub(1);

  // large soft colour patches
  const n1: N = mx_fractal_noise_float(vec3(p.mul(0.045), 0), 3, 2, 0.5, 1);
  const n2: N = mx_fractal_noise_float(vec3(p.mul(0.13), 7.3), 2, 2, 0.5, 1);
  const meadowTint = mix(G.meadow, G.meadow2, smoothstep(-0.25, 0.35, n1).mul(G.variation))
    .mul(n2.mul(G.variation).mul(0.3).add(1));
  const meadow = layer(sets.meadow, meadowTint);

  // canopy dirt with a noisy edge, a few mossy green islands inside
  const r = p.sub(vec2(TREE.x, TREE.z)).length();
  const edge: N = mx_fractal_noise_float(vec3(p.mul(0.4), 3.1), 3, 2, 0.5, 1).mul(1.8);
  const dirtM = smoothstep(G.dirtRadius.add(1), G.dirtRadius.sub(1), r.add(edge));
  const moss = smoothstep(0.15, 0.5, n2).mul(0.4);
  const dirt = mix(layer(sets.dirt, G.dirt.mul(n1.mul(G.variation).mul(0.2).add(1))), meadow.mul(0.8), moss);

  // faint footpath: distance to the centreline, ragged edges, patchy wear, fades in at the dirt and out past the camera
  const z = p.y;
  const d = p.x.sub(pathX(z)).abs().div(pathSlope(z).mul(pathSlope(z)).add(1).sqrt());
  const rag: N = mx_fractal_noise_float(vec3(p.mul(1.1), 11.7), 2, 2, 0.5, 1);
  const wear = smoothstep(-0.45, 0.15, mx_fractal_noise_float(vec3(p.mul(0.5), 5.2), 2, 2, 0.5, 1));
  const pathM = smoothstep(G.pathWidth, G.pathWidth.mul(0.35), d.add(rag.mul(0.25)))
    .mul(smoothstep(1.5, 3, z)).mul(smoothstep(26, 15, z)).mul(wear).mul(G.pathStrength).clamp(0, 1);
  const path = layer(sets.path, G.path);

  const albedo = mix(mix(meadow, dirt, dirtM), path, pathM);
  const m = animeMaterial({ roughness: 1, metalness: 0 });
  m.colorNode = vec4(saturation(albedo, L.albedoSaturation), 1);

  // tangent-space normal map in world xz (tangent +x, bitangent -z: the plane is identity-transformed)
  const nm: N = mix(mix(nrm(sets.meadow), nrm(sets.dirt), dirtM), nrm(sets.path), pathM);
  m.normalNode = transformNormalToView(normalLocal.add(vec3(nm.x, 0, nm.y.negate()).mul(G.normal)).normalize());
  return m;
}
type Tex = { map: THREE.Texture; nor: THREE.Texture };

function terrain(m: THREE.Material) {
  const geo = new THREE.PlaneGeometry(2 * WORLD, 2 * WORLD, 400, 400).rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, height(pos.getX(i), pos.getZ(i)));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, m);
  mesh.name = 'ground';
  mesh.receiveShadow = true;
  return mesh;
}

/** seamless value noise around the circle, 0..1; `cells` lattice points per turn */
function loopNoise(seed: number, cells: number) {
  const r = rng(seed);
  const v = Array.from({ length: cells }, r);
  return (a: number) => {
    const u = (((a / (2 * Math.PI)) % 1) + 1) % 1 * cells;
    const i = Math.floor(u), f = u - i, s = f * f * (3 - 2 * f);
    return v[i % cells] * (1 - s) + v[(i + 1) % cells] * s;
  };
}
const ss = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Horizon ring, r = 50..340 m: ground-level skirt under/around the terrain square, a band of low forest hills (ridge ~130 m,
 * bumpy crown silhouette) and a far mountain range (ridge ~285 m). max() of the two keeps them as separate layered silhouettes.
 */
function horizon(m: THREE.Material) {
  const A = 720;
  const radii: number[] = [];
  for (let r = 50; r < 340; r += r < 100 ? 5 : 3) radii.push(r);
  radii.push(340);
  const hA = [loopNoise(11, 9), loopNoise(12, 23), loopNoise(13, 61)];
  const crown = [loopNoise(14, 170), loopNoise(15, 410)];
  const hB = [loopNoise(21, 6), loopNoise(22, 17), loopNoise(23, 47)];
  const rA = loopNoise(31, 7);

  const pos = new Float32Array(A * radii.length * 3);
  let k = 0;
  for (let a = 0; a < A; a++) {
    const th = (a / A) * Math.PI * 2;
    const ridgeA = 125 + 30 * rA(th);
    const hillH = 5 + 16 * (0.6 * hA[0](th) + 0.3 * hA[1](th) + 0.1 * hA[2](th)) + 3.5 * (0.7 * crown[0](th) + 0.3 * crown[1](th));
    const mtnH = 25 + 70 * Math.pow(0.6 * hB[0](th) + 0.3 * hB[1](th) + 0.1 * hB[2](th), 1.6);
    for (const r of radii) {
      const x = Math.sin(th) * r, z = -Math.cos(th) * r;
      const hill = hillH * ss(Math.max(90, ridgeA - 55), ridgeA, r) * (1 - 0.45 * ss(ridgeA, ridgeA + 60, r));
      const mtn = mtnH * ss(205, 285, r) * (1 - 0.2 * ss(285, 340, r));
      const skirt = -0.15 * (1 - ss(88, 100, r)); // just under the terrain square (corners reach ~85 m)
      pos[k++] = x; pos[k++] = height(x, z) + skirt + Math.max(hill, mtn); pos[k++] = z;
    }
  }
  const R = radii.length, idx: number[] = [];
  for (let a = 0; a < A; a++) {
    const a1 = (a + 1) % A;
    for (let j = 0; j < R - 1; j++) {
      const i00 = a * R + j, i01 = a * R + j + 1, i10 = a1 * R + j, i11 = a1 * R + j + 1;
      idx.push(i00, i10, i01, i01, i10, i11); // CCW seen from above
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, m);
  mesh.name = 'horizon';
  return mesh;
}

function horizonMaterial() {
  const p: N = positionWorld.xz;
  const r = p.length();
  const n: N = mx_fractal_noise_float(vec3(p.mul(0.02), 1.7), 3, 2, 0.5, 1);
  let c: N = mix(G.meadow.mul(0.85), G.hill, smoothstep(90, 125, r));
  c = mix(c, G.mountain, smoothstep(200, 255, r));
  c = c.mul(n.mul(G.variation).mul(0.25).add(1));
  const m = animeMaterial({ roughness: 1, metalness: 0 });
  m.colorNode = vec4(c, 1);
  return m;
}

export async function build(ctx: Ctx): Promise<Part> {
  const [meadow, dirt, path] = await Promise.all(['leafy_grass', 'forest_ground_04', 'grass_path_2'].map((n) => loadSet(ctx, n)));
  ctx.scene.add(terrain(groundMaterial({ meadow, dirt, path })), horizon(horizonMaterial()));

  const f = ctx.gui.addFolder('Ground');
  f.addColor(colorProxy(G.meadow), 'hex').name('meadow tint');
  f.addColor(colorProxy(G.meadow2), 'hex').name('meadow sunny patches');
  f.addColor(colorProxy(G.dirt), 'hex').name('dirt tint');
  f.addColor(colorProxy(G.path), 'hex').name('path tint');
  f.add(G.pathStrength, 'value', 0, 1, 0.01).name('path strength');
  f.add(G.pathWidth, 'value', 0.1, 2, 0.01).name('path width (m)');
  f.add(G.dirtRadius, 'value', 0, 14, 0.1).name('canopy dirt radius');
  f.add(G.texScale, 'value', 0.5, 12, 0.1).name('texture scale (m/tile)');
  f.add(G.detail, 'value', 0, 1.5, 0.01).name('texture detail');
  f.add(G.variation, 'value', 0, 2, 0.01).name('colour variation');
  f.add(G.normal, 'value', 0, 1.5, 0.01).name('normal strength');
  f.addColor(colorProxy(G.hill), 'hex').name('horizon hills');
  f.addColor(colorProxy(G.mountain), 'hex').name('horizon mountains');
  return { name: 'ground' };
}
