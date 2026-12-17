// CLI command implementations. They call the app's own modules (core/solver/
// ephemeris/geo/time/share) so an agent's answer is the app's answer.

import { configFor, solveWindow, structureElevation, type WindowRequest } from '../src/core';
import type { ElevationSampler } from '../src/dem';
import { bodySample, sampleDay, type BodyKind } from '../src/ephemeris';
import { bearing, destination, type LatLon } from '../src/geo';
import { SEARCH_RANGES, shareUrl, type ShareState } from '../src/share';
import {
  bodyAltFrom,
  observerSightline,
  solveInstant,
  type AlignMode,
  type InstantSolution,
  type Spot,
} from '../src/solver';
import { isoDateInTz, shiftIsoDate, tzAt, tzOffsetMs, zonedDayWindow } from '../src/time';

export const DEFAULT_BASE = 'https://howish.github.io/alignment-spot/';

export interface CommonOpts {
  target: LatLon;
  /** height above the target's DEM ground (the app's height bar) */
  height?: number;
  /** alternative: absolute tip elevation; height = tipAsl − DEM ground */
  tipAsl?: number;
  kind: BodyKind;
  mode: AlignMode;
  eye: number;
  refraction: boolean;
  /** solver search range, meters */
  rangeM?: number;
  base: string;
}

export interface SolveOpts extends CommonOpts {
  date: string;
  /** HH:MM target-local; picks the nearest trace instant as `selected` */
  time?: string;
  stepMin: number;
  /** include every crossing per instant, not just the nearest */
  all: boolean;
}

export interface WhenOpts extends CommonOpts {
  at: LatLon;
  from: string;
  to: string;
  limit: number;
}

const r = (v: number, dp: number) => Number(v.toFixed(dp));

/** ISO-8601 local time with offset, e.g. 2027-01-02T16:27:09+09:00 */
export function localIso(ms: number, tz: string): string {
  const off = tzOffsetMs(ms, tz);
  const local = new Date(Math.round(ms / 1000) * 1000 + off).toISOString().slice(0, 19);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off) / 60000;
  return `${local}${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** minutes since target-local midnight of the instant's own calendar date */
function minuteOfDay(ms: number, tz: string): number {
  const start = zonedDayWindow(isoDateInTz(ms, tz), tz).startMs;
  return Math.round((ms - start) / 60000) % 1440;
}

/** zoom that fits `spanM` meters across a ~400 px phone screen */
function zoomFor(lat: number, spanM: number): number {
  const z = Math.log2((156543.03 * Math.cos((lat * Math.PI) / 180) * 300) / Math.max(spanM, 200));
  return r(Math.min(Math.max(z, 3), 16), 2);
}

/** smallest app search range that covers `d` meters (SEARCH_RANGES: 30/50/100/150 km) */
export function rangeCovering(d: number): number {
  return SEARCH_RANGES.find((x) => x >= d + 100) ?? SEARCH_RANGES[SEARCH_RANGES.length - 1];
}

/** the app's range option for a share link: smallest offered range ≥ `m`, capped at the largest */
export function appRange(m: number): number {
  return SEARCH_RANGES.find((x) => x >= m) ?? SEARCH_RANGES[SEARCH_RANGES.length - 1];
}

export async function resolveHeight(opts: CommonOpts, dem: ElevationSampler) {
  const ground = await structureElevation(dem, opts.target.lat, opts.target.lon);
  const warnings: string[] = [];
  let height: number;
  if (opts.tipAsl !== undefined) {
    height = opts.tipAsl - ground;
    if (height < 1) {
      warnings.push(
        `--tip-asl ${opts.tipAsl} m is ${height < 0 ? 'below' : 'within 1 m of'} the DEM ground at the target (${r(ground, 1)} m); height clamped to 1 m (tip ${r(ground + 1, 1)} m)`,
      );
      height = 1;
    }
  } else if (opts.height !== undefined) height = opts.height;
  else throw new Error('need --height or --tip-asl');
  return { ground_elev_m: r(ground, 1), height_m: r(height, 1), tip_asl_m: r(ground + height, 1), height, warnings };
}

export interface TraceEntry {
  t_ms: number;
  time: string;
  az: number;
  alt: number;
  semidia: number;
  spot: SpotOut;
  crossings?: SpotOut[];
  approximate?: true;
}

interface SpotOut {
  lat: number;
  lon: number;
  d_m: number;
  occluded: boolean;
  /** body altitude seen from this spot, deg */
  body_alt: number;
}

const spotOut = (s: Spot): SpotOut => ({
  lat: r(s.lat, 6),
  lon: r(s.lon, 6),
  d_m: r(s.d, 1),
  occluded: s.occluded,
  body_alt: r(s.bodyAlt, 4),
});

export function buildTrace(sols: InstantSolution[], tz: string, all: boolean): TraceEntry[] {
  return sols
    .filter((s) => s.status === 'ok' && s.spot)
    .map((s) => ({
      t_ms: s.t,
      time: localIso(s.t, tz),
      az: r(s.az, 4),
      alt: r(s.bodyAlt, 4),
      semidia: r(s.semidia, 4),
      spot: spotOut(s.spot!),
      ...(all ? { crossings: s.all.map(spotOut) } : {}),
      ...(s.approximate ? { approximate: true as const } : {}),
    }));
}

export async function solveCmd(opts: SolveOpts, dem: ElevationSampler) {
  if (!(opts.stepMin > 0)) throw new Error('stepMin must be > 0');
  const tz = tzAt(opts.target.lat, opts.target.lon);
  const h = await resolveHeight(opts, dem);
  const { startMs, endMs } = zonedDayWindow(opts.date, tz);
  const req: WindowRequest = {
    structure: { ...opts.target, height: h.height },
    maxDistance: opts.rangeM ?? 30000,
    kind: opts.kind,
    dayStartMs: startMs,
    dayEndMs: endMs,
    stepMin: opts.stepMin,
    eyeHeight: opts.eye,
    mode: opts.mode,
    refraction: opts.refraction,
  };
  const sols = await solveWindow(req, dem);
  const trace = buildTrace(sols, tz, opts.all);

  let selected: TraceEntry | null = null;
  if (opts.time && trace.length) {
    const [hh, mm] = opts.time.split(':').map(Number);
    const want = startMs + (hh * 60 + mm) * 60000;
    selected = trace.reduce((a, b) => (Math.abs(b.t_ms - want) < Math.abs(a.t_ms - want) ? b : a));
  }
  const far = trace.reduce((m, e) => Math.max(m, e.spot.d_m), 0);
  const share: Partial<ShareState> = {
    structure: opts.target,
    height: h.height,
    barMax: h.height,
    kind: opts.kind,
    mode: opts.mode,
    date: opts.date,
    ...(selected ? { timeOfDayMin: minuteOfDay(selected.t_ms, tz) } : {}),
    eyeHeight: opts.eye,
    refraction: opts.refraction,
    maxDistance: appRange(req.maxDistance!),
    locked: true,
    camera: { lat: opts.target.lat, lng: opts.target.lon, zoom: zoomFor(opts.target.lat, 2.2 * (far || 10000)) },
  };
  return {
    command: 'solve',
    warnings: h.warnings,
    timezone: tz,
    target: { lat: opts.target.lat, lon: opts.target.lon, ...omitHeight(h) },
    body: opts.kind,
    mode: opts.mode,
    eye_m: opts.eye,
    refraction: opts.refraction,
    range_m: req.maxDistance,
    window: { start: localIso(startMs, tz), end: localIso(endMs, tz), step_min: opts.stepMin },
    count: trace.length,
    approximate: sols.some((s) => s.approximate),
    selected,
    trace,
    share_url: shareUrl(opts.base, share),
  };
}

const omitHeight = ({ height: _h, warnings: _w, ...rest }: Awaited<ReturnType<typeof resolveHeight>>) => rest;

const wrap180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

export interface WhenEvent {
  time: string;
  t_ms: number;
  date: string;
  /** body reference (bottom edge or center, per mode) minus tip altitude, deg; + = body above */
  miss_deg: number;
  abs_miss_deg: number;
  az: number;
  /** body altitude seen from the observer, deg */
  body_alt: number;
  semidia: number;
  /** any part of the disk overlaps the tip at this instant */
  disk_touches_tip: boolean;
  /** terrain blocks the observer's sightline to the tip */
  blocked: boolean;
  /** the app's exact spot at this instant, signed distance from the observer along the ray (m, + = farther from target) */
  app_spot_offset_m: number | null;
  share_url: string;
}

export async function whenCmd(opts: WhenOpts, dem: ElevationSampler) {
  const tz = tzAt(opts.target.lat, opts.target.lon);
  const h = await resolveHeight(opts, dem);
  const base: WindowRequest = {
    structure: { ...opts.target, height: h.height },
    maxDistance: opts.rangeM,
    kind: opts.kind,
    dayStartMs: 0,
    dayEndMs: 0,
    stepMin: 1,
    eyeHeight: opts.eye,
    mode: opts.mode,
    refraction: opts.refraction,
  };
  const cfg0 = configFor(base);
  const sl = await observerSightline(cfg0, opts.at, dem);
  const range = opts.rangeM ?? rangeCovering(sl.d);
  // reach well past the observer so the cross-check also finds spots behind them
  const cfg = { ...cfg0, maxDistance: Math.max(range, sl.d + 20000) };
  const structElev = sl.baseElev; // same DEM call the worker makes for the ephemeris observer

  const sample = (ms: number) =>
    bodySample(opts.kind, new Date(ms), opts.target.lat, opts.target.lon, structElev, opts.refraction);
  const f = (az: number) => wrap180(az - sl.bodyAz);

  const mid = destination(opts.target, sl.backAz, sl.d / 2);
  const camera = { lat: mid.lat, lng: mid.lon, zoom: zoomFor(mid.lat, sl.d * 1.4) };

  const events: WhenEvent[] = [];
  for (let date = opts.from; date <= opts.to; date = shiftIsoDate(date, 1)) {
    const { startMs, endMs } = zonedDayWindow(date, tz);
    const samples = sampleDay(opts.kind, new Date(startMs), new Date(endMs), 1, opts.target.lat, opts.target.lon, structElev, opts.refraction);
    for (let i = 1; i < samples.length; i++) {
      const f0 = f(samples[i - 1].az);
      const f1 = f(samples[i].az);
      if (!((f0 < 0 && f1 >= 0) || (f0 > 0 && f1 <= 0)) || Math.abs(f1 - f0) > 90) continue;
      if (Math.max(samples[i - 1].alt, samples[i].alt) <= cfg.minBodyAlt) continue;
      // bisect the azimuth crossing to well under a second
      let lo = samples[i - 1].t;
      let hi = samples[i].t;
      const sLo = Math.sign(f0);
      for (let k = 0; k < 24; k++) {
        const m = (lo + hi) / 2;
        if (Math.sign(f(sample(m).az)) === sLo) lo = m;
        else hi = m;
      }
      const t = (lo + hi) / 2;
      const b = sample(t);
      if (b.alt <= cfg.minBodyAlt) continue;
      // disk centre and limbs as the observer sees them (same frame
      // conversion and per-limb refraction as the solver)
      const altObs = bodyAltFrom(b, sl.d, cfg.refraction);
      const lower = bodyAltFrom(b, sl.d, cfg.refraction, -b.semidia);
      const upper = bodyAltFrom(b, sl.d, cfg.refraction, b.semidia);
      const ref = opts.mode === 'bottom-touch' ? lower : altObs;
      const miss = ref - sl.tipAlt;

      // cross-check with the app's own per-instant solve along this ray
      const sol = await solveInstant(cfg, b, dem);
      let offset: number | null = null;
      if (sol.status === 'ok') {
        const near = sol.all.reduce((a, c) => (Math.abs(c.d - sl.d) < Math.abs(a.d - sl.d) ? c : a));
        offset = r(near.d - sl.d, 1);
      }
      const localDate = isoDateInTz(t, tz);
      events.push({
        time: localIso(t, tz),
        t_ms: Math.round(t),
        date: localDate,
        miss_deg: r(miss, 4),
        abs_miss_deg: r(Math.abs(miss), 4),
        az: r(b.az, 4),
        body_alt: r(altObs, 4),
        semidia: r(b.semidia, 4),
        disk_touches_tip: lower <= sl.tipAlt && sl.tipAlt <= upper,
        blocked: sl.occluded,
        app_spot_offset_m: offset,
        share_url: shareUrl(opts.base, {
          structure: opts.target,
          height: h.height,
          barMax: h.height,
          kind: opts.kind,
          mode: opts.mode,
          date: localDate,
          timeOfDayMin: minuteOfDay(t, tz),
          eyeHeight: opts.eye,
          refraction: opts.refraction,
          maxDistance: appRange(range),
          locked: true,
          camera,
        }),
      });
    }
  }
  events.sort((a, b) => a.abs_miss_deg - b.abs_miss_deg);
  return {
    command: 'when',
    warnings: h.warnings,
    timezone: tz,
    target: { lat: opts.target.lat, lon: opts.target.lon, ...omitHeight(h) },
    observer: {
      lat: opts.at.lat,
      lon: opts.at.lon,
      ground_elev_m: r(sl.obsElev, 1),
      eye_m: opts.eye,
      distance_m: r(sl.d, 1),
      /** compass bearing from the observer toward the target (where to aim) */
      bearing_to_target: r(bearing(opts.at, opts.target), 4),
      /** body azimuth as seen at the target that puts the observer on the ray
       *  (differs from bearing_to_target by meridian convergence; seen from
       *  the observer the body is then exactly at bearing_to_target) */
      required_body_az: r(sl.bodyAz, 4),
      tip_apparent_alt_deg: r(sl.tipAlt, 4),
      blocked: sl.occluded,
      approximate: sl.approximate,
      ...(sl.d > SEARCH_RANGES[SEARCH_RANGES.length - 1]
        ? { note: `beyond the app’s ${SEARCH_RANGES[SEARCH_RANGES.length - 1] / 1000} km search range` }
        : {}),
    },
    body: opts.kind,
    mode: opts.mode,
    refraction: opts.refraction,
    range: { from: opts.from, to: opts.to },
    count: events.length,
    events: events.slice(0, opts.limit),
  };
}

export function solveText(o: Awaited<ReturnType<typeof solveCmd>>): string {
  const lines = [
    `solve ${o.body} ${o.mode} · target ${o.target.lat},${o.target.lon} ground ${o.target.ground_elev_m} m + ${o.target.height_m} m = tip ${o.target.tip_asl_m} m · ${o.timezone}`,
    `window ${o.window.start} → ${o.window.end} step ${o.window.step_min} min · ${o.count} aligned instants${o.approximate ? ' (approximate: DEM missing)' : ''}`,
  ];
  const pick = o.selected ? [o.selected] : o.trace.filter((_, i) => i % Math.max(1, Math.ceil(o.trace.length / 12)) === 0);
  for (const e of pick) {
    lines.push(
      `  ${e.time}  az ${e.az.toFixed(2)}° alt ${e.alt.toFixed(2)}°  spot ${e.spot.lat},${e.spot.lon}  ${(e.spot.d_m / 1000).toFixed(2)} km${e.spot.occluded ? '  BLOCKED' : ''}`,
    );
  }
  lines.push(`share: ${o.share_url}`);
  return lines.join('\n');
}

export function whenText(o: Awaited<ReturnType<typeof whenCmd>>): string {
  const ob = o.observer;
  const lines = [
    `when ${o.body} ${o.mode} · target tip ${o.target.tip_asl_m} m (ground ${o.target.ground_elev_m} + ${o.target.height_m}) · ${o.timezone}`,
    `observer ${ob.lat},${ob.lon} ground ${ob.ground_elev_m} m eye ${ob.eye_m} m · ${(ob.distance_m / 1000).toFixed(2)} km · body az needed ${ob.required_body_az.toFixed(3)}° · tip alt ${ob.tip_apparent_alt_deg.toFixed(4)}°${ob.blocked ? ' · BLOCKED by terrain' : ''}`,
    `${o.count} azimuth crossings ${o.range.from}..${o.range.to}, best first:`,
  ];
  for (const e of o.events) {
    lines.push(
      `  ${e.time}  miss ${e.miss_deg >= 0 ? '+' : ''}${e.miss_deg.toFixed(3)}°  alt ${e.body_alt.toFixed(3)}°${e.disk_touches_tip ? '  touches' : ''}${e.app_spot_offset_m !== null ? `  app spot ${e.app_spot_offset_m >= 0 ? '+' : ''}${e.app_spot_offset_m} m` : ''}`,
    );
    lines.push(`    ${e.share_url}`);
  }
  return lines.join('\n');
}
