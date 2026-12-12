import * as THREE from 'three/webgpu';
import { uniform, color } from 'three/tsl';
import type GUI from 'three/addons/libs/lil-gui.module.min.js';

/**
 * Global light / look uniforms. Every material, the sky and the post chain read these, so one slider moves the whole frame.
 * Colours are linear (color(hex) converts from sRGB).
 */
export const L = {
  /** unit vector pointing TO the sun, world space (set from azimuth/elevation by setSun) */
  sunDir: uniform(new THREE.Vector3(0, 1, 0)),
  sunColor: uniform(color(0xfff1d6)),
  sunIntensity: uniform(2.2),
  /** sky gradient (also the fog / aerial-perspective colour at the horizon) */
  skyZenith: uniform(color(0x1f63c9)),
  skyHorizon: uniform(color(0xa9d6f2)),
  /** halo around the sun in the sky and in the god rays */
  sunGlow: uniform(color(0xffe2a8)),
  /** what shadowed surfaces are lit with (multiplies albedo): saturated and cool, never grey */
  shadowColor: uniform(color(0x6f8fd8)),
  /** ground-bounce tint for downward-facing normals in shadow */
  bounceColor: uniform(color(0x7fae6a)),
  ambient: uniform(0.55),
  /** the cel terminator: where N.L crosses this the surface flips lit/shadow */
  rampEdge: uniform(0.05),
  rampSoftness: uniform(0.015),
  /** warm saturated band right at the light/shadow boundary (the red-orange edge in the refs) */
  terminatorColor: uniform(color(0xff7a3c)),
  terminator: uniform(0.35),
  /** sun-side silhouette glow */
  rimColor: uniform(color(0xffd9a0)),
  rim: uniform(0.6),
  /** albedo shaping: >1 saturates textures; detail 0 = flat average colour of the texture, 1 = full photo texture (crisp, no blur) */
  albedoSaturation: uniform(1.25),
  detail: uniform(0.3),
  /** minimum albedo luminance (linear): dark textures are lifted to it, hue kept */
  albedoFloor: uniform(0.16),
  /** 0..1: how far shaded colours swing toward the shadowColor hue (anime shadows change hue, not just value) */
  shadowHue: uniform(0.12),
  /** aerial perspective (scene.fogNode) */
  fogDensity: uniform(0.004),
  /** projected moving dapples under the hero canopy (komorebi), 0 = off */
  gobo: uniform(0), // superseded by the crown's shadow-pass light holes (tree.ts komorebi); kept as an extra knob
  goboScale: uniform(0.9),
  goboSpeed: uniform(0.35),
  /** canopy footprint the gobo lives in: xz centre (set to the tree) and radius in m */
  goboCenter: uniform(new THREE.Vector2(0, 0)),
  goboRadius: uniform(7.5),
  /** wind: direction (xz, normalised in wind.ts), strength, gust band scale and speed */
  windDir: uniform(new THREE.Vector2(1, 0.35)),
  wind: uniform(1),
  gustScale: uniform(0.045),
  gustSpeed: uniform(0.9),
  exposure: uniform(1.0),
};

export const sunAngles = { azimuth: 255, elevation: 55 };

/** azimuth: degrees, 0 = sun at -Z (behind the tree from the home camera), 90 = +X. elevation: degrees above horizon */
export function setSun(sun: THREE.DirectionalLight, azimuth = sunAngles.azimuth, elevation = sunAngles.elevation) {
  sunAngles.azimuth = azimuth;
  sunAngles.elevation = elevation;
  const a = THREE.MathUtils.degToRad(azimuth), e = THREE.MathUtils.degToRad(elevation);
  const d = new THREE.Vector3(Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e));
  L.sunDir.value.copy(d);
  sun.position.copy(sun.target.position).addScaledVector(d, 60);
  sun.color.copy(L.sunColor.value as THREE.Color);
  sun.intensity = L.sunIntensity.value as number;
}

type Hex = number;
export interface Preset {
  azimuth: number; elevation: number;
  sunColor: Hex; sunIntensity: number; skyZenith: Hex; skyHorizon: Hex; sunGlow: Hex;
  shadowColor: Hex; bounceColor: Hex; ambient: number; terminatorColor: Hex; terminator: number;
  rimColor: Hex; rim: number; fogDensity: number; exposure: number;
}

export const PRESETS: Record<string, Preset> = {
  'Summer noon': {
    azimuth: 255, elevation: 55, sunColor: 0xfff4e0, sunIntensity: 1.8, skyZenith: 0x1a5fd0, skyHorizon: 0xb6d3ef, sunGlow: 0xfff6e2,
    shadowColor: 0x8ea8f6, bounceColor: 0x8dbfa8, ambient: 0.85, terminatorColor: 0xff8a4a, terminator: 0.3,
    rimColor: 0xfff0cc, rim: 0.5, fogDensity: 0.0028, exposure: 1.05,
  },
  'Golden hour': {
    azimuth: 262, elevation: 16, sunColor: 0xffb469, sunIntensity: 2.1, skyZenith: 0x2a5bb8, skyHorizon: 0xf3c8a0, sunGlow: 0xffa45a,
    shadowColor: 0x9a8ee0, bounceColor: 0xc8a07e, ambient: 0.95, terminatorColor: 0xff5a2a, terminator: 0.5,
    rimColor: 0xffb070, rim: 0.9, fogDensity: 0.004, exposure: 1.0,
  },
};

const COLOR_KEYS = ['sunColor', 'skyZenith', 'skyHorizon', 'sunGlow', 'shadowColor', 'bounceColor', 'terminatorColor', 'rimColor'] as const;
const NUM_KEYS = ['sunIntensity', 'ambient', 'terminator', 'rim', 'fogDensity', 'exposure'] as const;

export function applyPreset(sun: THREE.DirectionalLight, name: string) {
  const p = PRESETS[name];
  for (const k of COLOR_KEYS) (L[k].value as THREE.Color).setHex(p[k]);
  for (const k of NUM_KEYS) L[k].value = p[k];
  setSun(sun, p.azimuth, p.elevation);
}

/** lil-gui: hex colour proxies over the linear Color uniforms */
export function colorProxy(u: { value: unknown }) {
  return {
    get hex() { return '#' + (u.value as THREE.Color).getHexString(); },
    set hex(v: string) { (u.value as THREE.Color).set(v); },
  };
}

export function lightGui(gui: GUI, sun: THREE.DirectionalLight) {
  const f = gui.addFolder('Light');
  const s = { preset: 'Summer noon' };
  f.add(s, 'preset', Object.keys(PRESETS)).name('preset').onChange((n: string) => { applyPreset(sun, n); gui.controllersRecursive().forEach((c) => c.updateDisplay()); });
  f.add(sunAngles, 'azimuth', 0, 360, 0.5).onChange(() => setSun(sun)).listen();
  f.add(sunAngles, 'elevation', 2, 89, 0.5).onChange(() => setSun(sun)).listen();
  for (const k of COLOR_KEYS) f.addColor(colorProxy(L[k]), 'hex').name(k).onChange(() => setSun(sun));
  f.add(L.sunIntensity, 'value', 0, 6, 0.01).name('sunIntensity').onChange(() => setSun(sun));
  f.add(L.ambient, 'value', 0, 2, 0.01).name('ambient');
  f.add(L.rampEdge, 'value', -0.5, 0.5, 0.01).name('rampEdge');
  f.add(L.rampSoftness, 'value', 0.001, 0.5, 0.001).name('rampSoftness');
  f.add(L.terminator, 'value', 0, 2, 0.01).name('terminator');
  f.add(L.rim, 'value', 0, 3, 0.01).name('rim');
  f.add(L.albedoSaturation, 'value', 0, 2.5, 0.01).name('albedoSaturation');
  f.add(L.detail, 'value', 0, 1, 0.01).name('texture detail');
  f.add(L.albedoFloor, 'value', 0, 0.5, 0.005).name('albedo floor');
  f.add(L.shadowHue, 'value', 0, 1, 0.01).name('shadow hue shift');
  f.add(L.fogDensity, 'value', 0, 0.04, 0.0005).name('fogDensity');
  f.add(L.exposure, 'value', 0.2, 3, 0.01).name('exposure');
  const g = f.addFolder('Dapples (gobo)');
  g.add(L.gobo, 'value', 0, 1, 0.01).name('strength');
  g.add(L.goboScale, 'value', 0.05, 3, 0.01).name('scale');
  g.add(L.goboSpeed, 'value', 0, 3, 0.01).name('speed');
  g.add(L.goboRadius, 'value', 0, 20, 0.1).name('radius');
  const w = f.addFolder('Wind');
  w.add(L.wind, 'value', 0, 4, 0.01).name('strength');
  w.add(L.gustScale, 'value', 0.005, 0.3, 0.001).name('gustScale');
  w.add(L.gustSpeed, 'value', 0, 5, 0.01).name('gustSpeed');
  g.close(); w.close();
  return f;
}
