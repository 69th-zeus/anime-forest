import * as THREE from 'three/webgpu';
import { fog, positionView, mix, vec3 } from 'three/tsl';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { uTime, uRes } from './core/clock';
import { TREE } from './core/layout';
import type { Ctx, Part } from './core/types';
import { L, setSun, applyPreset, lightGui } from './look/light';
import { createPipeline } from './post/pipeline';
import { exportVideo, exportStill, type RenderHost } from './export/exporter';
import { createTimeline } from './shots/timeline';
import * as sky from './world/sky';
import * as ground from './world/ground';
import * as tree from './world/tree';
import * as grass from './world/grass';
import * as dressing from './world/dressing';
import * as knight from './world/knight';
import * as particles from './world/particles';

// no top-level await: it would hold the page's load event until every asset is built
void main();
async function main() {
const PREVIEW = { w: 1280, h: 720 };
const hud = document.getElementById('hud')!;
const msg = document.getElementById('msg')!;
const status = (s: string) => { msg.textContent = s; };

const renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance' });
await renderer.init();
renderer.setPixelRatio(1);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const view = document.getElementById('view')!;
view.prepend(renderer.domElement);

const scene = new THREE.Scene();
// exponential (not exp-squared) so the mid-ground gets some aerial perspective; colour = the sky's own horizon haze
scene.fogNode = fog(mix(L.skyHorizon, vec3(1), 0.12), positionView.z.mul(L.fogDensity).exp().oneMinus());
const camera = new THREE.PerspectiveCamera(32, PREVIEW.w / PREVIEW.h, 0.08, 900);
camera.position.set(4.5, 1.3, 10);

const sun = new THREE.DirectionalLight(0xffffff, 2);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
const sc = sun.shadow.camera;
sc.left = -26; sc.right = 26; sc.top = 26; sc.bottom = -26; sc.near = 1; sc.far = 140;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.03;
sun.target.position.set(TREE.x, 0, TREE.z + 4);
// the shadow map only changes with the render clock or a look change (renderAt decides); orbiting reuses it
sun.shadow.autoUpdate = false;
scene.add(sun, sun.target);
applyPreset(sun, 'Summer noon');

const gui = new GUI({ title: 'Look-dev', container: document.getElementById('panel')! });
const loader = new GLTFLoader();
const cache = new Map<string, Promise<GLTF>>();
const ctx: Ctx = {
  scene, camera, renderer, gui, sun,
  load: (url) => { if (!cache.has(url)) cache.set(url, loader.loadAsync(url)); return cache.get(url)!; },
};

const post = createPipeline(renderer, scene, camera, sun);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(TREE.x + 0.8, 1.4, TREE.z + 1);
controls.enableDamping = false;

function setRenderSize(w: number, h: number) {
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  uRes.value = h / 720;
}
setRenderSize(PREVIEW.w, PREVIEW.h);

lightGui(gui, sun);
post.gui(gui);

const parts: Part[] = [];
for (const [name, mod] of Object.entries({ sky, ground, tree, grass, dressing, knight, particles })) {
  status(`building ${name}…`);
  try {
    parts.push(await mod.build(ctx));
  } catch (e) {
    console.error(name, e);
    status(`${name} failed: ${e}`);
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const timeline = createTimeline(ctx, controls, post.params);
const state = { t: 0, playing: false, freeCam: true, speed: 1 };
/** viewport-only speed-ups; exports always render at full size with fresh shadows */
const viewport = { dragScale: 0.5 };
let shadowT = NaN, shadowDirty = true, shadowSkip = 0;
gui.onChange(() => { shadowDirty = true; });

/** lazyShadow (viewport playback only): refresh the shadow map every 3rd frame; exports and paused frames always refresh */
function renderAt(t: number, lazyShadow = false) {
  // a new node frame per render: FRAME-updated post nodes (pass, bloom, god rays, rtt) re-render even when requestAnimationFrame
  // is paused (hidden tab) or during an export, where several renders happen between animation frames
  (renderer as unknown as { _nodes: { nodeFrame: { update(): void } } })._nodes.nodeFrame.update();
  uTime.value = t;
  for (const p of parts) p.update?.(t, 1 / 24);
  if (!state.freeCam) timeline.apply(t);
  setSun(sun);
  if (shadowDirty || (t !== shadowT && !(lazyShadow && ++shadowSkip % 3))) { sun.shadow.needsUpdate = true; shadowT = t; shadowDirty = false; }
  post.pipeline.render();
}
const host: RenderHost = { renderer, setRenderSize, renderAt };

// ---- export panel
const ex = {
  resolution: '3840x2160', fps: 24, supersample: 1, format: 'h264' as 'h264' | 'h265' | 'prores' | 'png', name: 'forgotten-knight',
  start: 0, end: 0, progress: '',
  render: () => void runExport(),
  still: () => void runStill(),
  cancel: () => { signal.cancel = true; },
};
const signal = { cancel: false };
let busy = false;
const restore = () => { setRenderSize(PREVIEW.w, PREVIEW.h); busy = false; dirty = true; };
async function runExport() {
  if (busy) return;
  busy = true; signal.cancel = false;
  const [w, h] = ex.resolution.split('x').map(Number);
  const end = ex.end > ex.start ? ex.end : timeline.duration();
  try {
    const r = await exportVideo(host, {
      width: w, height: h, fps: ex.fps, supersample: ex.supersample, format: ex.format, name: ex.name, start: ex.start, end, signal,
      onProgress: (d, n, ms) => { ex.progress = `${d}/${n} · ${(ms / 1000).toFixed(2)} s/frame · ~${Math.round(((n - d) * ms) / 60000)} min left`; status(`exporting ${ex.progress}`); },
    }, restore);
    status(`saved ${r.file}`);
  } catch (e) { console.error(e); status(`export failed: ${e}`); restore(); }
}
async function runStill() {
  if (busy) return;
  busy = true;
  const [w, h] = ex.resolution.split('x').map(Number);
  try {
    const r = await exportStill(host, { width: w, height: h, supersample: ex.supersample, name: `${ex.name}-t${state.t.toFixed(2)}`, t: state.t }, restore);
    status(`saved ${r.file}`);
  } catch (e) { console.error(e); status(`still failed: ${e}`); restore(); }
}
const ef = gui.addFolder('Export');
ef.add(ex, 'resolution', ['1920x1080', '2560x1440', '3840x2160', '1280x720']);
ef.add(ex, 'fps', [24, 30, 60]);
ef.add(ex, 'supersample', [1, 2]).name('supersample (2 = slower, smoother)');
ef.add(ex, 'format', { 'H.264 mp4': 'h264', 'H.265 10-bit mp4': 'h265', 'ProRes 4444 mov': 'prores', 'PNG sequence': 'png' });
ef.add(ex, 'name');
ef.add(ex, 'start', 0, 120, 0.01).name('start (s)');
ef.add(ex, 'end', 0, 120, 0.01).name('end (s, 0 = timeline end)');
ef.add(ex, 'render').name('▶ Render video');
ef.add(ex, 'still').name('▣ Render still at playhead');
ef.add(ex, 'cancel').name('■ Cancel');
ef.add(ex, 'progress').listen().disable();
const vf = gui.addFolder('Viewport');
vf.add(viewport, 'dragScale', { full: 1, '3/4': 0.75, '1/2': 0.5, '1/3': 0.34 }).name('resolution while dragging / playing');
timeline.gui(gui, state);

// ---- presets: every slider + the shot keys
const presets = {
  save() {
    const data = JSON.stringify({ gui: gui.save(), shots: timeline.toJSON() }, null, 1);
    localStorage.setItem('look', data);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
    a.download = 'look-preset.json';
    a.click();
  },
  load() {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = '.json';
    i.onchange = async () => { const f = i.files?.[0]; if (f) applyLook(JSON.parse(await f.text())); };
    i.click();
  },
};
function applyLook(d: { gui?: object; shots?: unknown }) {
  if (d.gui) gui.load(d.gui as Parameters<GUI['load']>[0]);
  if (d.shots) timeline.fromJSON(d.shots);
  post.rebuild();
}
const pf = gui.addFolder('Presets');
pf.add(presets, 'save').name('Save look (.json)');
pf.add(presets, 'load').name('Load look (.json)');
const last = localStorage.getItem('look');
if (last) try { applyLook(JSON.parse(last)); } catch { /* stale preset */ }
for (const f of gui.folders) f.close();

// ---- transport (bottom bar)
const scrub = document.getElementById('scrub') as HTMLInputElement;
const tLabel = document.getElementById('time')!;
const playBtn = document.getElementById('play')!;
const camBtn = document.getElementById('cam')!;
playBtn.onclick = () => { state.playing = !state.playing; playBtn.textContent = state.playing ? 'PAUSE' : 'PLAY'; };
camBtn.onclick = () => { state.freeCam = !state.freeCam; camBtn.textContent = state.freeCam ? 'FREE CAMERA' : 'SHOT CAMERA'; controls.enabled = state.freeCam; };
scrub.oninput = () => { state.t = Number(scrub.value) * timeline.duration(); };
document.getElementById('still')!.onclick = () => void runStill();
document.getElementById('render')!.onclick = () => void runExport();
(window as unknown as Record<string, unknown>).app = { renderer, scene, camera, sun, post, parts, state, timeline, host, L, controls, ex, runStill, runExport };

// ---- viewport loop: render on demand, never queue frames on the GPU, drop resolution while the user drags or plays
let dirty = true, lastInput = 0, pointerDown = false, inFlight = false, scale = 1;
const poke = () => { dirty = true; lastInput = performance.now(); };
for (const e of ['pointermove', 'wheel', 'keydown', 'input', 'click']) window.addEventListener(e, (ev) => { if (e !== 'pointermove' || pointerDown) poke(); void ev; }, { capture: true, passive: true });
window.addEventListener('pointerdown', () => { pointerDown = true; poke(); }, { capture: true });
window.addEventListener('pointerup', () => { pointerDown = false; poke(); }, { capture: true });
controls.addEventListener('change', poke);
const gpu = (renderer.backend as unknown as { device?: GPUDevice }).device;
// which adapter the browser gave us: on laptops it is often the integrated GPU unless the OS graphics setting says otherwise
const gpuName = (() => { const i = (gpu as unknown as { adapterInfo?: GPUAdapterInfo } | undefined)?.adapterInfo; return i ? [i.vendor, i.architecture || i.description].filter(Boolean).join(' ') : ''; })();

let prev = performance.now();
renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.1, (now - prev) / 1000);
  prev = now;
  if (busy || inFlight) return;
  if (state.playing) {
    state.t += dt * state.speed;
    const d = timeline.duration();
    if (d > 0 && state.t > d) state.t = 0;
  }
  if (state.freeCam) controls.update();
  const moving = state.playing || pointerDown || now - lastInput < 250;
  const want = moving ? viewport.dragScale : 1;
  if (!state.playing && !dirty && want === scale) return; // nothing changed: keep the last frame
  if (want !== scale) { scale = want; setRenderSize(Math.round(PREVIEW.w * scale), Math.round(PREVIEW.h * scale)); }
  dirty = false;
  const t0 = performance.now();
  renderAt(state.t, state.playing);
  const tris = renderer.info.render.triangles;
  const d = timeline.duration();
  scrub.value = String(d > 0 ? state.t / d : 0);
  tLabel.textContent = `${state.t.toFixed(2)} s / ${d.toFixed(2)} s`;
  if (!gpu) { hud.textContent = `${tris.toLocaleString()} tris`; return; }
  inFlight = true;
  void gpu.queue.onSubmittedWorkDone().then(() => {
    inFlight = false;
    hud.textContent = `${Math.round(performance.now() - t0)} ms · ${scale < 1 ? `${Math.round(scale * 100)}% · ` : ''}${tris.toLocaleString()} tris${gpuName ? ` · ${gpuName}` : ''}`;
  });
});
}
