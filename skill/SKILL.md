---
name: alignspot
description: Compute sun/moon alignment spots and dates with the Alignment Spot app's own solver (same ephemeris, DEM terrain, curvature/refraction and occlusion code as https://howish.github.io/alignment-spot/), and return share links that open the app on the exact view. Use when (1) asked where to stand for a Diamond-Fuji-style shot (sun/moon on a tower, torii or summit), (2) asked when the sun/moon lines up with a landmark from a given spot, (3) the user wants an Alignment Spot link to open on their phone, (4) keywords 'alignspot', 'alignment spot', 'ダイヤモンド富士', 'パール富士', '對齊點'. NOT for generic sunrise/sunset times.
---

# alignspot

Agent CLI over the Alignment Spot app's solver. Answers match the app because
it imports the app's modules; DEM tiles are the same AWS terrarium tiles,
cached in `~/.cache/alignspot/` (first run fetches over the network).

```bash
~/.claude/skills/alignspot/bin/alignspot <solve|when> [options]   # --help for all flags
```

Requires `npm install` once in the repo the skill points to (the wrapper says
so if missing). Output is JSON; add `--text` for a short human summary.

## Height semantics (read this first)

- `--height M` = meters above the DEM ground at the target (the app's height
  bar). Right for towers/torii: `--height 333` for Tokyo Tower.
- `--tip-asl M` = absolute tip elevation; the CLI sets height = tip − DEM
  ground (min 1 m). Use it for summits — the DEM already contains the
  mountain, so `--height 3776` on Mt Fuji would put the tip at ~7.5 km.
- Output `target` echoes `ground_elev_m`, `height_m`, `tip_asl_m`; share links
  carry `height_m`. A `--tip-asl` at or below the DEM ground is clamped to
  1 m and reported in the JSON `warnings` array (and on stderr) — check it.

## Commands

**solve** — the app's curve for one local day: every aligned instant with
the observer spot.

```bash
alignspot solve --target 35.6586,139.7454 --height 333 --date 2026-12-20 [--time 15:00] [--body moon] [--range 50]
```

`trace[]`: `time` (local ISO with offset), `az`, `alt`, `semidia`, `spot`
{lat, lon, d_m, occluded, body_alt}. Frames: `az`/`alt` are the body as seen
AT THE TARGET (refracted); `spot.body_alt` is the disk centre as seen from
that spot (observer frame, ≈ `alt` − 0.009°/km, refracted there) — quote
`spot.body_alt` to a photographer. `--time HH:MM` fills `selected` (nearest instant)
and puts that time in the share link. `--all` adds every crossing per instant
(hilly terrain). `--step MIN` coarsens sampling (default 1, like the app).

**when** — from a fixed observer, which instants line the body up with the
target, best first.

```bash
alignspot when --target 35.3606,138.7274 --tip-asl 3776 --at 35.8752,139.8240 --from 2026-12-26 --to 2027-01-04 [--body moon] [--limit 10]
```

Each event: `time`, `miss_deg` (disk reference − tip apparent altitude at the
instant the body's azimuth crosses the line; + = body too high, observer
should move closer), `disk_touches_tip`, `blocked` (terrain hides the tip),
`app_spot_offset_m` (where the app puts the exact spot along the same ray,
relative to the observer; + = farther from the target), `share_url`.
`body_alt` is the disk centre seen from the observer. `observer` gives
distance, `bearing_to_target` (compass direction to aim from the observer),
tip apparent altitude, and `required_body_az` (the body's azimuth measured
at the target — differs from `bearing_to_target` by meridian convergence,
~0.6° at 114 km; don't mix them).
Default range: today .. +30 days in the target's timezone.

Common flags: `--mode bottom|center` (default bottom = diamond-Fuji: disk
bottom on the tip), `--eye M` (1.6), `--no-refraction`, `--base URL`.

## Share links

Every result has `share_url` (base https://howish.github.io/alignment-spot/).
Hash format, all fields optional:

```
#t=LAT,LON&h=HEIGHT&hm=BARTOP&b=sun|moon&m=b|c&d=YYYY-MM-DD&tm=HH:MM&e=EYE&r=1|0&km=30|50|100&l=1|0&c=LAT,LON,ZOOM
```

`d`/`tm` are target-local; the app lands the slider on the nearest minute.
Hand the link to the user as-is.

## Caveats

- The app searches at most 150 km (30/50/100/150); `when` still computes
  beyond that, but the share link can't show a spot past 150 km
  (`observer.note` flags it).
- Body altitudes (`body_alt`, `spot.body_alt`) are as seen from the observer
  or spot, refracted. Matches published Diamond Fuji dates to the day
  (Skytree 2/3 & 11/8, Bunkyo Civic 2/1 & 11/10).
