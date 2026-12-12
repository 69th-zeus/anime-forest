# Anime Forest — project rules

- Look-dev + offline render tool, not a game. Plan in `PLAN.md`.
- three.js is pinned to **0.187.0** with **WebGPURenderer + TSL**. Import from `three/webgpu`, `three/tsl`, `three/addons/...`.
- Only use APIs that exist in `node_modules/three`. Before using a TSL function or addon, grep `node_modules/three/src/nodes` or `node_modules/three/examples/jsm/tsl` for it and check its signature.
- Never use `EffectComposer`, `ShaderMaterial`, `RawShaderMaterial`, `onBeforeCompile`, or `PostProcessing` (it is `RenderPipeline` in r187).
- **Determinism**: anything that moves reads `uTime` (src/core/clock.ts) or the `t` passed to `Part.update`. No `Math.random()`, `Date`, `performance.now()` or TSL `time` at runtime. Seeded `rng()` from src/core/layout.ts at build time is fine.
- **Resolution independence**: pixel-sized post params are multiplied by `uRes` (output height / 720).
- Every surface uses the anime lighting in `src/look/anime-material.ts` (`animeMaterial`, `animeFromLoaded`, `animeify`). Global look uniforms live in `L` (src/look/light.ts). Wind: `windSway` / `gust` (src/look/wind.ts).
- Scene layout constants and ground height: `src/core/layout.ts` (`TREE`, `KNIGHT`, `height()`, `heightNode()`, `rng()`).
- Scene modules export `build(ctx: Ctx): Promise<Part>` (src/core/types.ts) and add their own lil-gui folder to `ctx.gui`.
- Crisp cel look only: no Kuwahara, paint filters, paper grain, chromatic aberration or texture blur (the user rejected them as smudged).
- MRT conventions: `mask.r` = extra bloom, `mask.g` = unused, `mask.b` = no ink; `normal.a = 0` = never ink.
- Performance is not a goal (frames are rendered offline), but the GPU has 4 GB VRAM.
- `npx tsc --noEmit` must pass. Dev server: `npx vite` on port 5180. Exports land in `renders/`.
