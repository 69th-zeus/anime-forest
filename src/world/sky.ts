import * as THREE from 'three/webgpu';
import {
  float, vec2, vec3, vec4, mix, mrt, smoothstep, uniform, color, positionWorld, cameraPosition, asin, exp, pow,
  mx_fractal_noise_float, mx_fractal_noise_vec3, mx_worley_noise_float,
} from 'three/tsl';
import { L, colorProxy } from '../look/light';
import { uTime } from '../core/clock';
import type { Ctx, Part, N } from '../core/types';

/** Sky look knobs (the 'Sky' GUI folder). Everything else (sky gradient, sun, glow, rim colour) comes from L. */
const S = {
  coverage: uniform(0.6),
  /** >1 = bigger clouds */
  scale: uniform(1),
  /** 0 = soft fbm edges, 1 = cut-paper edges (both the silhouette and the tone steps) */
  hardness: uniform(0.8),
  drift: uniform(1),
  /** tallest cumulus tower top, degrees above the horizon */
  cumulusHeight: uniform(24),
  mid: uniform(0.6),
  cirrus: uniform(0.5),
  cloudLight: uniform(color(0xffffff)),
  cloudShadow: uniform(color(0xa4b4d8)),
  brightness: uniform(1.12),
  rim: uniform(0.8),
  haze: uniform(0.5),
  /** horizon -> zenith gradient exponent: lower = cobalt reaches further down */
  curve: uniform(0.4),
  sunSize: uniform(1.1),
  sunGlow: uniform(1),
  topBloom: uniform(0.35),
};

const DEG = Math.PI / 180;

/**
 * Puffy cloud field: domain-warped fbm for the masses + two octaves of inverted Worley for the round cauliflower puffs.
 * Roughly -0.5..1.2, mean ~0.3.
 */
function billow(p: N): N {
  const w = p.add(mx_fractal_noise_vec3(p.mul(0.35), 2, 2, 0.5, 0.6));
  const big = mx_fractal_noise_float(w.mul(0.45), 3, 2, 0.5, 1);
  const puff = float(1).sub(mx_worley_noise_float(w)).mul(0.5).add(float(1).sub(mx_worley_noise_float(w.mul(2.6))).mul(0.2));
  return big.add(puff);
}

/** d rotated toward `target` along the great circle by `eps` radians (small) */
function toward(d: N, target: N, eps: N): N {
  const t = target.sub(d.mul(d.dot(target)));
  return d.add(t.div(t.length().max(1e-4)).mul(eps)).normalize();
}

/** painted 3-tone ramp: shade > 0 lit, -coreAt..0 body, below core. w = step softness */
function paint(shade: N, w: N, lightTone: N, body: N, core: N): { col: N; lit: N } {
  const lit = smoothstep(w.negate(), w, shade);
  const deep = float(1).sub(smoothstep(w.negate(), w, shade.add(0.6)));
  return { col: mix(mix(body, core, deep), lightTone, lit), lit };
}

function skyNode() {
  const dir: N = positionWorld.sub(cameraPosition).normalize();
  const sun: N = (L.sunDir as N).normalize();
  const h: N = dir.y;
  const t: N = uTime.mul(S.drift);
  const wd: N = (L.windDir as N).normalize();
  const f: N = float(1).div(S.scale); // noise frequency
  const aw: N = mix(0.25, 0.01, S.hardness); // silhouette softness
  const tw: N = mix(0.35, 0.03, S.hardness); // tone-step softness
  const cs: N = dir.dot(sun);

  // ---- tones (lit = cloud light x sun colour, so Golden hour warms the tops)
  const lightTone: N = (S.cloudLight as N).mul(mix(vec3(1), L.sunColor, 0.5)).mul(S.brightness); // half the sun tint: noon tops stay white, golden hour still warms them
  const body: N = S.cloudShadow;
  const core: N = (S.cloudShadow as N).mul(vec3(0.68, 0.75, 0.93));
  const rimCol: N = (L.rimColor as N).mul(S.rim).mul(pow(cs.max(1e-5), 8).mul(2).add(0.6)); // silver lining strongest near the sun

  // ---- gradient sky + haze band + sun
  const up: N = h.clamp(1e-5, 1); // pow(0, x) is undefined in WGSL
  let col: N = mix(L.skyHorizon, L.skyZenith, pow(up, S.curve));
  const hazeCol: N = mix(L.skyHorizon as N, vec3(1), 0.45);
  col = mix(col, hazeCol, exp(h.abs().mul(-14)).mul(S.haze));
  col = col.add((L.sunGlow as N).mul(pow(cs.max(1e-5), 3)).mul(0.08)); // the sun-side half of the sky is a touch brighter
  const sunR: N = S.sunSize.mul(DEG);
  const disk: N = float(1).sub(smoothstep(sunR.mul(0.8), sunR, dir.sub(sun).length()));
  const glow: N = (L.sunGlow as N).mul(pow(cs.max(1e-5), 600).mul(1.5).add(pow(cs.max(1e-5), 40).mul(0.35)).add(pow(cs.max(1e-5), 4).mul(0.1))).mul(S.sunGlow);
  col = col.add(glow).add((L.sunColor as N).mul(L.sunIntensity).mul(disk).mul(6));

  // ---- (3) cirrus: high thin streaks stretched along the wind
  const uvC: N = dir.xz.div(h.max(0).add(0.25)).mul(f.mul(0.9)).sub(wd.mul(t.mul(0.03)));
  const a: N = uvC.dot(wd), b: N = uvC.dot(vec2(wd.y.negate(), wd.x));
  const curl: N = mx_fractal_noise_float(vec3(a.mul(0.5), b.mul(0.5), 1.7), 2, 2, 0.5, 1.5);
  const fc: N = mx_fractal_noise_float(vec3(a.mul(0.35), b.mul(2.2).add(curl), t.mul(0.003)), 4, 2.2, 0.55, 1);
  const patches: N = smoothstep(-0.1, 0.4, mx_fractal_noise_float(vec3(uvC.mul(0.4), 5.3), 2, 2, 0.5, 1));
  const cirA: N = smoothstep(0.05, 0.45, fc).mul(patches).mul(smoothstep(0.15, 0.45, h)).mul(S.cirrus).mul(0.75).clamp(0, 1);
  col = mix(col, mix(body, lightTone, cs.max(1e-5).mul(0.25).add(0.6)), cirA);

  // ---- (1) cumulus towers on the horizon band, in azimuth/elevation (seamless: noise on the unit circle)
  const drift3 = (s: number): N => vec3(wd.x, 0, wd.y).mul(t.mul(-s)); // sample at p - v t so features move WITH the wind (same as the uv layers)
  const R: N = f.mul(9);
  const tower = (d: N) => {
    const c = d.xz.div(d.xz.length().max(1e-4));
    const el = asin(d.y.clamp(-1, 1));
    return { c, el, n: billow(vec3(c.x, el, c.y).mul(R).add(drift3(0.02))) };
  };
  const T = tower(dir);
  // per-azimuth tower height: coverage decides how much of the horizon carries towers
  const g: N = mx_fractal_noise_float(vec3(T.c.x, 0, T.c.y).mul(f.mul(2.2)).add(drift3(0.004)).add(11.3), 2, 2, 0.5, 1).mul(0.5).add(0.5);
  const tall: N = smoothstep(float(0.85).sub(S.coverage), float(1.35).sub(S.coverage), g);
  const base: N = float(0.03).add(g.oneMinus().mul(0.03)); // nearer (taller) masses sit lower
  const top: N = mix(base, S.cumulusHeight.mul(DEG), tall);
  const rel: N = T.el.sub(base).div(top.sub(base).max(1e-3)).max(0); // clamp: below base rel would go hugely negative where towers are short and fill the band
  const bottom: N = smoothstep(base, base.add(0.012), T.el.add(T.n.sub(0.3).mul(0.01))); // flat-ish bottoms
  const dT: N = T.n.add(0.15).sub(rel).sub(bottom.oneMinus().mul(3));
  const tA: N = smoothstep(0, aw, dT);
  const sunAz: N = sun.xz.div(sun.xz.length().max(1e-4));
  const diffT: N = T.n.sub(tower(toward(dir, sun, S.scale.mul(0.015))).n);
  const shadeT: N = diffT.mul(5).add(rel.sub(0.35).mul(1.2)).add(T.c.dot(sunAz).mul(0.25)).sub(dT.mul(0.4));
  const pT = paint(shadeT, tw, lightTone, body, core);
  const rimT: N = smoothstep(0, 0.03, dT).mul(smoothstep(0.06, 0.12, dT).oneMinus()).mul(smoothstep(0, 0.05, diffT));
  let towerCol: N = pT.col.add(rimCol.mul(rimT));
  towerCol = mix(towerCol, hazeCol, smoothstep(0, 0.15, T.el).oneMinus().mul(S.haze).mul(0.6)); // distance haze at the foot
  col = mix(col, towerCol, tA);

  // ---- (2) mid puffy clouds on a plane above the camera
  const uvM: N = dir.xz.div(h.max(0).add(0.12)).mul(f.mul(1.6)).sub(wd.mul(t.mul(0.015)));
  const pM: N = vec3(uvM.x, t.mul(0.004), uvM.y);
  const nM: N = billow(pM);
  const thr: N = mix(0.95, 0.15, S.coverage).add(S.mid.oneMinus().mul(0.6));
  const dM: N = nM.sub(thr);
  const mA: N = smoothstep(0, aw, dM).mul(smoothstep(0.06, 0.3, h));
  // light from the sun's side and from the zenith side (tops of the puffs as seen from below)
  // directions from the UNdrifted plane point (uvM's origin moves with drift), toward the sun's projection on the plane and the zenith
  const uv0: N = dir.xz.div(h.max(0).add(0.12));
  const toSun: N = sun.xz.div(sun.y.max(0).add(0.12)).sub(uv0);
  const unit2 = (v: N): N => v.div(v.length().max(1e-4));
  const stepS: N = unit2(toSun).add(unit2(uv0.negate()).mul(0.8));
  const stepM: N = unit2(stepS).mul(0.15);
  const diffM: N = nM.sub(billow(pM.add(vec3(stepM.x, 0, stepM.y))));
  const pMid = paint(diffM.mul(5).add(0.15).sub(dM.mul(0.8)), tw, lightTone, body, core);
  const rimM: N = smoothstep(0, 0.03, dM).mul(smoothstep(0.06, 0.12, dM).oneMinus()).mul(smoothstep(0, 0.05, diffM));
  col = mix(col, pMid.col.add(rimCol.mul(rimM)), mA);

  // a little sun glow over everything (bloom does the rest)
  col = col.add((L.sunGlow as N).mul(pow(cs.max(1e-5), 30)).mul(0.15).mul(S.sunGlow));

  const cover: N = float(1).sub(float(1).sub(cirA).mul(tA.oneMinus()).mul(mA.oneMinus()));
  const bloom: N = disk.mul(cover.oneMinus()).add(pT.lit.mul(tA).add(pMid.lit.mul(mA)).mul(S.topBloom)).clamp(0, 1);
  return { col, bloom };
}

export async function build(ctx: Ctx): Promise<Part> {
  const { col, bloom } = skyNode();
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false });
  m.colorNode = col;
  m.mrtNode = mrt({ normal: vec4(0.5, 0.5, 1, 0), mask: vec4(bloom, 0, 0, 1) }); // normal.a = 0: never ink
  // ponytail: fixed at the origin (camera.far 900 > 700 + camera range); the shader uses the camera->fragment ray, so placement doesn't matter
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(700, 96, 48), m);
  mesh.name = 'sky';
  // drawn after every opaque: early-z then skips the (expensive) cloud shader wherever the scene already covers the sky.
  // depthWrite off + radius 700 < camera.far: it only passes where nothing nearer was drawn
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  ctx.scene.add(mesh);

  const fo = ctx.gui.addFolder('Sky');
  fo.add(S.coverage, 'value', 0, 1, 0.01).name('coverage');
  fo.add(S.scale, 'value', 0.3, 3, 0.01).name('cloud scale');
  fo.add(S.hardness, 'value', 0, 1, 0.01).name('edge hardness');
  fo.add(S.drift, 'value', 0, 10, 0.01).name('drift speed');
  fo.add(S.cumulusHeight, 'value', 4, 45, 0.1).name('cumulus height (deg)');
  fo.add(S.mid, 'value', 0, 1, 0.01).name('mid clouds');
  fo.add(S.cirrus, 'value', 0, 1, 0.01).name('cirrus amount');
  fo.addColor(colorProxy(S.cloudLight), 'hex').name('cloud light colour');
  fo.addColor(colorProxy(S.cloudShadow), 'hex').name('cloud shadow colour');
  fo.add(S.brightness, 'value', 0.5, 3, 0.01).name('cloud brightness');
  fo.add(S.rim, 'value', 0, 3, 0.01).name('rim strength');
  fo.add(S.haze, 'value', 0, 1.5, 0.01).name('haze');
  fo.add(S.curve, 'value', 0.1, 2, 0.01).name('gradient curve');
  fo.add(S.sunSize, 'value', 0.2, 5, 0.01).name('sun size (deg)');
  fo.add(S.sunGlow, 'value', 0, 4, 0.01).name('sun glow');
  fo.add(S.topBloom, 'value', 0, 1, 0.01).name('sunlit top bloom');
  return { name: 'sky' };
}
