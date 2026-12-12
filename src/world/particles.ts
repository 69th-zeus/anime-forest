import * as THREE from 'three/webgpu';
import {
  uniform, color, float, vec2, vec3, vec4, sin, cos, mix, max, min, step, smoothstep, uv, mrt, varying, rotate, faceDirection,
  positionGeometry, instancedBufferAttribute, cameraViewMatrix, cameraWorldMatrix, cameraPosition, cameraProjectionMatrix, PI, TWO_PI,
} from 'three/tsl';
import { uTime } from '../core/clock';
import { TREE, KNIGHT, height, heightNode, rng } from '../core/layout';
import { L, colorProxy } from '../look/light';
import { animeMaterial, gobo } from '../look/anime-material';
import { windDir } from '../look/wind';
import type { Ctx, Part, N } from '../core/types';

/**
 * Life in the air: butterflies, glowing dust motes, falling leaves. Everything is instanced (Mesh.count) and moved in the
 * vertex stage as a pure function of uTime; per-instance data is baked once with the seeded rng. The mesh transform is
 * identity, so positionNode returns world space directly.
 */
const MAX = { butterflies: 30, motes: 4000, leaves: 80 };

const P = {
  butterflies: 22,
  bSpeed: uniform(1),
  flapHz: uniform(4.5),
  bSize: uniform(0.11), // wingspan, m
  yellow: uniform(color(0xffd84a)),
  white: uniform(color(0xf7f4ea)),
  motes: 3000,
  moteBright: uniform(3),
  moteSize: uniform(0.02), // quad width, m (the glowing core is ~1/3 of it)
  moteMinPx: uniform(2.5), // never smaller than this many 720p pixels; energy is conserved when clamped
  moteShaft: uniform(3), // >0: motes in the canopy shade fade out, only the ones in the sun shafts glow
  moteDrift: uniform(0.35),
  moteColor: uniform(color(0xfff1c4)),
  leaves: 60,
  leafFall: uniform(1),
  leafSize: uniform(0.11), // length, m
  shadows: true,
};

const sq = (x: N): N => x.mul(x);
const wrapAngle = (a: N): N => a.add(PI).div(TWO_PI).fract().mul(TWO_PI).sub(PI);
const attr4 = (data: number[]): N => instancedBufferAttribute(new THREE.InstancedBufferAttribute(new Float32Array(data), 4));
/** fraction of the way through a per-instance loop: fract((t + offset) / period) * period */
const loop = (t: N, offset: N, period: N): N => t.add(offset).div(period).fract().mul(period);
const toView = (n: N): N => cameraViewMatrix.mul(vec4(n, 0)).xyz;

function crowd(geo: THREE.BufferGeometry, mat: THREE.Material, count: number) {
  const m = new THREE.Mesh(geo, mat);
  m.count = count;
  m.frustumCulled = false; // positions only exist in the vertex shader
  return m;
}

// ---------------------------------------------------------------- butterflies

/**
 * two unit wing quads hinged on the body axis. x: -1..1 across, z: -1 (tail) .. 1 (head); uv = (x, z).
 * Each wing has its own hinge vertices (x = +-1e-3) so sign(x) never hits 0, and both are wound CCW seen from +Y so the
 * front face matches the +U normal built in the vertex stage (faceDirection relies on it).
 */
function wingGeometry() {
  const g = new THREE.BufferGeometry();
  const pos: number[] = [], uvs: number[] = [], nrm: number[] = [], idx: number[] = [];
  for (const [x0, x1] of [[-1, -1e-3], [1e-3, 1]]) {
    const k = pos.length / 3;
    for (const x of [x0, x1]) for (const z of [-1, 1]) { pos.push(x, 0, z); uvs.push(x, z); nrm.push(0, 1, 0); }
    idx.push(k, k + 3, k + 2, k, k + 1, k + 3);
  }
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

function butterflies() {
  const r = rng(7101);
  const A: number[] = [], B: number[] = [];
  for (let i = 0; i < MAX.butterflies; i++) {
    let x: number, z: number, h: number, rad: number;
    if (i < 3) {
      // a few hang around the resting knight (in front of him, toward the camera)
      // (kept above his outstretched legs and out of his body: anchor >= 0.8 m out, orbit <= ~0.6 m, >= ~0.4 m up)
      const a = KNIGHT.rotY + (r() - 0.5) * 1.6, d = 0.8 + r() * 0.7;
      x = KNIGHT.x + Math.sin(a) * d; z = KNIGHT.z + Math.cos(a) * d; h = 0.85 + r() * 0.45; rad = 0.25 + r() * 0.3;
    } else {
      // the sunny meadow in front of the tree (+Z), out past the canopy
      const a = (r() - 0.5) * 2.6, d = 5 + r() * 11;
      x = TREE.x + Math.sin(a) * d; z = TREE.z + Math.cos(a) * d; h = 0.4 + r() * 1.3; rad = 0.8 + r() * 1.4;
    }
    A.push(x, z, h, rad);
    B.push(r(), 0.75 + r() * 0.5, i >= 3 && r() < 0.25 ? 1 : 0, r()); // phase, tempo, white?, glide phase
  }
  const a = attr4(A), b = attr4(B);

  // smooth looping path: sums of sines around the anchor, 0.3..~2.2 m above the ground
  const path = (t: N): N => {
    const ph = b.x.mul(TWO_PI), tt = t.mul(b.y);
    const x = a.x.add(a.w.mul(sin(tt.mul(0.5).add(ph)).mul(0.65).add(sin(tt.mul(1.13).add(ph.mul(2.1))).mul(0.35))))
      .add(sin(tt.mul(3.7).add(ph.mul(3))).mul(0.06));
    const z = a.y.add(a.w.mul(cos(tt.mul(0.43).add(ph.mul(1.3))).mul(0.65).add(sin(tt.mul(0.97).add(ph.mul(0.7))).mul(0.35))))
      .add(cos(tt.mul(3.1).add(ph)).mul(0.06));
    const lift = a.z.add(sin(tt.mul(0.43).add(ph.mul(1.7))).mul(0.35)).add(sin(tt.mul(1.9).add(ph)).mul(0.12)).max(0.3);
    return vec3(x, heightNode(vec2(x, z)).add(lift), z);
  };

  // built twice (position, normal varying) so no node is shared across sub-builds
  const pose = () => {
    const t = uTime.mul(P.bSpeed);
    const c = path(t);
    const d = path(t.add(0.1)).sub(path(t.sub(0.1)));
    const F = vec3(d.x, d.y.mul(0.5), d.z.add(1e-4)).normalize(); // body faces the direction of travel
    const X = vec3(0, 1, 0).cross(F).normalize();
    const U = F.cross(X);
    const glide = smoothstep(0.55, 0.85, sin(uTime.mul(0.29).mul(b.y).add(b.w.mul(TWO_PI))));
    const phase = uTime.mul(P.flapHz).mul(b.y.mul(0.3).add(0.85)).mul(TWO_PI).add(b.x.mul(TWO_PI));
    const ang = mix(sin(phase).add(0.25), sin(phase).mul(0.06).add(0.3), glide); // wing elevation, rad
    const g = positionGeometry, span = P.bSize.mul(0.5);
    const bob = cos(phase).mul(span).mul(0.25).mul(glide.oneMinus());
    const p = c.add(X.mul(g.x.mul(cos(ang)).mul(span)))
      .add(U.mul(g.x.abs().mul(sin(ang)).mul(span).add(bob)))
      .add(F.mul(g.z.mul(span).mul(0.85)));
    const n = X.mul(g.x.sign().negate().mul(sin(ang))).add(U.mul(cos(ang)));
    return { p, n };
  };

  const m = animeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 }, {
    translucency: 0.8, translucencyColor: 0xfff3a0, bloom: 0.5, ink: false, rim: 0.8,
  });
  m.positionNode = pose().p;
  m.normalNode = (varying(toView(pose().n)) as N).normalize().mul(faceDirection);
  // procedural wing: rounded forewing + smaller hindwing, dark body, darker forewing tips
  const q = uv(), s = q.x.abs(), v = q.y;
  const fore = sq(s.sub(0.5).div(0.52)).add(sq(v.sub(0.28).sub(s.mul(0.25)).div(0.62)));
  const hind = sq(s.sub(0.38).div(0.4)).add(sq(v.add(0.42).div(0.5)));
  const body = step(s, 0.07).mul(step(v.abs(), 0.75));
  const alpha = max(step(min(fore, hind), 1), body);
  const base: N = mix(P.yellow, P.white, b.z);
  const tip = mix(base.mul(vec3(1, 0.55, 0.25)), vec3(0.1, 0.1, 0.12), b.z);
  const margin = smoothstep(0.7, 0.95, fore).mul(step(fore, 1)).mul(smoothstep(0.55, 0.8, s));
  const col = mix(mix(base, tip, margin.mul(0.7)), vec3(0.2, 0.15, 0.09), body);
  m.colorNode = vec4(col, alpha);
  return crowd(wingGeometry(), m, P.butterflies);
}

// ---------------------------------------------------------------- dust motes / pollen

function motes() {
  const r = rng(4242);
  const A: number[] = [], B: number[] = [];
  for (let i = 0; i < MAX.motes; i++) {
    let x: number, z: number, h: number;
    if (r() < 0.55) {
      // under and around the canopy, where the sun shafts are
      const a = r() * Math.PI * 2, d = 9 * Math.sqrt(r());
      x = TREE.x + Math.cos(a) * d; z = TREE.z + Math.sin(a) * d; h = 0.2 + 6.5 * Math.pow(r(), 1.3);
    } else {
      // over the meadow toward the camera
      x = -8 + r() * 20; z = 3 + r() * 17; h = 0.15 + 2.8 * Math.pow(r(), 1.5);
    }
    A.push(x, height(x, z) + h, z, r());
    B.push(r(), 0.6 + r() * 0.8, 0.6 + r() * 0.8, 0.5 + r() * 0.7); // phase, drift tempo, size, brightness
  }
  const a = attr4(A), b = attr4(B);

  // drift downwind through a 5 m wrap window, fading in/out at its ends, plus a slow wander and bob.
  // built per use (position / varying) so no node is shared across sub-builds
  const D = 5;
  const ph = b.x.mul(TWO_PI), t = uTime;
  const drift = (): N => loop(uTime.mul(P.moteDrift).mul(L.wind.mul(0.6).add(0.4)).mul(b.y), a.w.mul(D), float(D)).div(D);
  const centre = (): N => {
    const dw = windDir(), along = drift().sub(0.5).mul(D);
    return vec3(
      a.x.add(dw.x.mul(along)).add(sin(t.mul(0.31).add(ph)).mul(0.25)),
      a.y.add(sin(t.mul(0.47).add(ph.mul(1.3))).mul(0.15)).add(along.mul(0.04)),
      a.z.add(dw.y.mul(along)).add(cos(t.mul(0.27).add(ph.mul(0.7))).mul(0.25)),
    );
  };
  // camera-facing quad; clamp to a minimum on-screen size (in 720p pixels, so 4K matches the preview) and conserve energy
  const s0 = P.moteSize.mul(b.z);
  const sizeOf = (c: N): N => max(s0, P.moteMinPx.mul(c.sub(cameraPosition).length()).mul(2).div((cameraProjectionMatrix as N)[1].y.mul(720)));
  const g = positionGeometry;
  const right = (cameraWorldMatrix as N)[0].xyz, up = (cameraWorldMatrix as N)[1].xyz;
  const pc = centre();
  const position = pc.add(right.mul(g.x).add(up.mul(g.y)).mul(sizeOf(pc)));

  const vc = centre();
  const shaft = gobo(vc).max(1e-3).pow(P.moteShaft); // max: pow(0, 0) is undefined in WGSL // the gobo is constant along the sun ray: same shafts as the dapples
  const twinkle = sin(t.mul(2.1).mul(b.y).add(ph.mul(3))).mul(0.25).add(0.75);
  const near = smoothstep(0.6, 2, vc.sub(cameraPosition).length()); // no screen-filling blobs right at the lens
  const vis = varying(sin(drift().mul(PI)).mul(shaft).mul(near).mul(sq(s0.div(sizeOf(vc)))).mul(twinkle).mul(b.w));

  const m = new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, forceSinglePass: true, fog: false,
  });
  m.positionNode = position;
  const rr = uv().sub(0.5).length().mul(2);
  const alpha: N = rr.oneMinus().clamp(0, 1).pow(2.5).mul(vis);
  m.colorNode = vec4((P.moteColor as N).mul(P.moteBright), alpha);
  // additive (SrcAlpha, One) also applies to the MRT targets: mask += (a, 0, a) = bloom + bypass paint;
  // normal += 0 so the surface behind keeps its normal (the default packed normal would be added on top of it)
  m.mrtNode = mrt({ mask: vec4(1, 0, 1, alpha), normal: vec4(0, 0, 0, 0) });
  return crowd(new THREE.PlaneGeometry(1, 1), m, P.motes);
}

// ---------------------------------------------------------------- falling leaves

function leaves() {
  const r = rng(9090);
  const pal = [0x8cc63f, 0xb5d94a, 0x6fae3a, 0xa4c639, 0xe2cf3a, 0xf0b43a].map((h) => new THREE.Color(h));
  const A: number[] = [], B: number[] = [], C: number[] = [], S: number[] = [];
  const wd = (L.windDir.value as THREE.Vector2).clone().normalize();
  for (let i = 0; i < MAX.leaves; i++) {
    // reject spawns on the upwind side whose downwind path would cross the trunk (uses the build-time wind direction)
    let x: number, z: number;
    do {
      const a = r() * Math.PI * 2, d = 1.5 + 4.5 * Math.sqrt(r());
      x = TREE.x + Math.cos(a) * d; z = TREE.z + Math.sin(a) * d;
    } while ((x - TREE.x) * wd.x + (z - TREE.z) * wd.y < 0 && Math.abs((x - TREE.x) * wd.y - (z - TREE.z) * wd.x) < TREE.trunkRadius + 0.5);
    const h0 = 6 + r() * 5 - height(x, z); // above the ground
    const landT = h0 / (0.55 + r() * 0.35);
    const period = landT + 3 + r() * 5; // lies on the ground for a few seconds, then respawns
    A.push(x, h0, z, 1.6 + r() * 1.4); // spawn, height, swing rate
    B.push(landT, period, r() * period, r());
    const k = pal[Math.floor(Math.pow(r(), 1.4) * pal.length)];
    C.push(k.r, k.g, k.b, 0.7 + r() * 0.6);
    const tumble = r() < 0.6;
    S.push((r() - 0.5) * (tumble ? 8 : 1), (r() - 0.5) * 3, (r() - 0.5) * (tumble ? 6 : 1), r() * Math.PI * 2);
  }
  const a = attr4(A), b = attr4(B), cc = attr4(C), sp = attr4(S);

  const pose = () => {
    const tau = loop(uTime.mul(P.leafFall), b.z, b.y);
    const tc = tau.min(b.x); // frozen once landed
    const dw = windDir();
    const swing = sin(tc.mul(a.w).add(b.w.mul(TWO_PI)));
    const xz = vec2(a.x, a.z).add(dw.mul(tc.mul(L.wind.mul(0.45).add(0.25)))).add(vec2(dw.y.negate(), dw.x).mul(swing.mul(0.5)));
    // height above ground falls linearly to 0 at landT, with a small pendulum lift at the ends of each swing
    const settle = smoothstep(b.x.sub(1.5), b.x, tc).oneMinus();
    const hAbove = a.y.mul(tc.div(b.x).oneMinus()).sub(cos(tc.mul(a.w).mul(2)).mul(0.12).mul(settle)).max(0);
    const y = heightNode(xz).add(hAbove).add(0.012);
    const air = vec3(wrapAngle(cos(tc.mul(a.w)).mul(0.7).add(sp.x.mul(tc))), wrapAngle(sp.w.add(sp.y.mul(tc))), wrapAngle(sp.z.mul(tc)));
    const e = mix(air, vec3(0, air.y, 0), smoothstep(b.x.sub(0.35), b.x, tau)); // lies flat on landing
    const scale = smoothstep(0, 0.6, tau).mul(smoothstep(b.y.sub(0.8), b.y, tau).oneMinus()).mul(P.leafSize).mul(cc.w);
    return { p: vec3(xz.x, y, xz.y).add(rotate(positionGeometry.mul(scale), e)), n: rotate(vec3(0, 1, 0), e) };
  };

  const m = animeMaterial({ side: THREE.DoubleSide, alphaTest: 0.5 }, {
    translucency: 0.7, translucencyColor: 0xd8ff7a, ink: false,
  });
  m.positionNode = pose().p;
  m.normalNode = (varying(toView(pose().n)) as N).normalize().mul(faceDirection);
  // procedural leaf: pointed blade from a short stem, darker midrib, two-tone halves
  const q = uv(), x = q.x.sub(0.5).mul(2), vv = q.y.sub(0.08).div(0.92);
  const w = sin(vv.clamp(0, 1).mul(PI)).max(1e-4).pow(0.75).mul(vv.mul(0.3).oneMinus());
  const alpha = max(step(x.abs(), w).mul(step(0, vv)), step(x.abs(), 0.05).mul(step(q.y, 0.08)));
  const col = cc.xyz.mul(mix(float(0.88), float(1.05), step(0, x))).mul(mix(float(1), float(0.7), step(x.abs(), 0.04)));
  m.colorNode = vec4(col, alpha);
  // leaf lies in XZ (normal +Y), 0.55 wide x 1 long; uv.y runs stem -> tip
  return crowd(new THREE.PlaneGeometry(0.55, 1).rotateX(-Math.PI / 2), m, P.leaves);
}

// ---------------------------------------------------------------- build

export async function build(ctx: Ctx): Promise<Part> {
  const bf = butterflies(), dust = motes(), lv = leaves();
  bf.name = 'butterflies'; dust.name = 'motes'; lv.name = 'falling leaves';
  const setShadows = () => { bf.castShadow = lv.castShadow = P.shadows; };
  setShadows();
  ctx.scene.add(bf, dust, lv);

  const f = ctx.gui.addFolder('Particles');
  const b = f.addFolder('Butterflies');
  b.add(P, 'butterflies', 0, MAX.butterflies, 1).name('count').onChange((n: number) => { bf.count = n; });
  b.add(P.bSpeed, 'value', 0, 3, 0.01).name('flight speed');
  b.add(P.flapHz, 'value', 0, 12, 0.1).name('flap speed (Hz)');
  b.add(P.bSize, 'value', 0.02, 0.4, 0.005).name('wingspan (m)');
  b.addColor(colorProxy(P.yellow), 'hex').name('yellow');
  b.addColor(colorProxy(P.white), 'hex').name('white');
  const d = f.addFolder('Dust motes');
  d.add(P, 'motes', 0, MAX.motes, 1).name('count').onChange((n: number) => { dust.count = n; });
  d.add(P.moteBright, 'value', 0, 20, 0.05).name('brightness');
  d.add(P.moteSize, 'value', 0.002, 0.1, 0.001).name('size (m)');
  d.add(P.moteMinPx, 'value', 0, 8, 0.1).name('min size (px)');
  d.add(P.moteShaft, 'value', 0, 10, 0.1).name('sun-shaft only');
  d.add(P.moteDrift, 'value', 0, 2, 0.01).name('drift speed');
  d.addColor(colorProxy(P.moteColor), 'hex').name('colour');
  const l = f.addFolder('Falling leaves');
  l.add(P, 'leaves', 0, MAX.leaves, 1).name('count').onChange((n: number) => { lv.count = n; });
  l.add(P.leafFall, 'value', 0, 3, 0.01).name('fall speed');
  l.add(P.leafSize, 'value', 0.02, 0.4, 0.005).name('size (m)');
  f.add(P, 'shadows').name('cast shadows').onChange(setShadows);
  for (const x of [b, d, l]) x.close();

  return { name: 'particles' };
}
