// Node tile loader for the CLI: fetches the same AWS terrarium PNGs the app
// uses, decodes them with pngjs, and keeps raw PNGs in an on-disk cache.

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { decodeTerrarium, TILE_SIZE, TILE_URL, type TileLoader } from '../src/dem';

export function defaultCacheDir(): string {
  const base = process.env.XDG_CACHE_HOME || join(homedir(), '.cache');
  return join(base, 'alignspot', 'terrarium');
}

export function decodePng(buf: Buffer): Float32Array | null {
  const png = PNG.sync.read(buf); // always expands to 8-bit RGBA
  if (png.width !== TILE_SIZE || png.height !== TILE_SIZE) return null;
  return decodeTerrarium(png.data);
}

export interface NodeTileLoaderOptions {
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  /** set by the loader: count of tiles that failed to load */
  stats?: { fetched: number; cached: number; failed: number };
}

export function createNodeTileLoader(opts: NodeTileLoaderOptions = {}): TileLoader {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const stats = opts.stats;
  return async (z, x, y) => {
    const file = join(cacheDir, String(z), String(x), `${y}.png`);
    try {
      const grid = decodePng(await readFile(file));
      if (grid) {
        if (stats) stats.cached++;
        return grid;
      }
    } catch {
      // not cached (or corrupt) — fetch below
    }
    try {
      const res = await fetchImpl(TILE_URL(z, x, y));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const grid = decodePng(buf);
      if (!grid) throw new Error('bad tile size');
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, buf);
      await rename(tmp, file);
      if (stats) stats.fetched++;
      return grid;
    } catch {
      if (stats) stats.failed++;
      return null;
    }
  };
}
