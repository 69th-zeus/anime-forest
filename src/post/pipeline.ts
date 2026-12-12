import * as THREE from 'three/webgpu';
import { pass, mrt, output, vec4, uniform, color, packNormalToRGB, normalViewGeometry, renderOutput, rtt, luminance, screenUV, smoothstep } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';
import { gaussianBlur } from 'three/addons/tsl/display/GaussianBlurNode.js';
import { dof } from 'three/addons/tsl/display/DepthOfFieldNode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import type GUI from 'three/addons/libs/lil-gui.module.min.js';
import { outlines, grade } from '../painterly/finish';
import { uRes } from '../core/clock';
import { L, colorProxy } from '../look/light';
import type { N } from '../core/types';

const named = (n: N, name: string): N => Object.assign(n, { name });

/**
 * Crisp cel chain (no paint filter, no grain, no smudging):
 * scene (MRT, 4x MSAA) -> god rays -> selective bloom -> [DoF, off by default] -> tone map -> thin ink -> grade -> vignette -> SMAA.
 * Pixel-sized params are multiplied by uRes.
 */
export function createPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, sun: THREE.DirectionalLight) {
  const P = {
    bloomStrength: uniform(0.45),
    bloomRadius: uniform(0.5),
    bloomThreshold: uniform(0.9),
    bloomAll: uniform(0.15),
    halation: uniform(0),
    halationColor: uniform(color(0xff6a30)),
    rays: uniform(0.45),
    raysDensity: 0.7,
    raysMax: 0.55,
    dof: false,
    focus: uniform(9),
    focalRange: uniform(8),
    bokeh: uniform(1.5),
    ink: true,
    outlineStrength: uniform(0.7),
    outlineThickness: uniform(1.0),
    outlineColor: uniform(color(0x2a2433)),
    outlineDepthWeight: uniform(25),
    outlineNormalWeight: uniform(0.35),
    saturation: uniform(1.2),
    contrast: uniform(1.04),
    shadowTint: uniform(color(0x2b3f8f)),
    highlightTint: uniform(color(0xfff8ee)),
    flowerBoost: uniform(1.3),
    vignette: uniform(0.22),
  };

  const scenePass = pass(scene, camera, { samples: 4 });
  scenePass.setMRT(mrt({
    output,
    normal: packNormalToRGB(normalViewGeometry),
    mask: vec4(0, 0, 0, 1), // r = bloom, g = (unused now), b = no ink; materials override via mrtNode
  })
    .setBlendMode('normal', new THREE.BlendMode(THREE.MaterialBlending))
    .setBlendMode('mask', new THREE.BlendMode(THREE.MaterialBlending)));
  scenePass.getTexture('normal').type = THREE.UnsignedByteType;
  scenePass.getTexture('mask').type = THREE.UnsignedByteType;
  const col = scenePass.getTextureNode('output');
  const nrm = scenePass.getTextureNode('normal');
  const msk = scenePass.getTextureNode('mask');
  const dep = scenePass.getTextureNode('depth');
  const viewZ = scenePass.getViewZNode();

  // light shafts through the canopy: ray-marched against the sun's shadow map
  const gr: N = godrays(dep, camera, sun);
  const raysBlur = gaussianBlur(gr, null, 4, { resolutionScale: 0.5 }); // the rays are half-res already
  // only near the canopy: through open sky / far hills the march crosses the whole lit shadow box and would veil them in haze
  const raysNear: N = smoothstep(-120, -35, viewZ);
  const lit: N = col.rgb.add((L.sunGlow as N).mul(L.sunIntensity).mul(raysBlur.r).mul(raysNear).mul(P.rays));

  // glow: emissive / flower mask plus a small share of everything bright
  const bloomPass = bloom(vec4(lit.mul(msk.r.add(P.bloomAll)), 1), P.bloomStrength, P.bloomRadius, P.bloomThreshold);
  const halo = bloom(vec4(lit, 1), 1, 0.15, 0.9);
  // halation is a second full bloom chain: only wired in (and so only rendered) when it is turned up
  const withHalo: N = vec4(lit.add(bloomPass.rgb).add(halo.rgb.mul(luminance(halo.rgb).min(1)).mul(P.halationColor).mul(P.halation)), 1);
  const noHalo: N = vec4(lit.add(bloomPass.rgb), 1);
  let haloOn = false;

  const pipeline = new THREE.RenderPipeline(renderer);
  pipeline.outputColorTransform = false;

  function build() {
    gr.density.value = P.raysDensity;
    gr.maxDensity.value = P.raysMax;
    haloOn = P.halation.value > 0;
    let c: N = haloOn ? withHalo : noHalo;
    if (P.dof) c = dof(named(rtt(c), 'lit'), viewZ, P.focus, P.focalRange, P.bokeh.mul(uRes));
    c = renderOutput(vec4(c.rgb.mul(L.exposure), 1), THREE.NeutralToneMapping, THREE.SRGBColorSpace);
    if (P.ink) {
      c = outlines(c, {
        depth: dep, normal: nrm, camera,
        strength: P.outlineStrength, thickness: P.outlineThickness, wobble: uniform(0), fps: uniform(1),
        color: P.outlineColor, depthWeight: P.outlineDepthWeight, normalWeight: P.outlineNormalWeight, bypass: msk.b,
      });
    }
    c = grade(c, {
      mask: msk, saturation: P.saturation, contrast: P.contrast,
      shadowTint: P.shadowTint, highlightTint: P.highlightTint, flowerBoost: P.flowerBoost,
    });
    const d = screenUV.sub(0.5).length().mul(Math.SQRT2);
    c = vec4(c.rgb.mul(d.mul(d).mul(P.vignette).oneMinus()), 1);
    pipeline.outputNode = smaa(named(rtt(c), 'graded'));
    pipeline.needsUpdate = true;
  }
  build();

  function gui(root: GUI) {
    const f = root.addFolder('Post');
    const rb = () => build();
    const b = f.addFolder('Glow');
    b.add(P.bloomStrength, 'value', 0, 3, 0.01).name('bloom');
    b.add(P.bloomRadius, 'value', 0, 1, 0.01).name('bloom radius');
    b.add(P.bloomThreshold, 'value', 0, 2, 0.01).name('bloom threshold');
    b.add(P.bloomAll, 'value', 0, 2, 0.01).name('bloom share');
    b.add(P.halation, 'value', 0, 2, 0.01).name('halation').onChange((v: number) => { if (v > 0 !== haloOn) build(); });
    b.addColor(colorProxy(P.halationColor), 'hex').name('halation colour');
    b.add(P.rays, 'value', 0, 3, 0.01).name('god rays');
    b.add(P, 'raysDensity', 0, 3, 0.01).name('rays density').onChange(rb);
    b.add(P, 'raysMax', 0, 1, 0.01).name('rays max').onChange(rb);
    const d = f.addFolder('Depth of field');
    d.add(P, 'dof').onChange(rb);
    d.add(P.focus, 'value', 0.5, 80, 0.1).name('focus (m)').listen();
    d.add(P.focalRange, 'value', 0.2, 60, 0.1).name('in-focus range (m)');
    d.add(P.bokeh, 'value', 0, 8, 0.01).name('bokeh');
    const o = f.addFolder('Ink');
    o.add(P, 'ink').onChange(rb);
    o.add(P.outlineStrength, 'value', 0, 1, 0.01).name('strength');
    o.add(P.outlineThickness, 'value', 0.3, 4, 0.05).name('thickness');
    o.addColor(colorProxy(P.outlineColor), 'hex').name('colour');
    o.add(P.outlineDepthWeight, 'value', 0, 80, 0.5).name('depth weight');
    o.add(P.outlineNormalWeight, 'value', 0, 2, 0.01).name('normal weight');
    const g = f.addFolder('Grade');
    g.add(P.saturation, 'value', 0, 2.5, 0.01).name('saturation');
    g.add(P.contrast, 'value', 0.5, 2, 0.01).name('contrast');
    g.addColor(colorProxy(P.shadowTint), 'hex').name('shadow tint');
    g.addColor(colorProxy(P.highlightTint), 'hex').name('highlight tint');
    g.add(P.flowerBoost, 'value', 0, 3, 0.01).name('flower boost');
    g.add(P.vignette, 'value', 0, 1, 0.01).name('vignette');
    for (const x of [b, d, o, g]) x.close();
    return f;
  }

  return { pipeline, params: P, rebuild: build, gui };
}
