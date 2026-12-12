import * as THREE from 'three/webgpu';
import type GUI from 'three/addons/libs/lil-gui.module.min.js';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Ctx } from '../core/types';
import type { createPipeline } from '../post/pipeline';
import { KNIGHT, TREE, height } from '../core/layout';

export type PostParams = ReturnType<typeof createPipeline>['params'];
export interface PlayState { t: number; playing: boolean; freeCam: boolean; speed: number }

type V3 = [number, number, number];
/** one camera key; `cut` starts a new shot (no interpolation across it) */
interface Key { t: number; pos: V3; target: V3; fov: number; focus: number; cut: boolean }

const gy = (x: number, z: number) => height(x, z);
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const key = (t: number, pos: V3, target: V3, fov: number, cut = false, focus = dist(pos, target)): Key => ({ t, pos, target, fov, focus, cut });

function defaultKeys(): Key[] {
  const kx = KNIGHT.x, kz = KNIGHT.z, g = gy(kx, kz);
  // knight faces +Z rotated by rotY; head sits a little back (reclined) and above the chest
  const fx = Math.sin(KNIGHT.rotY), fz = Math.cos(KNIGHT.rotY);
  const chest: V3 = [kx, g + 0.9, kz];
  const head: V3 = [kx - 0.15 * fx, g + 1.4, kz - 0.15 * fz];
  // camera for the close-up: in front of him, swung ~25 deg toward his right (-X), slightly below the helmet
  const side = (d: number, a: number, y: number): V3 => {
    const c = Math.cos(a), s = Math.sin(a);
    return [head[0] + d * (fx * c + fz * s), y, head[2] + d * (fz * c - fx * s)];
  };
  const canopy: V3 = [TREE.x - 0.8, 8.5, TREE.z - 0.4];
  return [
    // 1) wide low establishing shot from inside the meadow grass, slow push toward the tree; aim high for sky above the canopy
    key(0, [3.2, gy(3.2, 16) + 0.5, 16], [0.4, 4.2, 0], 40),
    key(5, [2.6, gy(2.6, 12.5) + 0.55, 12.5], [0.5, 4.0, 0], 38),
    // 2) medium lateral dolly across the knight in dappled shade
    key(5, [-1.2, g + 1.15, 6.2], [kx - 0.2, chest[1], kz], 30, true),
    key(10, [3.9, g + 1.05, 5.6], [kx + 0.15, chest[1], kz], 30),
    // 3) close-up on the helmet and shoulders, slow push-in
    key(10, side(2.3, -0.45, head[1] - 0.15), [head[0], head[1] - 0.12, head[2]], 24, true),
    key(14, side(1.7, -0.4, head[1] - 0.18), [head[0], head[1] - 0.08, head[2]], 22),
    // 4) low angle, tilt from the knight up into the canopy; focus racks from him to the leaves
    key(14, [kx + 1.6, g + 0.35, kz + 2.2], chest, 36, true),
    key(18, [kx + 1.4, g + 0.3, kz + 2.0], canopy, 42),
  ];
}

export function createTimeline(ctx: Ctx, controls: OrbitControls, post: PostParams) {
  const cam = ctx.camera;
  let keys = defaultKeys();
  const settings = { handheld: 0.012, ease: 0.6 };
  const sort = () => keys.sort((a, b) => a.t - b.t);

  const curve = new THREE.CatmullRomCurve3([], false, 'centripetal');
  const v = new THREE.Vector3(), tgt = new THREE.Vector3();
  /** centripetal Catmull-Rom through field `f` of keys[s..e), evaluated in segment i at local u */
  const along = (f: 'pos' | 'target', s: number, e: number, i: number, u: number, out: THREE.Vector3) => {
    curve.points = keys.slice(s, e).map((k) => new THREE.Vector3(...k[f]));
    return curve.getPoint((i - s + u) / (e - s - 1), out);
  };

  function apply(t: number) {
    if (!keys.length) return;
    let i = 0;
    while (i + 1 < keys.length && keys[i + 1].t <= t) i++;
    const a = keys[i], b = keys[i + 1];
    let fov = a.fov, focus = a.focus;
    if (!b || b.cut || t <= a.t) {
      v.set(...a.pos); tgt.set(...a.target); // hold (before the first key, at a shot's last key, or on a cut)
    } else {
      let s = i, e = i + 2;
      while (s > 0 && !keys[s].cut) s--;
      while (e < keys.length && !keys[e].cut) e++;
      const lin = Math.min(1, (t - a.t) / Math.max(1e-6, b.t - a.t));
      const u = THREE.MathUtils.lerp(lin, lin * lin * (3 - 2 * lin), settings.ease);
      along('pos', s, e, i, u, v);
      along('target', s, e, i, u, tgt);
      fov = THREE.MathUtils.lerp(a.fov, b.fov, u);
      focus = THREE.MathUtils.lerp(a.focus, b.focus, u);
    }
    // deterministic handheld: sum of incommensurate sines (metres), plus a tiny roll
    const h = settings.handheld;
    const w = (p: number) => Math.sin(t * 1.31 + p) * 0.6 + Math.sin(t * 2.87 + p * 1.7) * 0.3 + Math.sin(t * 6.93 + p * 2.3) * 0.1;
    v.x += h * w(0.4); v.y += h * w(2.1); v.z += h * 0.5 * w(4.7);
    cam.position.copy(v);
    cam.lookAt(tgt);
    cam.rotateZ(h * 0.6 * w(5.9));
    cam.fov = fov;
    cam.updateProjectionMatrix();
    post.focus.value = focus;
    controls.target.copy(tgt); // free camera resumes from the shot's framing
  }

  const duration = () => (keys.length ? keys[keys.length - 1].t : 0);

  function gui(root: GUI, state: PlayState) {
    const f = root.addFolder('Shots');
    const ui = { sel: 0, duration: '' };
    const selKey = () => keys[Math.min(ui.sel, keys.length - 1)];
    const v3 = (x: THREE.Vector3): V3 => [x.x, x.y, x.z];
    // per-key / selection controllers must not be restored by main's gui.load(): fromJSON owns the keys
    const noLoad = <C extends { load(v: unknown): C }>(c: C) => { c.load = () => c; return c; };
    const refresh = () => {
      const cur = selKey(); // keep the same key selected when sorting moves it
      sort();
      ui.sel = Math.max(0, cur ? keys.indexOf(cur) : Math.min(ui.sel, keys.length - 1));
      ui.duration = `${duration().toFixed(2)} s · ${keys.filter((k, i) => i === 0 || k.cut).length} shots`;
      for (const c of [...f.controllers]) c.destroy();
      const opts: Record<string, number> = {};
      keys.forEach((k, i) => { opts[`#${i}  ${k.t.toFixed(2)} s${k.cut ? '  CUT' : ''}`] = i; });
      noLoad(f.add(ui, 'sel', opts).name('key').onChange(refresh));
      const k = selKey();
      if (k) {
        noLoad(f.add(k, 't', 0, 120, 0.01).name('key time (s)').onChange(sort).onFinishChange(refresh));
        noLoad(f.add(k, 'cut').name('cut (starts a shot)').onChange(refresh));
        noLoad(f.add(k, 'fov', 8, 90, 0.1).name('key fov'));
        noLoad(f.add(k, 'focus', 0.2, 80, 0.01).name('key focus (m)'));
      }
      f.add(actions, 'jump').name('jump to key');
      f.add(actions, 'update').name('update selected key');
      f.add(actions, 'add').name('add key here');
      f.add(actions, 'del').name('delete selected');
      f.add(settings, 'handheld', 0, 0.08, 0.001).name('handheld (m)');
      f.add(settings, 'ease', 0, 1, 0.01).name('ease (0 linear, 1 smooth)');
      f.add(state, 'speed', 0, 4, 0.05).name('playback speed');
      noLoad(f.add(ui, 'duration').name('total duration').disable());
    };
    const actions = {
      add() {
        const k = key(state.t, v3(cam.position), v3(controls.target), cam.fov);
        keys.push(k);
        sort();
        ui.sel = keys.indexOf(k);
        refresh();
      },
      update() {
        const k = selKey();
        if (!k) return;
        k.pos = v3(cam.position);
        k.target = v3(controls.target);
        refresh();
      },
      del() {
        if (!keys.length) return;
        keys.splice(ui.sel, 1);
        refresh();
      },
      jump() {
        const k = selKey();
        if (!k) return;
        state.t = k.t;
        cam.position.set(...k.pos);
        controls.target.set(...k.target);
        cam.fov = k.fov;
        cam.updateProjectionMatrix();
        post.focus.value = k.focus;
        cam.lookAt(controls.target);
      },
    };
    rebuildGui = refresh;
    refresh();
  }
  let rebuildGui = () => {};

  const toJSON = (): unknown => ({ keys, ...settings });

  function fromJSON(d: unknown) {
    const o = (Array.isArray(d) ? { keys: d } : d ?? {}) as { keys?: unknown; handheld?: unknown; ease?: unknown };
    const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
    const vec = (x: unknown): x is V3 => Array.isArray(x) && x.length === 3 && x.every(num);
    const loaded = ((Array.isArray(o.keys) ? o.keys : []) as Partial<Key>[]).flatMap((k) =>
      k && num(k.t) && vec(k.pos) && vec(k.target)
        ? [{ t: k.t, pos: [...k.pos] as V3, target: [...k.target] as V3, fov: num(k.fov) ? k.fov : 35, focus: num(k.focus) ? k.focus : dist(k.pos, k.target), cut: !!k.cut }]
        : []);
    if (loaded.length) keys = loaded; // ponytail: an empty/stale preset (e.g. the old stub's []) keeps the current keys
    if (num(o.handheld)) settings.handheld = o.handheld;
    if (num(o.ease)) settings.ease = o.ease;
    sort();
    rebuildGui();
  }

  return { duration, apply, gui, toJSON, fromJSON };
}
