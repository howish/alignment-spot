// Observer-frame correctness: the body is sampled at the structure, but the
// solver compares it in each observer's horizon frame.

import { describe, expect, it } from 'vitest';
import { whenCmd, type CommonOpts } from '../cli/commands';
import type { ElevationSampler } from '../src/dem';
import { bodySample, refract } from '../src/ephemeris';
import { bearing, destination, type LatLon } from '../src/geo';
import { bodyAltFrom, tiltDeg } from '../src/solver';

const D2R = Math.PI / 180;
const wrap180 = (a: number) => ((((a + 180) % 360) + 360) % 360) - 180;

/** local east/north/up unit vectors at a point on the sphere (ECEF) */
function enu({ lat, lon }: LatLon) {
  const φ = lat * D2R;
  const λ = lon * D2R;
  return {
    e: [-Math.sin(λ), Math.cos(λ), 0],
    n: [-Math.sin(φ) * Math.cos(λ), -Math.sin(φ) * Math.sin(λ), Math.cos(φ)],
    u: [Math.cos(φ) * Math.cos(λ), Math.cos(φ) * Math.sin(λ), Math.sin(φ)],
  };
}
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** direction (ECEF unit vector) of a body at infinity with local alt/az at p */
function dirFrom(p: LatLon, alt: number, az: number): number[] {
  const { e, n, u } = enu(p);
  const ca = Math.cos(alt * D2R);
  const h = [Math.sin(az * D2R) * ca, Math.cos(az * D2R) * ca, Math.sin(alt * D2R)];
  return [0, 1, 2].map((i) => e[i] * h[0] + n[i] * h[1] + u[i] * h[2]);
}

/** local alt/az of a fixed direction seen at p */
function altAzAt(p: LatLon, v: number[]): { alt: number; az: number } {
  const { e, n, u } = enu(p);
  return {
    alt: Math.asin(dot(v, u)) / D2R,
    az: ((Math.atan2(dot(v, e), dot(v, n)) / D2R) + 360) % 360,
  };
}

describe('observer frame: pure geometry', () => {
  it('a body on the ray stands lower by exactly the central angle, at the same relative azimuth', () => {
    for (const T of [{ lat: 35.36, lon: 138.73 }, { lat: -33.9, lon: 151.2 }, { lat: 64.1, lon: -21.9 }]) {
      for (const az of [60, 120, 239.7, 300]) {
        for (const alt of [0.5, 2, 15]) {
          const v = dirFrom(T, alt, az);
          for (const d of [10000, 50000, 114453, 150000]) {
            const O = destination(T, az + 180, d);
            const seen = altAzAt(O, v);
            expect(seen.alt).toBeCloseTo(alt - tiltDeg(d), 8);
            // no azimuth correction: from O the body sits exactly behind T,
            // although O's bearing differs from T's by meridian convergence
            expect(Math.abs(wrap180(seen.az - bearing(O, T)))).toBeLessThan(1e-7);
          }
        }
      }
    }
  });

  it('tiltDeg is d/R in degrees (≈0.009°/km)', () => {
    expect(tiltDeg(0)).toBe(0);
    expect(tiltDeg(111195)).toBeCloseTo(1, 3);
    expect(tiltDeg(30000)).toBeCloseTo(0.2698, 4);
  });
});

describe('observer frame: against the real ephemeris at the observer', () => {
  const T = { lat: 35.3606, lon: 138.7274 };
  const MOON_KM = 384400;
  // Sun: infinitely far for this purpose. Moon: the observer sees it from a
  // point d away, a parallax residual of ≈ d·sin(alt)/D_moon rad. In any real
  // alignment d·tan(alt) ≈ tip height above the observer (≲ 4 km), so the
  // residual stays ≲ 4/384400 rad ≈ 0.0006° — tilting the structure's sample
  // is accurate enough and avoids an ephemeris call per DEM step.
  const cases = [
    { kind: 'sun' as const, date: new Date('2027-01-02T07:26:54Z') }, // Diamond Fuji, Kanto
    { kind: 'moon' as const, date: new Date('2026-12-24T08:00:00Z') }, // low moon (~2.8°)
    { kind: 'moon' as const, date: new Date('2026-06-10T19:00:00Z') }, // high moon (~35°)
  ];
  for (const c of cases) {
    it(`${c.kind} @ ${c.date.toISOString()}: tilt-from-structure matches a fresh sample at the observer`, () => {
      const atT = bodySample(c.kind, c.date, T.lat, T.lon, 0, true);
      for (const d of [30000, 114453, 150000]) {
        const O = destination(T, atT.az + 180, d);
        const atO = bodySample(c.kind, c.date, O.lat, O.lon, 0, false);
        const bound =
          c.kind === 'sun' ? 0.0005 : (((d / 1000) * Math.sin(atT.altGeo! * D2R)) / MOON_KM / D2R) * 1.15 + 0.0003;
        expect(Math.abs(atO.alt - bodyAltFrom(atT, d, false))).toBeLessThan(bound);
        expect(Math.abs(wrap180(atO.az - bearing(O, T)))).toBeLessThan(0.0005);
        // refraction is applied at the observer's own altitude
        expect(bodyAltFrom(atT, d, true)).toBeCloseTo(refract(atT.altGeo! - tiltDeg(d)), 12);
      }
    });
  }

  it('refracts each limb at its own altitude (lower limb lifted more near the horizon)', () => {
    const s = bodySample('sun', new Date('2027-01-02T07:26:54Z'), T.lat, T.lon, 0, true);
    const d = 114453;
    const geo = s.altGeo! - tiltDeg(d);
    const lower = bodyAltFrom(s, d, true, -s.semidia);
    expect(lower).toBeCloseTo(refract(geo - s.semidia), 12);
    expect(bodyAltFrom(s, d, true, s.semidia)).toBeCloseTo(refract(geo + s.semidia), 12);
    // the old shortcut (refract the centre, then subtract) underestimates the
    // lower limb by ~0.02° at this ~1.5° altitude
    const shortcut = bodyAltFrom(s, d, true) - s.semidia;
    expect(lower - shortcut).toBeGreaterThan(0.01);
    expect(lower - shortcut).toBeLessThan(0.04);
    expect(bodyAltFrom(s, d, false, -s.semidia)).toBeCloseTo(geo - s.semidia, 12);
  });

  it('refraction at d = 0 reproduces the sample exactly', () => {
    const s = bodySample('sun', new Date('2027-01-02T07:26:54Z'), T.lat, T.lon, 3750, true);
    expect(bodyAltFrom(s, 0, true)).toBeCloseTo(s.alt, 12);
  });
});

// Ground truth: published Diamond Fuji (sunset) predictions. The DEM is
// replaced by flat ground with the full 3776 m summit as the tip and the
// observation deck as eye height, so the test is offline and deterministic.
// Sources:
//  - Tokyo Skytree Tembo Deck (350 m): 2026-02-03 ~17:00 and 2026-11-08 ~16:30
//    https://san-tatsu.jp/pressrelease/502317/ , https://resemom.jp/article/2026/11/04/88164.html
//  - Bunkyo Civic Center 25F lounge (~105 m): ~2/1-2 and ~11/9-10 (MLIT Kanto
//    「関東の富士見百景」, sun center on the summit, ±1-2 days stated)
//    https://www.ktr.mlit.go.jp/honkyoku/kikaku/fuji100/highlight/diamond_dtl.htm
//  - Koshigaya lake (35.8752,139.8240), independent NOAA observer-frame calc:
//    center mode best 2027-01-02 ~16:27:09 JST, miss ~0.04°
describe('Diamond Fuji regression (published predictions)', () => {
  const flat: ElevationSampler = async () => 0;
  const fuji: Omit<CommonOpts, 'height'> = {
    target: { lat: 35.3606, lon: 138.7274 },
    kind: 'sun',
    mode: 'center',
    eye: 1.6,
    refraction: true,
    base: 'https://howish.github.io/alignment-spot/',
  };
  const best = async (at: LatLon, eye: number, from: string, to: string) =>
    (await whenCmd({ ...fuji, height: 3776, eye, at, from, to, limit: 1 }, flat)).events[0];
  const minutes = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));

  it('Tokyo Skytree 350 m: 2026-02-03 ~17:00', async () => {
    const e = await best({ lat: 35.71006, lon: 139.8107 }, 350, '2026-01-25', '2026-02-12');
    expect(e.date).toBe('2026-02-03');
    expect(Math.abs(minutes(e.time) - 17 * 60)).toBeLessThanOrEqual(15);
    expect(e.disk_touches_tip).toBe(true);
  });

  it('Tokyo Skytree 350 m: 2026-11-08 ~16:30', async () => {
    const e = await best({ lat: 35.71006, lon: 139.8107 }, 350, '2026-10-30', '2026-11-17');
    expect(e.date).toBe('2026-11-08');
    expect(Math.abs(minutes(e.time) - (16 * 60 + 30))).toBeLessThanOrEqual(15);
  });

  it('Bunkyo Civic Center 25F: inside the MLIT windows (2/1-2, 11/9-10)', async () => {
    const feb = await best({ lat: 35.70797, lon: 139.75252 }, 105, '2026-01-25', '2026-02-10');
    expect(['2026-02-01', '2026-02-02']).toContain(feb.date);
    const nov = await best({ lat: 35.70797, lon: 139.75252 }, 105, '2026-11-01', '2026-11-17');
    expect(['2026-11-09', '2026-11-10']).toContain(nov.date);
  });

  it('Koshigaya lake, center mode: 2027-01-02 ~16:27, miss < 0.06°', async () => {
    const e = await best({ lat: 35.8752, lon: 139.824 }, 1.6 + 2, '2026-12-26', '2027-01-04');
    expect(e.date).toBe('2027-01-02');
    expect(Math.abs(minutes(e.time) - (16 * 60 + 27))).toBeLessThanOrEqual(1);
    expect(e.abs_miss_deg).toBeLessThan(0.06);
  });

  it('reports the observer→target compass bearing, distinct from the at-target body azimuth', async () => {
    const at = { lat: 35.8752, lon: 139.824 };
    const w = await whenCmd(
      { ...fuji, height: 3776, eye: 3.6, at, from: '2027-01-02', to: '2027-01-02', limit: 1 },
      flat,
    );
    expect(w.observer.bearing_to_target).toBeCloseTo(bearing(at, fuji.target), 4);
    expect(w.observer.bearing_to_target).toBeCloseTo(240.32, 1);
    // meridian convergence: ~0.64° between the two at 114 km
    expect(Math.abs(w.observer.bearing_to_target - w.observer.required_body_az)).toBeGreaterThan(0.5);
    // ...and the body, seen from the observer, sits on bearing_to_target
    const e = w.events[0];
    const fromObs = bodySample('sun', new Date(e.t_ms), at.lat, at.lon, 0, false);
    expect(Math.abs(wrap180(fromObs.az - w.observer.bearing_to_target))).toBeLessThan(0.002);
  });
});
