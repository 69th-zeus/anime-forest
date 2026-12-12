# Anime Forest — "The Forgotten Knight" — Plan

> **Revised after the first look-dev pass:** the Kuwahara, RCAS, paper grain, chromatic aberration and texture mip-blur steps below were removed (they read as smudged). The chain is now crisp cel: scene (4x MSAA) → god rays → selective bloom → optional DoF → tone map → thin ink → grade → vignette → SMAA. See `src/post/pipeline.ts`.

*Drafted 2026-12-07. Nothing is built yet; this is the plan for your approval.*

## 1. Goal

A look-dev and render tool, not a game:

- A **720p live viewport** with a side panel. You tweak the look, light, wind, camera and shots there.
- **Real offline export** to **1080p / 1440p / 4K**: frame-by-frame deterministic rendering, piped straight into ffmpeg. No screen recording.
- One scene: a **sunlit forest clearing**. The Forgotten Knight rests in the dappled shade of a big broadleaf tree, in the new-age anime look of the references (Makoto Shinkai / CoMix Wave background style).

## 2. Style decode (what makes the references look like that)

| What you see in the refs | How we fake it |
|---|---|
| **Foliage as hard-edged 2–3 tone clumps** (vending machine, train, video trees) | The "Ghibli tree" trick: leaf cards get their normals replaced by **cluster-sphere normals**, so a whole clump shades like one ball. Then a **stepped light ramp** with a soft edge, and alpha edges broken by world-space noise so the clumps have brushy silhouettes. |
| **Dappled sunlight (komorebi)** on ground, walls, bike | Real shadow map from the alpha-tested leaves (4K–8K map, sharp PCF). On top, a **moving gobo**: a projected noise cookie from the sun, animated by the wind, so the dapples drift. |
| **Saturated cobalt sky + painted cumulus** | Procedural sky dome: cobalt-to-cyan gradient. Clouds are layered fbm with a **hard lit top, lavender underside and warm rim**, plus thin cirrus streaks and a slow drift. Fully procedural, so it animates and works at any resolution. |
| **Glowing / almost emissive look** | Strong HDR bloom with a low threshold. **Halation** (a warm red-orange bleed around bright edges). A **sun-facing rim light** in the material, like the orange rim on the train. Screen-space **god rays** from the sun. |
| **Shadows are coloured, never grey** | The cel ramp mixes into a **saturated cool shadow colour** (blue-violet / teal) instead of darkening. Sky-colour ambient fill. |
| **Flat, painted texture detail** | Asset textures get mip-biased and value-posterised in the material. Then a **light Kuwahara** pass (radius ~3 at 720p, much lighter than the old project) turns the remaining detail into paint patches. |
| **Thin ink lines** (on the video's architecture) | The depth/normal outline pass from the old project, retuned to **dark, hue-tinted lines** (not cream). Lines go on the knight, roots and rocks; foliage and grass opt out. |
| **Bright grass with yellow-green tips** and wind streaks | Instanced chunky blades. Root-to-tip gradient, a sun-side highlight, and **gust bands that sweep across** (bright waves running through the meadow). |
| **Life in the air** | Yellow **butterflies** (procedural flapping quads), glowing dust motes and pollen, a few falling leaves. |
| **Cinematic camera** | Low angles looking up, slow dolly and push-ins, **depth of field** with a rack focus, a light lens vignette and grain. |

## 3. What gets reused from `D:\ML\2.5D Animation`

Copied (not linked), then adapted:

| File | Use |
|---|---|
| `src/painterly/kuwahara.ts` | Anisotropic Kuwahara, as is. Radius becomes resolution-scaled (see §6). |
| `src/painterly/finish.ts` | `outlines()`, `grade()`, `paper()`, `vnoise()`. Retuned colours; `time` swapped for the render clock. |
| `src/painterly/pipeline.ts` | MRT scene pass layout (colour, normal, mask). The chain is rebuilt for the anime look (§5). |
| `src/painterly/noise.ts`, `material.ts` | Brush-noise helpers for the new toon material. |
| `src/world/grass.ts`, `wind.ts` | Starting point for the grass blades and the shared wind field. |
| `src/game/retarget.ts` + Mesh2Motion clips | To drive the knight's bones into a resting pose. |
| `scripts/build-assets.mjs` (knight step), `scripts/fetch-assets.mjs` | glTF-transform cleanup and the Poly Haven fetcher. |
| Stack | three.js **0.187.0** WebGPU + TSL, Vite, TypeScript. Same rules as the old `CLAUDE.md`: no EffectComposer / ShaderMaterial / onBeforeCompile. |

Not reused: physics, combat, enemies, world streaming, audio. None of them are needed for rendered shots.

## 4. Scene layout

- **Hero tree**: a large broadleaf (Poly Haven `island_tree_01`). The bark stays as a mesh. The leaves are converted to anime clumps: leaf cards are k-means clustered into ~40–80 clumps, and each clump gets sphere normals.
- **The knight**: posed by bones, **reclined against the roots** on the shaded side of the trunk, head bowed, sword across his lap or planted beside him, shield leaning on the roots. Root clusters, moss and periwinkle grow around him, standing in for the model's rose dressing (that dressing is unskinned and only fits his standing bind pose). His emissive visor glow stays as a small accent.
- **Clearing**: rolling ground. A meadow in full sun runs toward the camera, with dense grass, dandelions and celandine. Shrubs and ferns sit at the tree line, with 2–3 background trees behind, using the same conversion.
- **Sky**: cumulus towers behind the canopy, visible through the gaps.
- **Lighting presets**: *Summer noon* (cobalt sky, white sun, teal shadows) and *Golden hour* (orange sun, long dapples, purple shadows, like refs 1 and 4).

## 5. Render pipeline (in order)

1. **Scene pass (MRT)**: colour, view normal, depth, mask (r = bloom boost, g = no-ink, b = no-paint).
   - Materials: one `AnimeMaterial` (TSL `MeshStandardNodeMaterial`, fully custom `colorNode`):
     - posterised albedo
     - cel ramp with soft edge and coloured shadow
     - shadow map multiplied with the gobo
     - sun rim and sky ambient
     - aerial perspective toward the sky colour
   - Foliage material: the same, plus cluster normals, translucency (back-lit leaves glow yellow-green) and noisy alpha edges.
2. **Bloom** (low threshold) + **halation**. Painted things go before Kuwahara, as in the old project.
3. **God rays** (radial blur from the sun's screen position, masked by sky and depth).
4. **Kuwahara** (anisotropic, light), then RCAS sharpen.
5. **Outlines**: dark hue-tinted ink, with a stepped wobble that can be turned off.
6. **Depth of field** (r187 TSL `dof` node, if it is in `node_modules`; otherwise a custom gather blur).
7. **Grade**: saturation, contrast, split-tone (cool shadows, warm highlights), optional `.cube` LUT, then chromatic aberration, vignette, grain and an optional lens flare / sun glint.

## 6. Front-end and export

- **Viewport**: fixed **1280×720** canvas, styled like your first reference (serif title, mono labels, pill buttons).
  - Side panel (lil-gui, which ships with three): Look, Light, Sky, Foliage, Grass, Particles, Post, Camera, Export.
  - **Presets**: save and load every slider as JSON.
- **Timeline**: shots defined as camera keyframes (position, target, focal length, focus distance), with a scrub bar, play/pause and an "edit camera here" orbit mode.
- **Determinism**: every moving thing (wind, clouds, gobo, particles, grain, camera) reads one **render-clock uniform**, never wall time. Frame N always looks the same.
- **Resolution independence**: every pixel-sized parameter (Kuwahara radius, outline thickness, bloom radius, grain size, CA) is multiplied by `outputHeight / 720`. The 4K export then matches the 720p preview, only sharper.
- **Export** (a Vite dev-server plugin plus the ffmpeg you already have):
  1. The browser resizes the renderer to the target size (1920×1080 / 2560×1440 / 3840×2160), optionally at **2× supersample**.
  2. It steps the clock frame by frame at 24, 30 or 60 fps and renders.
  3. It reads the pixels back from a render target and POSTs the raw RGBA to `localhost`.
  4. Node streams them into `ffmpeg` stdin.
  - **Formats**: ProRes 4444 `.mov` (for editing), H.264/H.265 CRF 10 `.mp4`, a PNG sequence, or a single **4K still**.
  - Expected speed on the RTX 3050: roughly 0.5–3 s per 4K frame. A 10 s shot at 24 fps comes to about 2–10 min.

## 7. Milestones

| # | Deliverable | Check |
|---|---|---|
| M0 | Scaffold: Vite + three 0.187, copied painterly modules, asset fetch/build scripts, an export round-trip with a test cube to 4K mp4 | The 4K file plays in VLC |
| M1 | Look-dev still: ground, sky, hero tree (anime foliage), posed knight, sun with dappled shadows | A still next to refs 4 and 6 |
| M2 | Dressing: grass, flowers, roots, shrubs, background trees, butterflies, motes, leaves | Still + 5 s clip |
| M3 | Post: bloom, halation, god rays, Kuwahara, ink, DoF, grade, both light presets, preset save/load | A/B against the refs |
| M4 | Shot timeline (3–4 shots: wide low-angle establishing → push-in through the meadow → close on the helmet with a butterfly → rack focus to the canopy), 1080p and 4K export | Final 4K render |
| M5 | Polish pass driven by your notes | — |

## 8. Risks

| Risk | Mitigation |
|---|---|
| A photo-real Poly Haven tree may still read as "realistic" after conversion | The cluster-normal conversion does most of the work. Fallback: a procedural canopy (blobs of leaf cards on the branch tips), which is exactly how the anime-tree technique is usually built. |
| The knight's rig fights a reclined pose (hips and cloak intersect the ground) | Pose it in a GUI with per-bone sliders and save the pose as JSON; the cloak is alpha-tested, so small clipping hides under grass. |
| 4K on 4 GB VRAM with a 3.7M-tri tree + 8K shadow map + MRT | No real-time target, so frames can take longer. Supersample is optional. Shadow map falls back to 4K if allocation fails. |
| Reading pixels back from the WebGPU `RenderPipeline` output | Render the pipeline into a `RenderTarget`, then `readRenderTargetPixelsAsync`. Fallback: `createImageBitmap(canvas)` right after `renderAsync`. Proven in M0, before any look work. |

## 9. Assets

### I download these (scripted, Poly Haven API, CC0, no login)

| Asset | Role |
|---|---|
| `island_tree_01` | Hero tree (converted to anime foliage) |
| `island_tree_02`, `island_tree_03`, `tree_small_02` | Background tree line |
| `root_cluster_01`, `root_cluster_02` | Roots around the trunk where the knight lies |
| `shrub_01` … `shrub_04` | Tree-line bushes |
| `dandelion_01`, `celandine_01` | Yellow meadow flowers (the refs' yellow accents) |
| `periwinkle_plant` | Blue flowers around the knight |
| `grass_medium_02`, `nettle_plant`, `weed_plant_02` | Ground-cover variety next to the procedural grass |
| `moss_01` | Moss on roots and armour |
| `boulder_01`, `stone_01` | Rocks |
| `dry_branches_medium_01` | Twigs |
| Textures: `forest_ground_04`, `grass_path_2`, `japanese_camphor_bark`, `mossy_rock` (2K) | Ground, path, bark, rocks |

### Reused from `D:\ML\2.5D Animation\assets-src` (copied, nothing to download)

| Asset | Licence |
|---|---|
| The Forgotten Knight (dark_igorek) | CC-BY 4.0, credit in `CREDITS.md` |
| Arming sword (moonbrand), medieval shield, mossy old tree log | As listed in the old `CREDITS.md` |
| Poly Haven `fern_02`, `rock_moss_set_01/02`, `tree_stump_01`, `leafy_grass` texture | CC0 |
| Fly agaric, gentian, lungwort, male fern | As listed in the old `CREDITS.md` |
| Mesh2Motion `rest-pose` / `death-*` clips (pose starting points) | CC0 |

### Procedural (no asset)

Sky and clouds, anime foliage clumps, grass blades, butterflies, dust motes, petals and falling leaves, the dapple gobo, god rays, paper and grain.

### You need to download

**Nothing is required.** Optional extras, only if you want them later:

- A **colour-grading LUT** (`.cube`) you like. The grade works without one.
- **Ambient audio** (birds, cicadas, wind) for the final video. Export is picture-only unless you ask.
