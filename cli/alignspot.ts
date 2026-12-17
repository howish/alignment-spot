// alignspot — agent-facing CLI over the Alignment Spot app's own solver.
// Usage: alignspot <solve|when> [options]   (run with --help)

import { createTileSampler } from '../src/dem';
import { parseCli } from './args';
import { DEFAULT_BASE, solveCmd, solveText, whenCmd, whenText } from './commands';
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

async function main(argv: string[]): Promise<void> {
  const parsed = parseCli(argv);
  if (parsed.cmd === 'help') {
    console.log(HELP);
    process.exit(parsed.exitCode);
  }

  const stats = { fetched: 0, cached: 0, failed: 0, cacheWriteFailed: 0 };
  const dem = createTileSampler(
    createNodeTileLoader({
      cacheDir: parsed.cacheDir,
      stats,
      onCacheWriteError: (e) => console.error(`warning: DEM tile cache not writable (${e.message}); continuing uncached`),
    }),
  );

  let out: string;
  let warnings: string[];
  if (parsed.cmd === 'solve') {
    const res = await solveCmd(parsed.opts, dem);
    warnings = res.warnings;
    out = parsed.text ? solveText(res) : JSON.stringify({ ...res, dem_tiles: stats }, null, 2);
  } else {
    const res = await whenCmd(parsed.opts, dem);
    warnings = res.warnings;
    out = parsed.text ? whenText(res) : JSON.stringify({ ...res, dem_tiles: stats }, null, 2);
  }
  for (const w of warnings) console.error(`warning: ${w}`);
  if (stats.failed) console.error(`warning: ${stats.failed} DEM tile(s) failed to load; flat terrain assumed there`);
  console.log(out);
}

main(process.argv.slice(2)).catch((e: Error) => {
  console.error(`alignspot: ${e.message}`);
  process.exit(1);
});
