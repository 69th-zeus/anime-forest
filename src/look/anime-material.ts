import * as THREE from 'three/webgpu';
import {
  float, vec2, vec3, vec4, mix, mrt, smoothstep, saturation, luminance, normalView, normalWorld, positionWorld, positionViewDirection,
  cameraViewMatrix, texture, uv, materialColor, materialOpacity, materialEmissive, packNormalToRGB, normalViewGeometry,
  mx_fractal_noise_float, sin, cos, Fn, diffuseColor, metalness, roughness, pow, reflectVector,
} from 'three/tsl';
import { L } from './light';
import { uTime } from '../core/clock';

const fills = new WeakMap<THREE.Texture, THREE.Color | null>();
/**
 * Mean linear colour of a texture's PAINTED texels (alpha > 0.5 and not the black void between atlas islands), on the CPU.
 * The 1x1 mip would average the void in too: an atlas that is half black turns white cloth dark grey.
 * null if the image can't be read (then the mip average is used).
 */
function fillColor(t: THREE.Texture): THREE.Color | null {
  if (fills.has(t)) return fills.get(t)!;
  let out: THREE.Color | null = null;
  try {
    const S = 96, c = new OffscreenCanvas(S, S), g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(t.image as CanvasImageSource, 0, 0, S, S);
    const d = g.getImageData(0, 0, S, S).data;
    const lin = (v: number) => THREE.SRGBToLinear(v / 255);
    let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 128 || d[i] + d[i + 1] + d[i + 2] < 12) continue;
      r += lin(d[i]); gg += lin(d[i + 1]); b += lin(d[i + 2]); n++;
    }
    if (n > 20) out = new THREE.Color(r / n, gg / n, b / n);
  } catch { out = null; }
  fills.set(t, out);
  return out;
}
import type { N } from '../core/types';

/**
 * 0..1 dapple pattern (komorebi gobo) at a world position: noise projected along the sun direction, swaying with the wind,
 * only inside the canopy footprint (L.goboCenter / L.goboRadius). 1 = full light, multiplies the sun term.
 */
export function gobo(p: N): N {
  const s: N = (L.sunDir as N).normalize();
  // basis perpendicular to the sun: the pattern is "cast" along the light like a real cookie
  const u = vec3(0, 1, 0).cross(s).normalize();
  const v = s.cross(u);
  const q = vec2(p.dot(u), p.dot(v)).mul(L.goboScale);
  const t = uTime.mul(L.goboSpeed);
  const sway = vec2(sin(t.mul(1.3).add(q.y.mul(0.4))), cos(t.mul(1.1).add(q.x.mul(0.3)))).mul(0.18);
  const n = mx_fractal_noise_float(vec3(q.add(sway), t.mul(0.15)), 3, 2.1, 0.55, 1.0);
  const spots = smoothstep(0.12, 0.135, n); // hard-edged bright spots, mostly dark: light through gaps
  const r = vec2(p.x, p.z).sub(L.goboCenter).length();
  const inside = smoothstep(L.goboRadius, L.goboRadius.mul(0.6), r);
  return mix(float(1), spots, inside.mul(L.gobo));
}

export interface AnimeOptions {
  /** extra multiplier on the albedo (a colour, or a node such as a GUI colour uniform) */
  tint?: THREE.ColorRepresentation | N;
  /** spherical / custom shading normal in view space (foliage clumps). Replaces normalView in the light ramp */
  shadingNormal?: N;
  /** back-lit glow through thin things (leaves, grass, petals), 0..1 */
  translucency?: number;
  translucencyColor?: THREE.ColorRepresentation;
  /** hard anime specular blob for metal (armour, sword), 0 = off */
  specular?: number;
  /** override the global rim */
  rim?: number;
  /** 0..1 MRT mask.r: extra bloom (flowers, visor) */
  bloom?: number;
  /** 0..1 MRT mask.g: currently unused by the post chain */
  crisp?: number;
  /** draw ink outlines on it (default: true unless alpha-tested) */
  ink?: boolean;
  /** multiply albedo saturation on top of L.albedoSaturation */
  saturation?: number;
  /** keep the full texture (no flat-colour reduction), e.g. for decals / painted signs */
  noFlatten?: boolean;
  /** share of the texture kept over its flat average (default L.detail) */
  detail?: number;
  /** keep the asset's normal map: photo normals turn into speckle under the hard cel ramp, so they are dropped by default */
  keepNormal?: boolean;
  /** per-material luminance floor (default L.albedoFloor): raise it to read dark paint as mid-tone (the knight's steel) */
  floor?: N;
  /** cel metal, also in shade: a lighter flat shade where the surface mirrors the light from above; strength, 0 = off */
  sheen?: N;
  /** size of that highlight shape: 0 = half the surface, 1 = none */
  sheenEdge?: N;
}

/**
 * Anime backgrounds never paint near-black surfaces: dark albedos (bark, roots, mud) are raised to a luminance floor,
 * keeping their hue, so shaded areas stay readable mid-tones.
 */
function lift(c: N, floor: N = L.albedoFloor): N {
  const l = luminance(c).max(1e-4);
  return c.mul(l.max(floor).div(l));
}

/**
 * Cel lighting: one sun, a soft-edged two-tone ramp, shadows lit by a saturated cool colour, a warm band at the terminator,
 * the moving gobo, back-light translucency and a hard specular blob. Assumes the scene's only direct light is the sun.
 */
class AnimeLightingModel extends THREE.LightingModel {
  o: AnimeOptions;
  constructor(o: AnimeOptions) { super(); this.o = o; }

  direct({ lightDirection, lightColor, reflectedLight }: { lightDirection: N; lightColor: N; reflectedLight: N }) {
    const o = this.o;
    const n: N = o.shadingNormal ?? normalView;
    const ref: N = (L.sunColor as N).mul(L.sunIntensity);
    // lightColor = colour * intensity * shadow: divide the known sun radiance back out to get the shadow factor
    const sh: N = luminance(lightColor).div(luminance(ref).max(1e-4)).clamp(0, 1);
    const ndl: N = n.dot(lightDirection);
    const ramp = smoothstep(L.rampEdge.sub(L.rampSoftness), L.rampEdge.add(L.rampSoftness), ndl);
    const lit: N = ramp.mul(sh).mul(gobo(positionWorld)).toVar();
    const albedo: N = lift(diffuseColor.rgb, this.o.floor).toVar();
    const d: N = albedo.mul(ref).mul(lit);
    // terminator: peaks where lit ~ 0.5 (edge of the ramp and edges of shadow / dapples)
    const term: N = lit.mul(lit.oneMinus()).mul(4);
    let e: N = d.add(albedo.mul(L.terminatorColor).mul(term).mul(L.terminator).mul(L.sunIntensity).mul(0.5));
    if (o.translucency) {
      const back = positionViewDirection.dot(lightDirection.negate()).clamp(0, 1);
      const tc = new THREE.Color(o.translucencyColor ?? 0xd8ff7a);
      e = e.add(vec3(tc.r, tc.g, tc.b).mul(albedo).mul(ref).mul(pow(back, 3)).mul(sh).mul(o.translucency));
    }
    if (o.specular) {
      const h = lightDirection.add(positionViewDirection).normalize();
      const nh = normalView.dot(h).clamp(0, 1);
      const blob = smoothstep(0.9, 0.93, pow(nh, roughness.mul(-40).add(48)));
      e = e.add(ref.mul(blob).mul(lit).mul(metalness.mul(0.8).add(0.2)).mul(o.specular));
    }
    reflectedLight.directDiffuse.addAssign(e);
  }

  indirect(builder: N) {
    const { reflectedLight } = builder.context;
    const up = normalWorld.y.mul(0.5).add(0.5);
    const amb = mix(L.bounceColor as N, L.shadowColor as N, up).mul(L.ambient);
    // hue shift: keep the albedo's value but swing its hue toward the shadow colour (greens go teal, browns go violet)
    const a: N = lift(diffuseColor.rgb, this.o.floor);
    const s: N = L.shadowColor as N;
    const tinted: N = s.mul(luminance(a).div(luminance(s).max(1e-4)));
    reflectedLight.indirectDiffuse.addAssign(mix(a, tinted, L.shadowHue).mul(amb));
    if (this.o.sheen) {
      // two-tone cel metal: the base stays one flat grey; where the reflection points up toward the sun the surface
      // gets one lighter grey (hard edge), like a character sheet's highlight shape. Grey, not the metal's hue: no chrome
      const key: N = (L.sunDir as N).normalize().add(vec3(0, 1.5, 0)).normalize();
      const edge: N = (this.o.sheenEdge ?? float(0.55)) as N;
      const hi: N = smoothstep(edge, edge.add(0.03), (reflectVector as N).dot(key));
      const grey: N = mix(a, vec3(luminance(a)), 0.6);
      reflectedLight.indirectDiffuse.addAssign(grey.mul(amb).mul(hi).mul(this.o.sheen));
    }
  }
}

class AnimeNodeMaterial extends THREE.MeshStandardNodeMaterial {
  anime: AnimeOptions = {};
  // the base type wants a PhysicalLightingModel; any LightingModel works at runtime
  setupLightingModel(): N { return new AnimeLightingModel(this.anime); }
}

const COPY = [
  'name', 'color', 'map', 'normalMap', 'normalScale', 'roughness', 'metalness', 'roughnessMap', 'metalnessMap',
  'emissive', 'emissiveMap', 'emissiveIntensity', 'alphaMap', 'alphaTest', 'opacity', 'transparent', 'side', 'vertexColors',
] as const;

/** shared shaping of a sampled albedo: saturation boost + tint */
function shapeAlbedo(c: N, o: AnimeOptions): N {
  let out: N = saturation(c, (L.albedoSaturation as N).mul(o.saturation ?? 1));
  if (o.tint !== undefined) {
    if ((o.tint as N).isNode) out = out.mul(o.tint as N);
    else { const t = new THREE.Color(o.tint as THREE.ColorRepresentation); out = out.mul(vec3(t.r, t.g, t.b)); }
  }
  return out;
}

/** sun-side silhouette glow (emissive): fresnel facing the sun */
function rimNode(o: AnimeOptions, n: N = normalView): N {
  const sView = cameraViewMatrix.mul(vec4(L.sunDir, 0)).xyz.normalize();
  const fres = float(1).sub(n.dot(positionViewDirection).clamp(0, 1)).pow(3);
  const facing = n.dot(sView).add(0.35).clamp(0, 1);
  return (L.rimColor as N).mul(fres).mul(facing).mul(o.rim !== undefined ? float(o.rim) : L.rim).mul(L.sunIntensity).mul(0.4);
}

function applyMrt(m: THREE.NodeMaterial, o: AnimeOptions) {
  const out: Record<string, N> = {};
  if (o.bloom || o.crisp) out.mask = vec4(o.bloom ?? 0, o.crisp ?? 0, 0, 1);
  if (!(o.ink ?? !(m.alphaTest > 0))) out.normal = vec4(packNormalToRGB(normalViewGeometry), 0); // normal.a = 0: never ink
  if (Object.keys(out).length) m.mrtNode = mrt(out);
}

/** A flat-colour anime material (procedural things: grass, ground, petals). Set colorNode / positionNode afterwards as needed. */
export function animeMaterial(params: THREE.MeshStandardNodeMaterialParameters = {}, o: AnimeOptions = {}) {
  const m = new AnimeNodeMaterial(params);
  m.anime = o;
  m.emissiveNode = rimNode(o, o.shadingNormal);
  applyMrt(m, o);
  return m;
}

/**
 * Converts a loaded glTF material to the anime look, keeping its maps. The albedo is reduced toward the texture's flat
 * average colour (L.detail keeps a little crisp texture) and saturated.
 */
export function animeFromLoaded(src: THREE.Material, o: AnimeOptions = {}) {
  const m = new AnimeNodeMaterial();
  m.anime = o;
  const from = src as unknown as Record<string, unknown>, to = m as unknown as Record<string, unknown>;
  for (const k of COPY) {
    const v = from[k] as { clone?: () => unknown; isTexture?: boolean } | undefined;
    if (v !== undefined) to[k] = v && v.clone && !v.isTexture ? v.clone() : v;
  }
  if (!o.keepNormal) m.normalMap = null;
  if (m.map && !o.noFlatten) {
    const map = m.map;
    const flat = Fn(() => {
      // flat cel colour: the texture's average (its 1x1 mip) with only a little crisp detail on top; no blur
      const a = texture(map, uv(map.channel));
      const fc = fillColor(map);
      const avg: N = fc ? vec3(fc.r, fc.g, fc.b) : texture(map, vec2(0.5)).level(float(14)).rgb;
      const k = m.color; // glTF baseColorFactor
      const c = mix(avg, a.rgb, o.detail !== undefined ? float(o.detail) : L.detail);
      return vec4(shapeAlbedo(c.mul(vec3(k.r, k.g, k.b)), o), a.a);
    })();
    m.colorNode = flat;
    if (m.alphaTest > 0) m.opacityNode = (texture(map) as N).a.mul(materialOpacity);
  } else {
    m.colorNode = vec4(shapeAlbedo((materialColor as N).rgb, o), (materialColor as N).a);
  }
  m.emissiveNode = (materialEmissive as N).add(rimNode(o, o.shadingNormal));
  applyMrt(m, o);
  return m;
}

/** Replace every mesh material under `root` with its anime version. `pick` can vary options per mesh. */
export function animeify(root: THREE.Object3D, pick: (mesh: THREE.Mesh) => AnimeOptions = () => ({})) {
  const cache = new Map<THREE.Material, THREE.Material>();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const conv = (mat: THREE.Material) => {
      if (!cache.has(mat)) cache.set(mat, animeFromLoaded(mat, pick(mesh)));
      return cache.get(mat)!;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
    mesh.castShadow = mesh.receiveShadow = true;
  });
}
