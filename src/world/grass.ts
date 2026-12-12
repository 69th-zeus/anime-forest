import * as THREE from 'three/webgpu';
import {
  attribute, positionGeometry, cameraPosition, cameraViewMatrix, uniform, color, mix, smoothstep, hue,
  vec2, vec3, vec4, step, vertexStage,
} from 'three/tsl';
import type { Ctx, Part, N } from '../core/types';
import { TREE, KNIGHT, CLEARING, height, rng } from '../core/layout';
import { animeMaterial } from '../look/anime-material';
import { colorProxy } from '../look/light';
import { windSway, gust, windDir } from '../look/wind';

/** Look knobs (live). Colours are linear, edited through colorProxy. */
export const G = {
  root: uniform(color(0x1f5c2c)),
  mid: uniform(color(0x468f38)),
  tip: uniform(color(0x76ad40)),
  hueJitter: uniform(0.08),
  valueJitter: uniform(0.07),
  /** how much a passing gust band brightens the blades (toward the tip colour) */
  gustBright: uniform(0.3),
  /** extra downwind lean inside gust bands, in blade heights */
  lean: uniform(0.25),
  /** multiplier on look/wind windSway */
  sway: uniform(0.35),
  heightScale: uniform(1),
  /** 0 = shade as flat ground (coherent field), 1 = shade by the blade's own facing */
  normalBlend: uniform(0.3),
  translucency: uniform(0.6),
  rim: uniform(0.25),
};

const SEG = 5; // blade segments; the last one is a single-vertex tip
const MAX = 800_000;
const params = { count: 450_000 };

/** One blade, height 1 and root width 1 (scaled per instance). position = (across, t, 0), t = height fraction. */
function bladeGeometry() {
  const pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < SEG; i++) {
    const t = i / SEG;
    const w = 0.5 * Math.pow(1 - t, 0.7); // chunky taper
    pos.push(-w, t, 0, w, t, 0);
  }
  pos.push(0, 1, 0);
  for (let i = 0; i < SEG - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const a = (SEG - 1) * 2;
  idx.push(a, a + 1, a + 2);
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 2 ? 1 : 0)), 3));
  g.setIndex(idx);
  return g;
}

const sstep = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** smooth 0..1 meadow patches (cheap sin noise, build time only) */
const patch = (x: number, z: number) =>
  0.5 + 0.25 * Math.sin(x * 0.41 + 1.7 * Math.sin(z * 0.23)) + 0.25 * Math.sin(z * 0.37 - 1.3 * Math.cos(x * 0.19 + 0.6));

/**
 * Deterministic scatter into aRoot (x, y, z, height m) and aBlade (yaw, root width m, tip curve, rnd).
 * Densest in the sunny meadow toward +Z, thinner and shorter under the canopy, none at the trunk, thick around the knight.
 */
function scatter(n: number, root: Float32Array, blade: Float32Array) {
  const r = rng(0x9a55);
  const R = CLEARING + 6;
  let i = 0;
  for (let tries = 0; i < n && tries < n * 30; tries++) {
    const x = TREE.x + (r() * 2 - 1) * R, z = TREE.z + (r() * 2 - 1) * R;
    const d = Math.hypot(x - TREE.x, z - TREE.z);
    const open = sstep(4, 9, d); // 0 under the canopy, 1 in the open
    const dk = Math.hypot(x - KNIGHT.x, z - KNIGHT.z);
    const nearK = 1 - sstep(1.6, 3, dk); // 1 around the knight: a full bed of grass he sits in, not dirt tufts
    const p = patch(x, z);
    const dens = (1 - sstep(CLEARING, R, d))
      // bare ring round the trunk, except where the knight sits against it (he sits inside the ring)
      * Math.max(sstep(TREE.trunkRadius + 0.5, TREE.trunkRadius + 1.5, d), nearK * sstep(TREE.trunkRadius + 0.05, TREE.trunkRadius + 0.4, d))
      * lerp(0.35, 1, Math.max(open, nearK))
      * lerp(0.55, 1, sstep(-6, 8, z - TREE.z))
      * sstep(0.4, 0.65, dk)
      // under the canopy: ~0.5 m tufts with flat dirt between (painted backgrounds group grass, they don't sprinkle it)
      * lerp(Math.min(1, 3 * sstep(0.62, 0.72, patch(x * 4.3 + 5, z * 4.3 - 2))), 1, Math.max(open, nearK))
      * lerp(0.6, 1, p);
    const u = r(); // always drawn so the stream stays aligned whatever the density
    if (u >= dens) continue;
    const tall = Math.min(1, Math.max(0, 0.75 * patch(x * 1.3 + 11, z * 1.3 - 7) + 0.35 * (r() - 0.3)));
    const h = lerp(0.25, 0.7, tall) * lerp(0.6, 1, open) * lerp(0.55, 1, sstep(0.5, 1.4, dk));
    root.set([x, height(x, z) - 0.03, z, h], i * 4);
    // 4th = colour seed: mostly metre-scale patches (painted colour masses), a little per blade; still one r() draw
    blade.set([r() * Math.PI * 2, lerp(0.03, 0.06, r()), lerp(0.08, 0.3, r()), Math.min(1, Math.max(0, 0.7 * patch(x * 0.35 + 3, z * 0.35 - 5) + 0.3 * r()))], i * 4);
    i++;
  }
  return i;
}

export async function build(ctx: Ctx): Promise<Part> {
  const geo = bladeGeometry();
  const aRootBuf = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  const aBladeBuf = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  geo.setAttribute('aRoot', aRootBuf);
  geo.setAttribute('aBlade', aBladeBuf);
  const rebuild = () => {
    geo.instanceCount = scatter(Math.min(MAX, params.count), aRootBuf.array as Float32Array, aBladeBuf.array as Float32Array);
    aRootBuf.needsUpdate = aBladeBuf.needsUpdate = true;
  };
  rebuild();

  const aRoot: N = attribute('aRoot', 'vec4');
  const aBlade: N = attribute('aBlade', 'vec4');
  const root: N = aRoot.xyz;
  const h: N = aRoot.w.mul(G.heightScale);
  const t: N = positionGeometry.y;
  const yaw: N = aBlade.x;
  const face: N = vec3(yaw.sin(), 0, yaw.cos()); // the blade curves toward this
  const side: N = vec3(yaw.cos(), 0, yaw.sin().negate());

  // ---- vertex: blade shape, then wind bending from the root (tip moves most, length roughly preserved)
  const shape: N = side.mul(positionGeometry.x.mul(aBlade.y))
    .add(face.mul(aBlade.z.mul(t).mul(t).mul(h)));
  const g: N = gust(root.xz);
  const sway: N = windSway(root, t).mul(h).mul(G.sway);
  const wd: N = windDir();
  const push: N = vec2(sway.x, sway.z).add(wd.mul(g.mul(G.lean).mul(t).mul(t).mul(h)));
  const ty: N = t.mul(h);
  const drop: N = push.dot(push).div(ty.mul(2).add(1e-3)).min(ty.mul(0.85)); // arc: tip sinks as it bends
  // shade as a coherent field: mostly ground-up, a little of the blade facing (flipped toward the camera; step, not sign,
  // so a camera exactly in the blade plane can't zero the vector). Per vertex, then to view space.
  const toCam: N = step(0, cameraPosition.sub(root).dot(face)).mul(2).sub(1);
  const nWorld: N = vertexStage(mix(vec3(0, 1, 0), face.mul(toCam), G.normalBlend).normalize());
  const nView: N = cameraViewMatrix.mul(vec4(nWorld, 0)).xyz.normalize();
  const mat = animeMaterial(
    { side: THREE.DoubleSide, roughness: 1, metalness: 0 },
    {
      shadingNormal: nView,
      // ponytail: AnimeOptions types these as numbers; anime-material only feeds them through float()/mul(), so uniforms keep them live
      translucency: G.translucency as N,
      translucencyColor: 0xe6ff7a,
      rim: G.rim as N,
      ink: false,
    },
  );
  // the geometry normal is the flat card's (0,0,1): without this the ambient (normalWorld.y) and the shadow normal bias
  // would see a sideways normal and the grass wouldn't match the ground in shade
  mat.normalNode = nView;
  mat.positionNode = root.add(shape).add(vec3(push.x, ty.sub(drop), push.y));

  // ---- colour: dark root -> fresh mid -> yellow-green tip, per-blade hue/value jitter, gust bands brighten
  const rnd: N = aBlade.w;
  let c: N = mix(G.root, G.mid, smoothstep(0, 0.55, t));
  c = mix(c, G.tip, smoothstep(0.45, 1, t));
  c = hue(c, rnd.sub(0.5).mul(G.hueJitter)).mul(rnd.mul(7.31).fract().sub(0.5).mul(G.valueJitter).add(1));
  c = c.add((G.tip as N).mul((vertexStage(g) as N).mul(G.gustBright).mul(t))); // per-blade gust, evaluated once per vertex
  mat.colorNode = vec4(c, 1);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'grass';
  mesh.frustumCulled = false; // positions come from the instance attributes
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  ctx.scene.add(mesh);

  const f = ctx.gui.addFolder('Grass');
  f.addColor(colorProxy(G.root), 'hex').name('root');
  f.addColor(colorProxy(G.mid), 'hex').name('mid');
  f.addColor(colorProxy(G.tip), 'hex').name('tip');
  f.add(G.hueJitter, 'value', 0, 1, 0.01).name('hue jitter');
  f.add(G.valueJitter, 'value', 0, 1, 0.01).name('value jitter');
  f.add(G.gustBright, 'value', 0, 2, 0.01).name('gust brightness');
  f.add(G.lean, 'value', 0, 1.5, 0.01).name('gust lean');
  f.add(G.sway, 'value', 0, 1.5, 0.01).name('sway');
  f.add(G.heightScale, 'value', 0.2, 3, 0.01).name('height scale');
  f.add(G.normalBlend, 'value', 0, 1, 0.01).name('blade normal');
  f.add(G.translucency, 'value', 0, 2, 0.01).name('translucency');
  f.add(G.rim, 'value', 0, 2, 0.01).name('rim');
  f.add(params, 'count', 50_000, MAX, 10_000).name('blades (rebuilds)').onFinishChange(rebuild);
  f.close();

  return { name: 'grass' };
}
