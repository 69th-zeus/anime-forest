import { defineConfig, type Plugin } from 'vite';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Offline export: the page renders frame by frame on the render clock, reads the pixels back and POSTs raw RGBA here;
 * we stream them into ffmpeg's stdin. Output lands in renders/.
 *   POST /__export/start?w&h&fps&format&name&ss   (w, h = render size; ss = supersample factor, output = w/ss x h/ss)
 *   POST /__export/frame?id                       (body: w*h*4 bytes RGBA, top row first)
 *   POST /__export/end?id
 *   POST /__export/still?w&h&name&ss              (body: one RGBA frame -> PNG)
 */
const OUT = resolve('renders');

const CODECS: Record<string, { ext: string; args: string[] }> = {
  h264: { ext: 'mp4', args: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '10', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'] },
  h265: { ext: 'mp4', args: ['-c:v', 'libx265', '-preset', 'slow', '-crf', '12', '-pix_fmt', 'yuv420p10le', '-tag:v', 'hvc1'] },
  prores: { ext: 'mov', args: ['-c:v', 'prores_ks', '-profile:v', '4', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0'] },
  png: { ext: 'png', args: [] },
};

interface Job { ff: ChildProcessWithoutNullStreams; file: string; log: string; done: Promise<number>; frames: number }
const jobs = new Map<string, Job>();

const safe = (s: string | null, d: string) => (s ?? d).replace(/[^\w.-]+/g, '_').slice(0, 80) || d;
const int = (s: string | null, d: number, max: number) => {
  const n = Number.parseInt(s ?? '', 10);
  return Number.isFinite(n) && n > 0 && n <= max ? n : d;
};

function body(req: IncomingMessage): Promise<Buffer> {
  return new Promise((ok, fail) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => ok(Buffer.concat(parts)));
    req.on('error', fail);
  });
}

function startFfmpeg(w: number, h: number, ss: number, fps: number, codec: string, file: string, frames?: number): Job {
  const out = { w: Math.round(w / ss), h: Math.round(h / ss) };
  const vf = ss > 1 ? ['-vf', `scale=${out.w}:${out.h}:flags=lanczos`] : [];
  const c = CODECS[codec];
  const args = ['-hide_banner', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${w}x${h}`, '-r', String(fps), '-i', '-', ...vf,
    ...(frames ? ['-frames:v', String(frames)] : []), ...c.args, file];
  const ff = spawn('ffmpeg', args);
  const job: Job = { ff, file, log: '', frames: 0, done: new Promise((ok) => ff.on('close', (code) => ok(code ?? -1))) };
  ff.stderr.on('data', (d: Buffer) => { job.log = (job.log + d.toString()).slice(-4000); });
  ff.stdin.on('error', () => { /* reported through the exit code */ });
  return job;
}

function exporter(): Plugin {
  return {
    name: 'offline-export',
    configureServer(server) {
      server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
        if (!req.url?.startsWith('/__export/') || req.method !== 'POST') return next();
        const u = new URL(req.url, 'http://x');
        const q = (k: string) => u.searchParams.get(k);
        const json = (code: number, o: unknown) => { res.statusCode = code; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)); };
        try {
          mkdirSync(OUT, { recursive: true });
          const route = u.pathname.slice('/__export/'.length);
          if (route === 'start') {
            const w = int(q('w'), 1920, 8192), h = int(q('h'), 1080, 8192), fps = int(q('fps'), 24, 120), ss = int(q('ss'), 1, 4);
            const codec = CODECS[q('format') ?? ''] ? q('format')! : 'h264';
            const name = safe(q('name'), 'shot');
            let file: string;
            if (codec === 'png') { const dir = join(OUT, name); mkdirSync(dir, { recursive: true }); file = join(dir, 'frame_%05d.png'); }
            else file = join(OUT, `${name}.${CODECS[codec].ext}`);
            const id = `${name}-${jobs.size}-${process.hrtime.bigint()}`;
            jobs.set(id, startFfmpeg(w, h, ss, fps, codec, file));
            return json(200, { id, file });
          }
          if (route === 'frame') {
            const job = jobs.get(q('id') ?? '');
            if (!job) return json(404, { error: 'no such export' });
            const buf = await body(req);
            if (job.ff.exitCode !== null) return json(500, { error: 'ffmpeg exited', log: job.log });
            await new Promise<void>((ok, fail) => job.ff.stdin.write(buf, (e) => (e ? fail(e) : ok())));
            job.frames++;
            return json(200, { frames: job.frames });
          }
          if (route === 'end') {
            const id = q('id') ?? '';
            const job = jobs.get(id);
            if (!job) return json(404, { error: 'no such export' });
            job.ff.stdin.end();
            const code = await job.done;
            jobs.delete(id);
            return json(code === 0 ? 200 : 500, { file: job.file, frames: job.frames, code, log: code === 0 ? '' : job.log });
          }
          if (route === 'still') {
            const w = int(q('w'), 3840, 8192), h = int(q('h'), 2160, 8192), ss = int(q('ss'), 1, 4);
            const file = join(OUT, `${safe(q('name'), 'still')}.png`);
            const job = startFfmpeg(w, h, ss, 1, 'png', file, 1);
            job.ff.stdin.end(await body(req));
            const code = await job.done;
            return json(code === 0 ? 200 : 500, { file, code, log: code === 0 ? '' : job.log });
          }
          return json(404, { error: 'unknown route' });
        } catch (e) {
          return json(500, { error: String(e) });
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [exporter()],
  server: { port: 5180, strictPort: true },
});
