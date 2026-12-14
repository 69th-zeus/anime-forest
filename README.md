# The Forgotten Knight: Anime Forest

**A custom real-time shader and offline renderer that gives a 3D forest a hand-drawn anime look.**
It is built with three.js r187, WebGPU and TSL (three.js's node shader language).

![A tired knight rests against a huge oak in a sunlit anime-style forest clearing](media/hero.jpg)

A knight sits against an old oak in a sunlit clearing while wind moves through the grass, leaves and cloth. This repo
is a look-development tool, not a game:
- a live 1280×720 viewport with sliders for every part of the look;
- a timeline of camera shots;
- frame-exact video export through ffmpeg at up to 4K.

| | |
|---|---|
| ![Close-up of the knight with his sword and shield](media/knight-close.jpg) | ![Looking up past the oak trunk at the bushes and sky](media/tree-trunk.jpg) |
| ![Wide view of the clearing with rocks, grass and the knight](media/clearing-wide.jpg) | ![The same forest in the paper-cutout style](media/paper-home.jpg) |

---

## Features

- **Anime cel lighting.** A custom lighting model written in TSL with:
  - a hard two-tone light ramp and a warm band at the shadow edge;
  - coloured shadows, a rim light and a sheen on armour.

  Every surface in the scene uses it.
- **Ink, glow and lens effects.** A post-processing chain adds ink outlines from depth and normals, selective bloom,
  god rays, depth of field, colour grading and anti-aliasing (SMAA).
- **A living forest.**
  - A Poly Haven oak rebuilt as leaf clumps.
  - Instanced grass that bends with gusts.
  - Seeded plants, rocks, flowers and mushrooms.
  - A painted sky with moving clouds.
  - Sun dapples through the leaves.
- **A second style: paper cutout** *(work in progress)*. One switch turns the same 3D scene into layered card:
  - matte, posterised paper colours and folded normals;
  - soft drop shadows between paper layers and light cut edges;
  - animation stepped at 12 fps like stop-motion.

  Open it with `?style=paper`.
- **Offline export.** H.264, H.265 10-bit, ProRes 4444 or PNG sequences at 1080p, 1440p or 4K, with optional
  supersampling.

---

## How it works

```
scene modules (sky, ground, tree, grass, dressing, knight, particles)
        │  each: build(ctx) → adds meshes + its own GUI panel, returns update(t)
        ▼
every material → anime lighting model (TSL)  ──  one uniform blends it to paper lighting
        ▼
scene pass with multiple render targets → colour + normals + mask
        ▼
post:  anime = ink outlines → god rays → bloom → DoF → tone map → grade → SMAA
       paper = layer drop shadows → DoF → tone map → cut edges → paper grade → SMAA
        ▼
viewport  ──or──  export: read pixels → POST to the Vite server → ffmpeg → video file
```

1. **The scene is built from modules.** Each part of the world is one file exporting `build(ctx)`, which loads its
   assets, adds its meshes and GUI folder, and returns an `update(t)` for every frame. Shared positions and the ground
   height live in `src/core/layout.ts`.
2. **The shaders are TSL node graphs.** They are written as TypeScript and compiled by three.js to WGSL for WebGPU.
   - The anime look is a `LightingModel` subclass (`src/look/anime-material.ts`). Three.js calls it once per light and
     once for ambient, and it returns cel bands instead of realistic shading.
   - Every loaded model is converted to this material.
3. **One render pass feeds the post chain.**
   - The scene pass writes colour, normals and a **mask**: red = extra bloom, green = paper layer, blue = no ink.
   - Post effects read these images. Outlines appear where depth or normals jump, and bloom is boosted where a material
     asked for it.
4. **Both styles use the same scene.** Switching style flips one uniform (`PP.on`), so every material blends to paper
   lighting with no rebuild. The app also swaps in the paper post chain.
5. **Every frame is deterministic.**
   - Everything that moves reads one clock (`uTime`), and random placement uses a seeded generator at build time.
   - So frame N is identical in the preview and the export. Rendering can be slower than real time without changing the
     result.
   - A Vite plugin receives each frame and pipes it into ffmpeg.
   - Pixel-sized effects scale with output height, so 4K matches the 720p preview.

## Tech used

| Piece | Tech |
|---|---|
| Rendering | three.js 0.187, `WebGPURenderer` |
| Shaders | TSL (Three Shading Language), MaterialX noise nodes |
| Post-processing | three.js `RenderPipeline` with multiple render targets: bloom, DoF, SMAA addons plus custom passes |
| Language / build | TypeScript, Vite |
| Video export | ffmpeg, driven by a Vite server plugin |
| Assets | Poly Haven and Sketchfab glTF models, optimised with glTF-Transform and meshoptimizer |
| UI | lil-gui |

---

## Run

```powershell
npm install
npm run assets      # downloads the CC0 Poly Haven sources (~470 MB) and builds public/assets/ph/*.glb
npx vite            # http://localhost:5180
```

- **Other assets:** the knight, sword, shield, log and mushroom GLBs in `public/assets/` come from the
  [sandbox game](https://github.com/69th-zeus/sandbox-game) project. Copy them again if `public/assets` is wiped.
- **ffmpeg:** exports need it. It is found through the `FFMPEG` environment variable, then `D:\ML\Modules\ffmpeg\bin`,
  then your PATH.
- **Browser:** use Chrome or Edge with WebGPU. On a laptop, set the browser to *High performance* (Windows Settings →
  System → Display → Graphics) so it uses the discrete GPU. The HUD shows which GPU is in use.

## Use

- **Viewport.** Choose FREE CAMERA (orbit with the mouse) or SHOT CAMERA (plays the shot timeline). PLAY and the scrub
  bar are at the bottom. The viewport renders at a reduced size while you drag or play, then snaps back to a sharp
  frame. This doesn't affect exports.
- **Right panel.**
  - **Light:** *Summer noon* / *Golden hour* presets, sun angles, colours, cel ramp, dapples, wind.
  - **Post:** glow, god rays, depth of field, ink, grade.
  - **Scene parts:** Sky, Foliage, Grass, Ground, Dressing, Knight (pose sliders), Particles.
  - **Shots:** camera keys.
  - **Style: paper cutout:** the second look and its settings.
  - **Export** and **Presets**.
- **Presets.** *Save look* downloads every slider and the camera keys as JSON. *Load look* restores them.
- **Export.**
  1. Pick the resolution, fps, supersampling, format and start/end times.
  2. *Render video* steps the clock frame by frame and streams frames into ffmpeg. *Render still* saves a PNG at the
     playhead.
  3. Files land in `renders/`. Existing files are never overwritten, and a render can be cancelled.

Asset credits: [`CREDITS.md`](CREDITS.md).
