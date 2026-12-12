import * as THREE from 'three/webgpu';
import { mrt, uniform, vec4 } from 'three/tsl';
import type { Ctx, Part } from '../core/types';
import { KNIGHT, height } from '../core/layout';
import { animeify, type AnimeOptions } from '../look/anime-material';

/**
 * The Forgotten Knight, asleep against the hero tree's roots: seated, leaning back, left knee up with the left forearm
 * draped over it, right hand on the right thigh, head bowed and tilted. His own greatsword is planted beside him,
 * the shield leans on the roots to his left.
 *
 * Bone names as GLTFLoader gives them (dots stripped; the "_NN" suffix comes from the file), keyed here without the suffix:
 *   rootx_70 (hips, parent of everything) > spine_01x_57 (chest) > neckx_6 > headx_5
 *   spine_01x > shoulderl_31 > arm_stretchl_30 (+arm_twistl_7) > forearm_stretchl_29 (+forearm_twistl_8) > handl_28 > fingers
 *   rootx > thigh_stretchl_63 > leg_stretchl_61 > footl_59 > toes_01l_58 (+leg_twistl_60, thigh_twistl_62)
 *   rootx > c_tail_00x_4 > c_tail_01x_3 > c_tail_02x_2 > c_tail_03x_1 (cloak tail down the back)
 *   ...r mirrors (_56.._33, _69.._64). Unskinned: sword_82 (greatsword, grip at its origin, blade tip at -1.85 m on -Y).
 * Rest pose (node TRS) = standing 2.65 m tall, facing +Z, both hands on the sword planted in front. Left = +X.
 *
 * POSE: Euler degrees (XYZ) per bone, applied on top of the bind local quaternion as a rotation about the CHARACTER's
 * axes carried by the posed parent (x = pitch, +x tips the bone toward the face side; y = yaw about up; z = roll, +z
 * swings a downward bone toward -X / the right): local = bindLocal * Wbind^-1 * E * Wbind. So every bone has the same,
 * readable slider axes. Defaults were solved offline (CPU skinning of the GLB, aim + 2-bone IK + hinge knees):
 * seat touches the ground, no vertex below it, left wrist on the left knee, right wrist on the right thigh.
 */
const POSE: Record<string, [number, number, number]> = {
  rootx: [-17, 0, 0],
  spine_01x: [4, 0, -3],
  neckx: [26, 0, 0],
  headx: [22, -8, 14],
  shoulderl: [0, 0, 0],
  arm_stretchl: [-32, -8, -5],
  forearm_stretchl: [47, 29, 24],
  handl: [31, 20, 56],
  shoulderr: [0, 0, 0],
  arm_stretchr: [-13, 5, 13],
  forearm_stretchr: [45, -32, -28],
  handr: [-4, -25, 6],
  thigh_stretchl: [-126, 0, 8],
  leg_stretchl: [103, 0, 0],
  footl: [31, -4, -3],
  thigh_stretchr: [-75, 0, -12],
  leg_stretchr: [8, 0, 0],
  footr: [9, -16, -1],
  c_tail_01x: [35, 1, -4],
  c_tail_02x: [44, 12, -11],
};

/** knight-local metres (x = his left, z = forward) relative to the ground under KNIGHT; rotations in degrees */
const P = {
  scale: 0.72, // bind top 2.65 -> ~1.9 m standing
  hipX: 0, hipY: 0.2, hipZ: 0, // hips pivot above the ground; the seat armour then just touches it
  visor: 10, // emissiveIntensity of top_armor_mat (the file's KHR_materials_emissive_strength)
  breath: 1.2, breathRate: 1.1, headDrift: 1.5,
};
const SWORD = { visible: true, x: -0.62, y: -0.22, z: 0.25, rx: -10, ry: 30, rz: 12 }; // y = blade tip height (buried)
const SHIELD = { visible: true, x: 0.72, y: 0.44, z: -0.28, rx: -18, ry: 22, rz: 6, scale: 1 };

const D = THREE.MathUtils.DEG2RAD;
/** MRT mask.r (extra bloom) on top_armor_mat: 1 per spec; lower it if the sunlit pauldrons/helmet bloom too much */
const glowMask = uniform(1);
/** albedo luminance floor for the knight: dark navy armour paint reads as light steel, like a character sheet */
const steel = uniform(0.26);
/** armour cel highlight: brightness of the lighter grey shade, and its size (higher = smaller) */
const shine = uniform(0.9);
const shineEdge = uniform(0.5);
let headBone: THREE.Object3D | undefined, chestBone: THREE.Object3D | undefined;

/** world position of the knight's head or chest (camera targets, butterflies); falls back to an estimate before build */
export function knightAnchor(which: 'head' | 'chest', out = new THREE.Vector3()) {
  const b = which === 'head' ? headBone : chestBone;
  if (b) return b.getWorldPosition(out);
  return out.set(KNIGHT.x, height(KNIGHT.x, KNIGHT.z) + (which === 'head' ? 0.95 : 0.6), KNIGHT.z);
}

// tint 0xf6dfc4: the paint is already grey steel / white cloth / red crosses / brown leather; the warm tint cancels the blue
// shade light so the steel reads neutral grey instead of navy
const metal = (mesh: THREE.Mesh): AnimeOptions => {
  const name = (mesh.material as THREE.Material).name;
  // detail 0.85: the knight's own paint (white tabard, red crosses, mail, leather) carries the design; normal maps dropped so
  // the shading stays clean two-tone like a character sheet
  if (name === 'cloak_mat') return { crisp: 1, detail: 0.85, floor: steel }; // alpha tested: no ink
  if (name === 'eye_plug_mat') return { crisp: 1 };
  if (name === 'top_armor_mat') return { specular: 0.6, crisp: 1, bloom: 1, detail: 0.85, floor: steel, tint: 0xf6dfc4, sheen: shine, sheenEdge: shineEdge }; // carries the emissive glow
  return { specular: 0.6, crisp: 1, detail: 0.85, floor: steel, tint: 0xf6dfc4, sheen: shine, sheenEdge: shineEdge };
};

export async function build(ctx: Ctx): Promise<Part> {
  const [gltf, shieldGltf] = await Promise.all([ctx.load('/assets/knight.glb'), ctx.load('/assets/props/shield.glb')]);
  const model = gltf.scene;
  animeify(model, metal);
  model.updateMatrixWorld(true);

  const bones = new Map<string, THREE.Object3D>();
  model.traverse((o) => {
    if ((o as THREE.Bone).isBone) bones.set(o.name.replace(/_\d+$/, ''), o);
    if ((o as THREE.SkinnedMesh).isSkinnedMesh) o.frustumCulled = false; // posed far from the bind bounds
  });
  const missing = Object.keys(POSE).filter((k) => !bones.has(k));
  if (missing.length) console.warn('knight: bones not found', missing, 'have', [...bones.keys()]);
  headBone = bones.get('headx');
  chestBone = bones.get('spine_01x');

  // per posed bone: local = pre * E * post, pre = bindLocal * Wbind^-1, post = Wbind (model space, before any parenting)
  const rig = Object.keys(POSE).filter((k) => bones.has(k)).map((k) => {
    const o = bones.get(k)!;
    const w = o.getWorldQuaternion(new THREE.Quaternion());
    return { k, o, pre: o.quaternion.clone().multiply(w.clone().invert()), post: w };
  });
  const hip0 = bones.get('rootx')?.getWorldPosition(new THREE.Vector3()) ?? new THREE.Vector3(0, 1.3, 0);
  const sword = model.getObjectByName('sword_82');
  const visors = new Set<THREE.MeshStandardNodeMaterial>();
  model.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardNodeMaterial | undefined;
    if (m && m.name === 'top_armor_mat') visors.add(m);
  });
  // same mask animeify wrote for { bloom: 1, crisp: 1 }, but with a tweakable bloom amount (ink stays on: no normal override)
  for (const m of visors) m.mrtNode = mrt({ mask: vec4(glowMask, 1, 0, 1) });

  // anchor: ground under KNIGHT, facing KNIGHT.rotY; body: hips pivot (scaled model hangs off it)
  const anchor = new THREE.Group();
  anchor.name = 'knight';
  const groundY = height(KNIGHT.x, KNIGHT.z);
  anchor.position.set(KNIGHT.x, groundY, KNIGHT.z);
  anchor.rotation.y = KNIGHT.rotY;
  const body = new THREE.Group();
  model.position.copy(hip0).negate();
  body.add(model);
  anchor.add(body);

  // sword: pivot at the blade tip, so y = how deep it is planted and the rotations tilt it about the ground point
  const swordPivot = new THREE.Group();
  if (sword) {
    sword.removeFromParent();
    sword.position.set(0, 1.85, 0);
    sword.quaternion.identity();
    swordPivot.add(sword);
  }
  anchor.add(swordPivot);

  const shield = shieldGltf.scene;
  animeify(shield, () => ({ specular: 1, crisp: 1, detail: 0.85 }));
  anchor.add(shield);
  ctx.scene.add(anchor);

  // props sit on the real ground at their own xz, not on the anchor's plane
  const _v = new THREE.Vector3();
  const place = (o: THREE.Object3D, p: { visible: boolean; x: number; y: number; z: number; rx: number; ry: number; rz: number }) => {
    o.visible = p.visible;
    _v.set(p.x, 0, p.z).applyAxisAngle(THREE.Object3D.DEFAULT_UP, KNIGHT.rotY).add(anchor.position);
    o.position.set(p.x, p.y + height(_v.x, _v.z) - groundY, p.z);
    o.rotation.set(p.rx * D, p.ry * D, p.rz * D);
  };

  const pose = Object.fromEntries(Object.entries(POSE).map(([k, [x, y, z]]) => [k, { x, y, z }]));
  const e = new THREE.Euler(), q = new THREE.Quaternion();

  function apply(t: number) {
    body.position.set(P.hipX, P.hipY, P.hipZ);
    body.scale.setScalar(P.scale);
    swordPivot.scale.setScalar(P.scale);
    shield.scale.setScalar(SHIELD.scale);
    place(swordPivot, SWORD);
    place(shield, SHIELD);
    for (const m of visors) m.emissiveIntensity = P.visor;

    // sleeping life: slow breath in the chest and shoulders, a tiny head drift. Deterministic in t.
    const br = Math.sin(t * P.breathRate) * P.breath;
    const live: Record<string, [number, number, number]> = {
      spine_01x: [br, 0, 0],
      shoulderl: [0, 0, br * 0.5],
      shoulderr: [0, 0, -br * 0.5],
      headx: [Math.sin(t * 0.31 + 1.7) * P.headDrift * 0.6 - br * 0.4, Math.sin(t * 0.23) * P.headDrift, Math.sin(t * 0.17 + 0.6) * P.headDrift * 0.4],
    };
    for (const r of rig) {
      const p = pose[r.k], l = live[r.k];
      e.set((p.x + (l?.[0] ?? 0)) * D, (p.y + (l?.[1] ?? 0)) * D, (p.z + (l?.[2] ?? 0)) * D);
      r.o.quaternion.copy(r.pre).multiply(q.setFromEuler(e)).multiply(r.post);
    }
  }
  apply(0);

  // ---- GUI
  const f = ctx.gui.addFolder('Knight');
  f.add(P, 'scale', 0.4, 1.2, 0.005);
  f.add(P, 'hipX', -1.5, 1.5, 0.005).name('hips x (his left)');
  f.add(P, 'hipY', -0.3, 1, 0.005).name('hips y (above ground)');
  f.add(P, 'hipZ', -2, 1.5, 0.005).name('hips z (forward)');
  f.add(P, 'visor', 0, 20, 0.1).name('visor glow');
  f.add(glowMask, 'value', 0, 1, 0.01).name('top armour bloom mask');
  f.add(steel, 'value', 0, 0.7, 0.01).name('armour lightness');
  f.add(shine, 'value', 0, 2, 0.01).name('armour highlight');
  f.add(shineEdge, 'value', 0, 1, 0.01).name('armour highlight size');
  f.add(P, 'breath', 0, 5, 0.05).name('breath (deg)');
  f.add(P, 'breathRate', 0, 4, 0.01).name('breath rate (rad/s)');
  f.add(P, 'headDrift', 0, 6, 0.05).name('head drift (deg)');
  const copy = {
    copy: () => {
      const r = (n: number) => Math.round(n * 10) / 10;
      const json = JSON.stringify({
        P, SWORD, SHIELD,
        POSE: Object.fromEntries(Object.entries(pose).map(([k, v]) => [k, [r(v.x), r(v.y), r(v.z)]])),
      });
      console.log(json);
      navigator.clipboard?.writeText(json).catch(() => { /* no focus / insecure context: the console copy above still works */ });
    },
  };
  f.add(copy, 'copy').name('copy pose JSON');
  const pf = f.addFolder('Pose');
  for (const [k, v] of Object.entries(pose)) {
    const b = pf.addFolder(k);
    for (const a of ['x', 'y', 'z'] as const) b.add(v, a, -180, 180, 0.5);
    b.close();
  }
  const props = (name: string, p: typeof SWORD) => {
    const g = f.addFolder(name);
    g.add(p, 'visible');
    g.add(p, 'x', -3, 3, 0.005);
    g.add(p, 'y', -1, 1.5, 0.005);
    g.add(p, 'z', -3, 3, 0.005);
    g.add(p, 'rx', -180, 180, 0.5);
    g.add(p, 'ry', -180, 180, 0.5);
    g.add(p, 'rz', -180, 180, 0.5);
    return g;
  };
  props('Sword', SWORD).close();
  props('Shield', SHIELD).add(SHIELD, 'scale', 0.3, 2, 0.01);

  return { name: 'knight', update: (t) => apply(t) };
}
