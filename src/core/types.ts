import type * as THREE from 'three/webgpu';
import type GUI from 'three/addons/libs/lil-gui.module.min.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';

export type { N } from '../painterly/types';

export interface Ctx {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGPURenderer;
  /** root lil-gui; each part adds its own folder */
  gui: GUI;
  /** the one directional light (shadow caster); its direction is driven by look/light.ts */
  sun: THREE.DirectionalLight;
  /** cached GLTF loader, url relative to site root, e.g. '/assets/ph/fern_02.glb' */
  load(url: string): Promise<GLTF>;
}

/** What every scene module's `build(ctx)` resolves to. */
export interface Part {
  name: string;
  /** called once per rendered frame with the render-clock time (s) and step (s); must be deterministic in t */
  update?(t: number, dt: number): void;
}
