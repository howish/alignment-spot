import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, describe, expect, it } from 'vitest';
import {
  appRange,
  buildTrace,
  localIso,
  rangeCovering,
  solveCmd,
  whenCmd,
  type CommonOpts,
} from '../cli/commands';
import { createNodeTileLoader, decodePng } from '../cli/node-tiles';
import { createTileSampler, TILE_SIZE, type TileLoader } from '../src/dem';
import { sampleDay } from '../src/ephemeris';
import { decodeShare } from '../src/share';
import { DEFAULT_CONFIG, solveDay } from '../src/solver';
import { tzAt, zonedDayWindow } from '../src/time';

// Synthetic hills defined on world coordinates, so z12 and z10 tiles agree.
const stubLoader: TileLoader = async (z, x, y) => {
  const n = TILE_SIZE * 2 ** z;
  const grid = new Float32Array(TILE_SIZE * TILE_SIZE);
  for (let py = 0; py < TILE_SIZE; py++) {
    for (let px = 0; px < TILE_SIZE; px++) {
      const u = (x * TILE_SIZE + px) / n;
      const v = (y * TILE_SIZE + py) / n;
      grid[py * TILE_SIZE + px] = 120 + 90 * Math.sin(u * 20000) * Math.cos(v * 17000);
    }
  }
  return grid;
};

const common: CommonOpts = {
  target: { lat: 24.0, lon: 121.0 },
  height: 300,
  kind: 'sun',
  mode: 'bottom-touch',
  eye: 1.6,
  refraction: true,
  base: 'https://howish.github.io/alignment-spot/',
};
const DATE = '2026-06-21';

describe('CLI solve == app solver', () => {
  it('produces the same trace as the worker pipeline for a fixed case', async () => {
    const res = await solveCmd({ ...common, date: DATE, stepMin: 5, all: true }, createTileSampler(stubLoader));

    // The app's path, spelled out exactly as the worker used to do it.
    const dem = createTileSampler(stubLoader);
    const tz = tzAt(24, 121);
    const { startMs, endMs } = zonedDayWindow(DATE, tz);
    const structElev = (await dem(24, 121)) ?? 0;
    const samples = sampleDay('sun', new Date(startMs), new Date(endMs), 5, 24, 121, structElev, true);
    const sols = await solveDay({ ...DEFAULT_CONFIG, structure: { lat: 24, lon: 121, height: 300 } }, samples, dem);

    const ok = sols.filter((s) => s.status === 'ok');
    expect(ok.length).toBeGreaterThan(10);
    expect(res.count).toBe(ok.length);
    expect(res.trace).toEqual(buildTrace(sols, tz, true));
    res.trace.forEach((e, i) => {
      expect(e.t_ms).toBe(ok[i].t);
      expect(e.spot.lat).toBeCloseTo(ok[i].spot!.lat, 6);
      expect(e.spot.lon).toBeCloseTo(ok[i].spot!.lon, 6);
      expect(e.spot.d_m).toBeCloseTo(ok[i].spot!.d, 1);
      expect(e.spot.occluded).toBe(ok[i].spot!.occluded);
    });
    expect(res.timezone).toBe('Asia/Taipei');
    expect(res.window.start).toBe('2026-06-21T00:00:00+08:00');

    const share = decodeShare(new URL(res.share_url).hash);
    expect(share.structure).toEqual({ lat: 24, lon: 121 });
    expect(share).toMatchObject({ height: 300, kind: 'sun', date: DATE, locked: true, maxDistance: 30000 });
  });

  it('when() inverts solve(): standing on a trace spot recovers that instant', async () => {
    const dem = createTileSampler(stubLoader);
    const res = await solveCmd({ ...common, date: DATE, stepMin: 1, all: false }, dem);
    const pick = res.trace.filter((e) => !e.spot.occluded && e.spot.d_m > 3000)[0];
    expect(pick).toBeDefined();
    const w = await whenCmd(
      { ...common, at: { lat: pick.spot.lat, lon: pick.spot.lon }, from: DATE, to: DATE, limit: 5 },
      dem,
    );
    const best = w.events[0];
    expect(Math.abs(best.t_ms - pick.t_ms)).toBeLessThan(5000);
    expect(best.abs_miss_deg).toBeLessThan(0.02);
    expect(Math.abs(best.app_spot_offset_m!)).toBeLessThan(100);
    expect(best.blocked).toBe(false);
    const share = decodeShare(new URL(best.share_url).hash);
    expect(share.timeOfDayMin).toBeDefined();
    expect(share.date).toBe(DATE);
  });
});

describe('CLI output edge cases', () => {
  it('warns (and reports in JSON) when --tip-asl is below the DEM ground', async () => {
    const dem = createTileSampler(stubLoader);
    const ground = (await dem(24, 121))!;
    const { height: _h, ...rest } = common;
    const res = await solveCmd({ ...rest, tipAsl: ground - 50, date: DATE, stepMin: 60, all: false }, dem);
    expect(res.target.height_m).toBe(1);
    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/below the DEM ground.*clamped to 1 m/);
    const ok = await solveCmd({ ...rest, tipAsl: ground + 300, date: DATE, stepMin: 60, all: false }, dem);
    expect(ok.warnings).toEqual([]);
    expect(ok.target.height_m).toBeCloseTo(300, 0);
  });

  it('share links only carry search ranges the app offers', async () => {
    const dem = createTileSampler(stubLoader);
    const w = await whenCmd(
      { ...common, rangeM: 40000, at: { lat: 24.05, lon: 121.05 }, from: DATE, to: DATE, limit: 3 },
      dem,
    );
    expect(w.events.length).toBeGreaterThan(0);
    for (const e of w.events) expect(decodeShare(new URL(e.share_url).hash).maxDistance).toBe(50000);
    expect(new URL(w.events[0].share_url).hash).toContain('km=50');
    const s = await solveCmd({ ...common, rangeM: 40000, date: DATE, stepMin: 60, all: false }, dem);
    expect(new URL(s.share_url).hash).toContain('km=50');
  });

  it('rounds ranges up to the app set, 150 km at most', async () => {
    expect([10000, 30000, 30001, 99999, 100001, 150000, 400000].map(appRange)).toEqual([
      30000, 30000, 50000, 100000, 150000, 150000, 150000,
    ]);
    // a 114 km observer (Koshigaya -> Fuji) now fits the app's 150 km range
    expect(rangeCovering(114453)).toBe(150000);
    expect(rangeCovering(160000)).toBe(150000);
  });

  it('refuses a non-positive step instead of looping forever', async () => {
    const dem = createTileSampler(stubLoader);
    await expect(solveCmd({ ...common, date: DATE, stepMin: 0, all: false }, dem)).rejects.toThrow(/stepMin/);
  });
});

describe('Node tile loader', () => {
  const dir = mkdtempSync(join(tmpdir(), 'alignspot-test-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const pngFor = (elev: number): Buffer => {
    const png = new PNG({ width: TILE_SIZE, height: TILE_SIZE });
    const v = elev + 32768;
    for (let i = 0; i < TILE_SIZE * TILE_SIZE; i++) {
      png.data[i * 4] = Math.floor(v / 256);
      png.data[i * 4 + 1] = Math.floor(v) % 256;
      png.data[i * 4 + 2] = Math.round((v % 1) * 256);
      png.data[i * 4 + 3] = 255;
    }
    return PNG.sync.write(png);
  };

  it('decodes terrarium PNGs', () => {
    const grid = decodePng(pngFor(3776.5))!;
    expect(grid[0]).toBeCloseTo(3776.5, 2);
    expect(grid[grid.length - 1]).toBeCloseTo(3776.5, 2);
  });

  it('fetches once, then serves from the disk cache', async () => {
    let calls = 0;
    const fakeFetch = (async () => {
      calls++;
      return new Response(new Uint8Array(pngFor(42)));
    }) as unknown as typeof fetch;
    const stats = { fetched: 0, cached: 0, failed: 0 };
    const a = await createNodeTileLoader({ cacheDir: dir, fetchImpl: fakeFetch, stats })(12, 1, 2);
    const b = await createNodeTileLoader({ cacheDir: dir, fetchImpl: fakeFetch, stats })(12, 1, 2);
    expect(a![5]).toBeCloseTo(42);
    expect(b![5]).toBeCloseTo(42);
    expect(calls).toBe(1);
    expect(stats).toEqual({ fetched: 1, cached: 1, failed: 0 });
  });

  it('still uses a downloaded tile when the cache cannot be written, warning once', async () => {
    const blocker = join(dir, 'blocker');
    writeFileSync(blocker, 'not a dir'); // mkdir under a file fails
    const fakeFetch = (async () => new Response(new Uint8Array(pngFor(77)))) as unknown as typeof fetch;
    const stats = { fetched: 0, cached: 0, failed: 0, cacheWriteFailed: 0 };
    const errors: string[] = [];
    const load = createNodeTileLoader({
      cacheDir: join(blocker, 'cache'),
      fetchImpl: fakeFetch,
      stats,
      onCacheWriteError: (e) => errors.push(e.message),
    });
    const a = await load(12, 3, 4);
    const b = await load(12, 3, 5);
    expect(a![0]).toBeCloseTo(77);
    expect(b![0]).toBeCloseTo(77);
    expect(stats).toMatchObject({ fetched: 2, failed: 0, cacheWriteFailed: 2 });
    expect(errors).toHaveLength(1);
  });

  it('returns null on a failed fetch', async () => {
    const fail = (async () => new Response('nope', { status: 404 })) as unknown as typeof fetch;
    expect(await createNodeTileLoader({ cacheDir: dir, fetchImpl: fail })(12, 9, 9)).toBeNull();
  });
});

describe('localIso', () => {
  it('formats with the zone offset', () => {
    expect(localIso(Date.UTC(2027, 0, 2, 7, 27, 9), 'Asia/Tokyo')).toBe('2027-01-02T16:27:09+09:00');
    expect(localIso(Date.UTC(2026, 6, 1, 12), 'America/New_York')).toBe('2026-07-01T08:00:00-04:00');
  });
});
