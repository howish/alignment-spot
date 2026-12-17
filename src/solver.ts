// The align-spot solver. Pure async functions; elevation access is injected
// so tests can run against synthetic terrain.
//
// Frames: the body is sampled once per instant at the structure, but every
// comparison happens in the OBSERVER's horizon frame. An observer d meters
// down the back-azimuth great circle has a local vertical tilted by the
// central angle d/R away from the body, so the body stands d/R lower there
// (exactly, for a body on the ray's great-circle plane — which is what the
// back-azimuth condition means). Azimuth needs no correction: meridian
// convergence turns the observer's bearing to the structure and the body's
// azimuth by the same amount, so "body behind the tip" is still "body on the
// ray". Refraction is re-applied at the observer's tilted altitude, since it
// changes quickly near the horizon. See tests/solver.test.ts ("observer frame").

import type { ElevationSampler } from './dem';
import { refract, type BodySample } from './ephemeris';
import {
  apparentAltitude,
  bearing,
  destination,
  distanceM,
  EARTH_RADIUS,
  normalizeAz,
  REFRACTION_K,
  type LatLon,
} from './geo';

export type AlignMode = 'bottom-touch' | 'center';

export interface SolverConfig {
  structure: LatLon & { height: number };
  eyeHeight: number;
  mode: AlignMode;
  /** meters; spots beyond this are reported as out of range */
  maxDistance: number;
  /** coarse march step, meters */
  step: number;
  /** ignore body positions at or below this altitude (deg, at the structure) */
  minBodyAlt: number;
  /** apply refraction to the body (re-applied in each observer's frame) and
   *  terrestrial refraction to the tip sightline */
  refraction: boolean;
}

export const DEFAULT_CONFIG: Omit<SolverConfig, 'structure'> = {
  eyeHeight: 1.6,
  mode: 'bottom-touch',
  maxDistance: 30000,
  step: 50,
  minBodyAlt: 0.1,
  refraction: true,
};

export interface Spot extends LatLon {
  /** distance from structure, meters */
  d: number;
  /** terrain blocks the sightline from here to the structure tip */
  occluded: boolean;
  /** body altitude as seen from this spot, deg (refracted if enabled) */
  bodyAlt: number;
}

export interface InstantSolution {
  t: number;
  az: number;
  /** body altitude at the structure, deg; each Spot carries its own */
  bodyAlt: number;
  semidia: number;
  status: 'ok' | 'body-too-low' | 'no-solution';
  /** nearest crossing; null unless status === 'ok' */
  spot: Spot | null;
  /** every crossing (hilly terrain can produce several) */
  all: Spot[];
  /** distance range where any part of the disk overlaps the tip */
  tolerance: { dMin: number; dMax: number } | null;
  /** true when DEM was unavailable and flat terrain was assumed */
  approximate: boolean;
}

interface Profile {
  /** distance of each sample from the structure, meters */
  d: number[];
  /** ground elevation at each sample (0 when DEM missing) */
  elev: number[];
  approximate: boolean;
}

/** beyond this, coarse DEM tiles are plenty and keep long rays cheap */
const FAR_DEM_DISTANCE = 25000;

/** Central angle (deg) between the structure and a point d meters away. */
export function tiltDeg(d: number): number {
  return (d / EARTH_RADIUS) * (180 / Math.PI);
}

/**
 * Apparent altitude (deg) of a point on the body — its centre, or a limb at
 * `limb` = ±semidiameter — seen by an observer d meters from the structure on
 * the back-azimuth ray: the geometric altitude lowered by the central angle,
 * offset to the limb, then refracted at THAT altitude when enabled (near the
 * horizon the lower limb is lifted ~0.02° more than the centre).
 */
export function bodyAltFrom(body: BodySample, d: number, refraction: boolean, limb = 0): number {
  if (body.altGeo === undefined) return body.alt - tiltDeg(d) + limb; // synthetic sample
  const geo = body.altGeo - tiltDeg(d) + limb;
  return refraction ? refract(geo) : geo;
}

async function marchProfile(
  cfg: SolverConfig,
  backAz: number,
  dem: ElevationSampler,
): Promise<Profile> {
  const d: number[] = [];
  const elev: number[] = [];
  let approximate = false;
  for (let dist = 0; dist <= cfg.maxDistance; dist += cfg.step) {
    const p = dist === 0 ? cfg.structure : destination(cfg.structure, backAz, dist);
    const e = await dem(p.lat, p.lon, dist > FAR_DEM_DISTANCE);
    if (e === null) approximate = true;
    d.push(dist);
    elev.push(e ?? 0);
  }
  return { d, elev, approximate };
}

const curvK = (cfg: SolverConfig) => (cfg.refraction ? REFRACTION_K : 0);

/**
 * Distances along the profile where the structure tip's apparent altitude
 * equals a body reference altitude (refAlt[i]: centre or a limb, apparent,
 * in the observer's frame at sample i) — descending and ascending crossings,
 * since valleys make the apparent altitude non-monotonic. Linear
 * interpolation between profile samples — the 50 m grid matches the DEM
 * resolution, so refining further would be noise.
 */
function findCrossings(profile: Profile, baseElev: number, cfg: SolverConfig, refAlt: number[]): number[] {
  const tipH = baseElev + cfg.structure.height;
  const k = curvK(cfg);
  const out: number[] = [];
  let prev: number | null = null;
  for (let i = 1; i < profile.d.length; i++) {
    const obsH = profile.elev[i] + cfg.eyeHeight;
    const f = apparentAltitude(obsH, tipH, profile.d[i], k) - refAlt[i];
    if (prev !== null && ((prev > 0 && f <= 0) || (prev < 0 && f >= 0))) {
      const frac = Math.abs(prev) / Math.abs(prev - f);
      out.push(profile.d[i - 1] + frac * (profile.d[i] - profile.d[i - 1]));
    }
    prev = f;
  }
  return out;
}

/** True if terrain between the observer (at distance d) and the tip blocks the sightline. */
function isOccluded(profile: Profile, baseElev: number, cfg: SolverConfig, d: number): boolean {
  const tipH = baseElev + cfg.structure.height;
  const k = curvK(cfg);
  const iObs = Math.min(Math.round(d / cfg.step), profile.d.length - 1);
  const obsH = profile.elev[iObs] + cfg.eyeHeight;
  const tipAlt = apparentAltitude(obsH, tipH, d, k);
  for (let i = 1; i < iObs; i++) {
    const s = d - profile.d[i]; // distance from observer to intermediate point
    if (s <= 0) break;
    if (apparentAltitude(obsH, profile.elev[i], s, k) > tipAlt) return true;
  }
  return false;
}

const tooLow = (body: BodySample): InstantSolution => ({
  t: body.t,
  az: body.az,
  bodyAlt: body.alt,
  semidia: body.semidia,
  status: 'body-too-low',
  spot: null,
  all: [],
  tolerance: null,
  approximate: false,
});

/** Apparent altitudes per profile sample of the disk's centre and limbs (observer frame). */
interface DiskAlts {
  center: number[];
  lower: number[];
  upper: number[];
}

function diskAlts(cfg: SolverConfig, body: BodySample, profile: Profile): DiskAlts {
  const at = (limb: number) => profile.d.map((d) => bodyAltFrom(body, d, cfg.refraction, limb));
  return { center: at(0), lower: at(-body.semidia), upper: at(body.semidia) };
}

/** Solve one instant against an already-marched terrain profile. */
function solveFromProfile(
  cfg: SolverConfig,
  body: BodySample,
  backAz: number,
  profile: Profile,
  disk: DiskAlts,
): InstantSolution {
  const base: Omit<InstantSolution, 'status' | 'spot' | 'all' | 'tolerance' | 'approximate'> = {
    t: body.t,
    az: body.az,
    bodyAlt: body.alt,
    semidia: body.semidia,
  };
  const baseElev = profile.elev[0];

  // Where the disk's reference point (lower limb or centre) sits on the tip…
  const crossings = findCrossings(profile, baseElev, cfg, cfg.mode === 'bottom-touch' ? disk.lower : disk.center);
  if (crossings.length === 0) {
    return { ...base, status: 'no-solution', spot: null, all: [], tolerance: null, approximate: profile.approximate };
  }

  const toSpot = (d: number): Spot => ({
    ...destination(cfg.structure, backAz, d),
    d,
    occluded: isOccluded(profile, baseElev, cfg, d),
    bodyAlt: bodyAltFrom(body, d, cfg.refraction),
  });
  const all = crossings.map(toSpot);

  // Pair the disk-edge crossings that belong to the primary spot's hump —
  // on hilly profiles each target altitude can cross several times and
  // taking the first of each would mix unrelated humps.
  const primaryD = all[0].d;
  const nearestTo = (arr: number[], ref: number): number | null =>
    arr.length ? arr.reduce((a, b) => (Math.abs(b - ref) < Math.abs(a - ref) ? b : a)) : null;
  // …and the full range where any part of the disk still touches the tip.
  const hi = nearestTo(findCrossings(profile, baseElev, cfg, disk.upper), primaryD);
  const lo = nearestTo(findCrossings(profile, baseElev, cfg, disk.lower), primaryD);
  const tolerance =
    hi !== null && lo !== null ? { dMin: Math.min(hi, lo), dMax: Math.max(hi, lo) } : null;

  return {
    ...base,
    status: 'ok',
    spot: all[0],
    all,
    tolerance,
    approximate: profile.approximate,
  };
}

export interface Sightline {
  /** bearing structure -> observer; the solver marches along this ray */
  backAz: number;
  /** body azimuth (as seen from the structure) that puts the observer on the ray */
  bodyAz: number;
  /** distance structure -> observer, meters */
  d: number;
  /** ground elevation at the structure and at the observer (profile-interpolated) */
  baseElev: number;
  obsElev: number;
  /** apparent altitude of the tip from the observer, deg (same model as the solver) */
  tipAlt: number;
  /** terrain blocks the sightline to the tip */
  occluded: boolean;
  approximate: boolean;
}

/**
 * The fixed-observer view of the structure tip, computed from the same terrain
 * march, curvature/refraction model and occlusion test the solver uses — the
 * inverse question ("when does it align from HERE?") then reduces to
 * comparing bodyAltFrom(body, d) against `tipAlt` whenever the body's
 * azimuth equals `bodyAz`.
 */
export async function observerSightline(
  cfg: SolverConfig,
  observer: LatLon,
  dem: ElevationSampler,
): Promise<Sightline> {
  const backAz = bearing(cfg.structure, observer);
  const d = distanceM(cfg.structure, observer);
  const march = { ...cfg, maxDistance: Math.ceil(d / cfg.step) * cfg.step + cfg.step };
  const profile = await marchProfile(march, backAz, dem);
  const i = Math.min(Math.floor(d / cfg.step), profile.d.length - 2);
  const frac = (d - profile.d[i]) / (profile.d[i + 1] - profile.d[i]);
  const obsElev = profile.elev[i] + frac * (profile.elev[i + 1] - profile.elev[i]);
  const baseElev = profile.elev[0];
  return {
    backAz,
    bodyAz: normalizeAz(backAz - 180),
    d,
    baseElev,
    obsElev,
    tipAlt: apparentAltitude(obsElev + cfg.eyeHeight, baseElev + cfg.structure.height, d, curvK(cfg)),
    occluded: isOccluded(profile, baseElev, march, d),
    approximate: profile.approximate,
  };
}

export async function solveInstant(
  cfg: SolverConfig,
  body: BodySample,
  dem: ElevationSampler,
): Promise<InstantSolution> {
  return (await solveInstantHeights(cfg, [cfg.structure.height], body, dem))[0];
}

/**
 * Solve one instant for several structure heights at once. The terrain march
 * along the back-azimuth is height-independent, so the (DEM-bound) profile is
 * built once and reused — N heights cost barely more than one. The body's
 * observer-frame altitude per sample is likewise shared.
 */
export async function solveInstantHeights(
  cfg: SolverConfig,
  heights: number[],
  body: BodySample,
  dem: ElevationSampler,
): Promise<InstantSolution[]> {
  if (body.alt <= cfg.minBodyAlt) return heights.map(() => tooLow(body));
  const backAz = normalizeAz(body.az + 180);
  const profile = await marchProfile(cfg, backAz, dem);
  const disk = diskAlts(cfg, body, profile);
  return heights.map((h) =>
    solveFromProfile({ ...cfg, structure: { ...cfg.structure, height: h } }, body, backAz, profile, disk),
  );
}

/**
 * Solve a full day of samples for one or more heights; onProgress(0..1)
 * fires between instants. Output: one array per height, each matching the
 * input sample order. `shouldAbort` lets a superseded request stop wasting
 * tile fetches; the partial result is returned (caller drops it).
 */
export async function solveDayHeights(
  cfg: SolverConfig,
  heights: number[],
  samples: BodySample[],
  dem: ElevationSampler,
  onProgress?: (frac: number) => void,
  shouldAbort?: () => boolean,
): Promise<InstantSolution[][]> {
  const out: InstantSolution[][] = heights.map(() => []);
  for (let i = 0; i < samples.length; i++) {
    if (shouldAbort?.()) break;
    const sols = await solveInstantHeights(cfg, heights, samples[i], dem);
    sols.forEach((s, h) => out[h].push(s));
    if (onProgress && i % 20 === 0) onProgress(i / samples.length);
  }
  return out;
}

export async function solveDay(
  cfg: SolverConfig,
  samples: BodySample[],
  dem: ElevationSampler,
  onProgress?: (frac: number) => void,
  shouldAbort?: () => boolean,
): Promise<InstantSolution[]> {
  return (await solveDayHeights(cfg, [cfg.structure.height], samples, dem, onProgress, shouldAbort))[0];
}
