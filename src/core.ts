// Platform-neutral solve entry points shared by the Web Worker (the app) and
// the Node CLI, so both produce identical results for identical inputs.

import type { ElevationSampler } from './dem';
import { sampleDay, type BodyKind } from './ephemeris';
import { DEFAULT_CONFIG, solveDayHeights, type AlignMode, type InstantSolution, type SolverConfig } from './solver';

export interface WindowRequest {
  structure: { lat: number; lon: number; height: number };
  /** search range in meters (solver maxDistance); default 30 km */
  maxDistance?: number;
  kind: BodyKind;
  dayStartMs: number;
  dayEndMs: number;
  stepMin: number;
  eyeHeight: number;
  mode: AlignMode;
  refraction: boolean;
}

/** Ground elevation under the structure; 0 when the DEM is unavailable. */
export async function structureElevation(dem: ElevationSampler, lat: number, lon: number): Promise<number> {
  return (await dem(lat, lon)) ?? 0;
}

export function configFor(req: WindowRequest): SolverConfig {
  return {
    ...DEFAULT_CONFIG,
    structure: req.structure,
    eyeHeight: req.eyeHeight,
    mode: req.mode,
    refraction: req.refraction,
    ...(req.maxDistance ? { maxDistance: req.maxDistance } : {}),
  };
}

/** Sample the body over [dayStartMs, dayEndMs) and solve every instant. */
export async function solveWindow(
  req: WindowRequest,
  dem: ElevationSampler,
  onProgress?: (frac: number) => void,
  shouldAbort?: () => boolean,
): Promise<InstantSolution[]> {
  const structElev = await structureElevation(dem, req.structure.lat, req.structure.lon);
  const samples = sampleDay(
    req.kind,
    new Date(req.dayStartMs),
    new Date(req.dayEndMs),
    req.stepMin,
    req.structure.lat,
    req.structure.lon,
    structElev,
    req.refraction,
  );
  const layers = await solveDayHeights(configFor(req), [req.structure.height], samples, dem, onProgress, shouldAbort);
  return layers[0];
}
