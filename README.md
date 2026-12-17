# Alignment Spot

Find **where to stand** so the sun or moon visually aligns with a landmark —
a tower, a torii, a summit — for that perfect photo. Inverse of the usual
sun-position apps: you pick the *target*, the app gives you the *spot*.

- Tap the map to place the target, enter its height.
- Pick ☀️ / 🌙, a date, and scrub the time slider.
- The map shows the **align spot** for that instant, the day's **band** (how
  the spot sweeps as time passes), and grays out stretches where terrain
  blocks the sightline.
- Alignment modes: disk bottom touching the tip (diamond-Fuji style, default)
  or disk centered on the tip.

## Tech

Static PWA — no backend, no API keys.

| Piece | Choice |
|---|---|
| Map | MapLibre GL JS + [OpenFreeMap](https://openfreemap.org) |
| Ephemeris | [astronomy-engine](https://github.com/cosinekitty/astronomy) |
| Elevation | AWS Terrain Tiles (terrarium), decoded in-browser |
| Build / tests | Vite + TypeScript + vitest |

Solver details in [docs/specs/2026-06-10-alignment-spot-design.md](docs/specs/2026-06-10-alignment-spot-design.md).

## Dev

```bash
npm install
npm run dev      # local dev server
npm test         # vitest
npm run build    # typecheck + production build to dist/
```

## Share links

The address bar always holds the current view as a hash
(`#t=LAT,LON&h=…&b=sun&d=YYYY-MM-DD&tm=HH:MM&…`, codec in `src/share.ts`);
the 🔗 pill shares or copies it. Opening a link applies it for that session
without overwriting your saved state until you interact.

## Agent CLI

`bin/alignspot` runs the app's own solver in Node (`cli/`, via `tsx`; DEM
tiles cached in `~/.cache/alignspot/`):

```bash
bin/alignspot solve --target 35.6586,139.7454 --height 333 --date 2026-12-20 --text
bin/alignspot when  --target 35.3606,138.7274 --tip-asl 3776 --at 35.8752,139.8240 --from 2026-12-26 --to 2027-01-04 --text
```

Every result includes a `share_url`. Agent docs: `skill/SKILL.md` (symlink
the `skill/` dir as `~/.claude/skills/alignspot`).

Model note: the body is sampled once per instant at the target, then
converted into each candidate observer's horizon frame: its geometric
altitude drops by the target–observer central angle (≈0.009° per km) and is
refracted at that altitude. Validated against published Diamond Fuji
predictions (Skytree, Bunkyo Civic Center) in `tests/frame.test.ts`.

Deployed to GitHub Pages via `.github/workflows/deploy.yml` on push to `main`.
