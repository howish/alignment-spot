// alignspot — agent-facing CLI over the Alignment Spot app's own solver.
// Usage: alignspot <solve|when> [options]   (run with --help)

import { parseArgs } from 'node:util';
import { createTileSampler } from '../src/dem';
import type { LatLon } from '../src/geo';
import { isoDateInTz, shiftIsoDate, tzAt } from '../src/time';
import { DEFAULT_BASE, solveCmd, solveText, whenCmd, whenText, type CommonOpts } from './commands';
import { createNodeTileLoader, defaultCacheDir } from './node-tiles';

const HELP = `alignspot — Alignment Spot solver CLI (same code as the app)

  alignspot solve --target LAT,LON (--height M | --tip-asl M) [--date YYYY-MM-DD]
                  [--time HH:MM] [--step MIN] [--all]
  alignspot when  --target LAT,LON (--height M | --tip-asl M) --at LAT,LON
                  [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--limit N]

common:
  --body sun|moon        (default sun)
  --mode bottom|center   bottom = disk bottom touches the tip (diamond-Fuji, default)
  --eye M                observer eye height above ground (default 1.6)
  --no-refraction        disable refraction (ephemeris + terrestrial)
  --range KM             solver search range (default 30 for solve, auto for when)
  --text                 human summary instead of JSON
  --base URL             share-link base (default ${DEFAULT_BASE})
  --cache-dir DIR        DEM tile cache (default ${defaultCacheDir()})

--height is meters above the DEM ground at the target (the app's height bar).
--tip-asl is the tip's absolute elevation; height = tip-asl − DEM ground
(use it for summits: the DEM already contains the mountain).
Dates/times are in the target's local timezone.`;

function latLon(v: string | undefined, name: string): LatLon {
  const parts = (v ?? '').split(',').map(Number);
  if (parts.length !== 2 || parts.some((x) => !Number.isFinite(x)) || Math.abs(parts[0]) > 90 || Math.abs(parts[1]) > 180) {
    throw new Error(`--${name} must be LAT,LON`);
  }
  return { lat: parts[0], lon: parts[1] };
}

function number(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
}

function isoDate(v: string, name: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`--${name} must be YYYY-MM-DD`);
  return v;
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      target: { type: 'string' },
      height: { type: 'string' },
      'tip-asl': { type: 'string' },
      body: { type: 'string', default: 'sun' },
      mode: { type: 'string', default: 'bottom' },
      eye: { type: 'string', default: '1.6' },
      'no-refraction': { type: 'boolean', default: false },
      range: { type: 'string' },
      date: { type: 'string' },
      time: { type: 'string' },
      step: { type: 'string', default: '1' },
      all: { type: 'boolean', default: false },
      at: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      limit: { type: 'string', default: '10' },
      text: { type: 'boolean', default: false },
      base: { type: 'string', default: process.env.ALIGNSPOT_BASE || DEFAULT_BASE },
      'cache-dir': { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const cmd = positionals[0];
  if (values.help || (cmd !== 'solve' && cmd !== 'when')) {
    console.log(HELP);
    process.exit(values.help ? 0 : 2);
  }

  const target = latLon(values.target, 'target');
  if (values.body !== 'sun' && values.body !== 'moon') throw new Error('--body must be sun or moon');
  if (values.mode !== 'bottom' && values.mode !== 'center') throw new Error('--mode must be bottom or center');
  const height = number(values.height, 'height');
  const tipAsl = number(values['tip-asl'], 'tip-asl');
  if (height === undefined && tipAsl === undefined) throw new Error('need --height or --tip-asl');
  if (height !== undefined && height <= 0) throw new Error('--height must be > 0');
  const rangeKm = number(values.range, 'range');
  const common: CommonOpts = {
    target,
    height,
    tipAsl,
    kind: values.body,
    mode: values.mode === 'center' ? 'center' : 'bottom-touch',
    eye: number(values.eye, 'eye')!,
    refraction: !values['no-refraction'],
    rangeM: rangeKm !== undefined ? rangeKm * 1000 : undefined,
    base: values.base!,
  };

  const stats = { fetched: 0, cached: 0, failed: 0 };
  const dem = createTileSampler(createNodeTileLoader({ cacheDir: values['cache-dir'], stats }));
  const tz = tzAt(target.lat, target.lon);
  const today = isoDateInTz(Date.now(), tz);

  let out: string;
  if (cmd === 'solve') {
    if (values.time && !/^\d{1,2}:\d{2}$/.test(values.time)) throw new Error('--time must be HH:MM');
    const res = await solveCmd(
      {
        ...common,
        date: values.date ? isoDate(values.date, 'date') : today,
        time: values.time,
        stepMin: number(values.step, 'step')!,
        all: values.all!,
      },
      dem,
    );
    out = values.text ? solveText(res) : JSON.stringify({ ...res, dem_tiles: stats }, null, 2);
  } else {
    const from = values.from ? isoDate(values.from, 'from') : today;
    const to = values.to ? isoDate(values.to, 'to') : shiftIsoDate(from, 30);
    if (to < from) throw new Error('--to is before --from');
    const res = await whenCmd(
      { ...common, at: latLon(values.at, 'at'), from, to, limit: number(values.limit, 'limit')! },
      dem,
    );
    out = values.text ? whenText(res) : JSON.stringify({ ...res, dem_tiles: stats }, null, 2);
  }
  if (stats.failed) console.error(`warning: ${stats.failed} DEM tile(s) failed to load; flat terrain assumed there`);
  console.log(out);
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(`alignspot: ${e.message}`);
  process.exit(1);
});
