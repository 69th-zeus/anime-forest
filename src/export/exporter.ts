import * as THREE from 'three/webgpu';

export interface RenderHost {
  renderer: THREE.WebGPURenderer;
  /** resize the drawing buffer (and every resolution-dependent thing) to w x h */
  setRenderSize(w: number, h: number): void;
  /** advance the whole scene to render-clock time t and draw one frame into the current render target */
  renderAt(t: number): void;
}

export interface ExportOptions {
  /** output size */
  width: number;
  height: number;
  fps: number;
  /** render at ss x size, ffmpeg downsamples with lanczos */
  supersample: number;
  format: 'h264' | 'h265' | 'prores' | 'png';
  name: string;
  start: number;
  end: number;
  onProgress?(done: number, total: number, msPerFrame: number): void;
  /** set to true to stop after the current frame */
  signal?: { cancel: boolean };
}

async function post(url: string, data?: BodyInit) {
  const r = await fetch(url, { method: 'POST', body: data });
  const j = await r.json();
  if (!r.ok) throw new Error(`${url.split('?')[0]}: ${j.error ?? ''} ${j.log ?? ''}`);
  return j;
}

/** Renders one frame at t into an offscreen 8-bit target and returns its RGBA bytes, top row first. */
async function grab(host: RenderHost, rt: THREE.RenderTarget, t: number): Promise<Uint8Array> {
  const { renderer } = host;
  renderer.setRenderTarget(rt);
  host.renderAt(t);
  renderer.setRenderTarget(null);
  const px = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, rt.width, rt.height) as Uint8Array;
  return px.length === rt.width * rt.height * 4 ? px : px.slice(0, rt.width * rt.height * 4);
}

function target(w: number, h: number) {
  return new THREE.RenderTarget(w, h, { type: THREE.UnsignedByteType, depthBuffer: false });
}

export async function exportVideo(host: RenderHost, o: ExportOptions, restore: () => void) {
  const w = o.width * o.supersample, h = o.height * o.supersample;
  const total = Math.max(1, Math.round((o.end - o.start) * o.fps));
  host.setRenderSize(w, h);
  const rt = target(w, h);
  const { id, file } = await post(`/__export/start?w=${w}&h=${h}&fps=${o.fps}&ss=${o.supersample}&format=${o.format}&name=${encodeURIComponent(o.name)}`);
  try {
    // two warm-up renders: shader compiles and the godrays / bloom targets settle at the new size
    await grab(host, rt, o.start);
    await grab(host, rt, o.start);
    const t0 = performance.now();
    for (let i = 0; i < total; i++) {
      if (o.signal?.cancel) break;
      const px = await grab(host, rt, o.start + i / o.fps);
      await post(`/__export/frame?id=${id}`, px as unknown as BodyInit);
      o.onProgress?.(i + 1, total, (performance.now() - t0) / (i + 1));
    }
    return { ...(await post(`/__export/end?id=${id}`)), file };
  } finally {
    rt.dispose();
    restore();
  }
}

export async function exportStill(host: RenderHost, o: { width: number; height: number; supersample: number; name: string; t: number }, restore: () => void) {
  const w = o.width * o.supersample, h = o.height * o.supersample;
  host.setRenderSize(w, h);
  const rt = target(w, h);
  try {
    await grab(host, rt, o.t);
    const px = await grab(host, rt, o.t);
    return await post(`/__export/still?w=${w}&h=${h}&ss=${o.supersample}&name=${encodeURIComponent(o.name)}`, px as unknown as BodyInit);
  } finally {
    rt.dispose();
    restore();
  }
}
