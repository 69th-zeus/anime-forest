// assets-src/polyhaven/<id>/<id>.gltf -> public/assets/ph/<id>.glb (webp textures, blended cards -> alpha test).
// Ground/bark textures are copied as-is to public/assets/tex/.
// Usage: node scripts/build-assets.mjs [--force]
import { NodeIO, Logger } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { prune, dedup, textureCompress, weld, simplify, weldPrimitive, simplifyPrimitive } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
import { mkdir, readdir, stat, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const SRC = 'assets-src/polyhaven', OUT = 'public/assets/ph', TEX = 'public/assets/tex';
const FORCE = process.argv.includes('--force');
const ONLY = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',');
// photoscanned props are 5-50k tris each and get instanced by the hundred; under a flat cel ramp the lost detail is invisible.
// ratio = target share of vertices, error = max deviation as a fraction of the mesh radius
const SIMPLIFY = {
  dandelion_01: [0.1, 0.02], celandine_01: [0.15, 0.02], periwinkle_plant: [0.15, 0.02], moss_01: [0.3, 0.02],
  stone_01: [0.04, 0.02], boulder_01: [0.08, 0.01], rock_moss_set_01: [0.12, 0.01], tree_stump_01: [0.15, 0.01],
  shrub_02: [0.2, 0.02], shrub_03: [0.25, 0.02], shrub_04: [0.2, 0.02], fern_02: [0.35, 0.02], grass_medium_02: [0.4, 0.02],
  dry_branches_medium_01: [0.25, 0.01],
};
// trees: only the twig meshes (material *_branches, 0.3-0.65 M tris each, mostly hidden inside the painted crowns)
const BRANCHES = { island_tree_01: 0.35, island_tree_02: 0.12, island_tree_03: 0.1, tree_small_02: 0.2 };
await MeshoptSimplifier.ready;
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions(ALL_EXTENSIONS);
await mkdir(OUT, { recursive: true });
await mkdir(TEX, { recursive: true });

for (const id of await readdir(SRC)) {
  const gltf = join(SRC, id, `${id}.gltf`);
  if (existsSync(gltf)) {
    const out = join(OUT, `${id}.glb`);
    if (ONLY ? !ONLY.includes(id) : !FORCE && existsSync(out)) continue;
    const doc = await io.read(gltf);
    for (const m of doc.getRoot().listMaterials()) if (m.getAlphaMode() === 'BLEND') m.setAlphaMode('MASK').setAlphaCutoff(0.5);
    const big = id.startsWith('island_tree_01') || id.startsWith('root_cluster');
    const simp = SIMPLIFY[id] ? [weld(), simplify({ simplifier: MeshoptSimplifier, ratio: SIMPLIFY[id][0], error: SIMPLIFY[id][1] })] : [];
    if (BRANCHES[id]) {
      for (const mesh of doc.getRoot().listMeshes()) for (const prim of mesh.listPrimitives()) {
        if (!prim.getMaterial()?.getName().includes('branches')) continue;
        weldPrimitive(prim, {});
        simplifyPrimitive(prim, { simplifier: MeshoptSimplifier, ratio: BRANCHES[id], error: 0.004 });
      }
    }
    await doc.transform(prune(), dedup(), ...simp, textureCompress({ encoder: sharp, targetFormat: 'webp', resize: big ? [2048, 2048] : [1024, 1024] }));
    await io.write(out, doc);
    console.log(`${((await stat(out)).size / 1e6).toFixed(1).padStart(6)} MB  ${out}`);
  } else {
    for (const f of await readdir(join(SRC, id))) if (f.endsWith('.jpg')) await copyFile(join(SRC, id, f), join(TEX, f));
    console.log(`        tex  ${id}`);
  }
}
