// Downloads the CC0 Poly Haven sources into assets-src/polyhaven/ (gitignored). Re-running skips existing files.
// Usage: node scripts/fetch-assets.mjs
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const OUT = 'assets-src/polyhaven';
// id -> texture resolution of the glTF variant
const MODELS = {
  island_tree_01: '2k', island_tree_02: '1k', island_tree_03: '1k', tree_small_02: '1k',
  root_cluster_01: '2k', root_cluster_02: '2k',
  shrub_01: '1k', shrub_02: '1k', shrub_03: '1k', shrub_04: '1k',
  dandelion_01: '1k', celandine_01: '1k', periwinkle_plant: '1k',
  grass_medium_02: '1k', nettle_plant: '1k', weed_plant_02: '1k', fern_02: '1k',
  moss_01: '1k', boulder_01: '1k', stone_01: '1k', rock_moss_set_01: '1k', dry_branches_medium_01: '1k', tree_stump_01: '1k',
};
const TEXTURES = { forest_ground_04: '2k', grass_path_2: '2k', japanese_camphor_bark: '2k', mossy_rock: '1k', leafy_grass: '2k' };

let bytes = 0;
async function get(url, path) {
  try { await stat(path); return; } catch { /* not there yet */ }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  const buf = Buffer.from(await r.arrayBuffer());
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, buf);
  bytes += buf.length;
  console.log(`${(buf.length / 1e6).toFixed(2).padStart(7)} MB  ${path}`);
}
const api = async (id) => {
  const r = await fetch(`https://api.polyhaven.com/files/${id}`);
  if (!r.ok) throw new Error(`${r.status} files/${id}`);
  return r.json();
};

await Promise.all(Object.entries(MODELS).map(async ([id, res]) => {
  const f = await api(id);
  const g = (f.gltf[res] ?? f.gltf['1k']).gltf;
  const dir = join(OUT, id);
  await get(g.url, join(dir, `${id}.gltf`));
  for (const [rel, inc] of Object.entries(g.include)) await get(inc.url, join(dir, rel));
}));
await Promise.all(Object.entries(TEXTURES).map(async ([id, res]) => {
  const f = await api(id);
  for (const key of ['Diffuse', 'nor_gl', 'arm', 'Rough', 'AO']) {
    const m = f[key]?.[res]?.jpg;
    if (m) await get(m.url, join(OUT, id, `${id}_${key.toLowerCase()}_${res}.jpg`));
  }
}));
console.log(`done, ${(bytes / 1e6).toFixed(1)} MB downloaded`);
