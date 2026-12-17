// Node tile loader for the CLI: fetches the same AWS terrarium PNGs the app
// uses, decodes them with pngjs, and keeps raw PNGs in an on-disk cache.
// The cache is best-effort: a cache that can't be written never costs a tile.

import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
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

export interface TileStats {
  fetched: number;
  cached: number;
  failed: number;
  cacheWriteFailed?: number;
}

export interface NodeTileLoaderOptions {
  cacheDir?: string;
  fetchImpl?: typeof fetch;
  /** counters, updated in place */
  stats?: TileStats;
  /** called once (first failure) when the cache can't be written */
  onCacheWriteError?: (e: Error) => void;
}

export function createNodeTileLoader(opts: NodeTileLoaderOptions = {}): TileLoader {
  const cacheDir = opts.cacheDir ?? defaultCacheDir();
  const fetchImpl = opts.fetchImpl ?? fetch;
  const stats = opts.stats;
  let warned = false;

  async function writeCache(file: string, buf: Buffer): Promise<void> {
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
    try {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(tmp, buf);
      await rename(tmp, file);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      if (stats) stats.cacheWriteFailed = (stats.cacheWriteFailed ?? 0) + 1;
      if (!warned) {
        warned = true;
        opts.onCacheWriteError?.(e as Error);
      }
    }
  }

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

    let buf: Buffer;
    let grid: Float32Array | null;
    try {
      const res = await fetchImpl(TILE_URL(z, x, y));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
      grid = decodePng(buf);
      if (!grid) throw new Error('bad tile size');
    } catch {
      if (stats) stats.failed++;
      return null;
    }
    if (stats) stats.fetched++;
    await writeCache(file, buf); // never throws; a good tile is used either way
    return grid;
  };
}
