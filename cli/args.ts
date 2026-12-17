// Argument parsing + validation for the alignspot CLI. Pure (no I/O) so every
// rejection path is unit-tested; alignspot.ts only wires it to the process.

import { parseArgs } from 'node:util';
import type { LatLon } from '../src/geo';
import { isoDateInTz, shiftIsoDate, tzAt } from '../src/time';
import { DEFAULT_BASE, type CommonOpts, type SolveOpts, type WhenOpts } from './commands';

export type ParsedCli =
  | { cmd: 'help'; exitCode: number }
  | { cmd: 'solve'; opts: SolveOpts; text: boolean; cacheDir?: string }
  | { cmd: 'when'; opts: WhenOpts; text: boolean; cacheDir?: string };

/** the window math is per-minute; a full day at most, and no zero/negative steps */
const MAX_STEP_MIN = 1440;
/** a year of daily scans is plenty and keeps `when` from running away */
const MAX_WHEN_DAYS = 400;

function latLon(v: string | undefined, name: string): LatLon {
  const parts = (v ?? '').split(',').map((x) => (x.trim() === '' ? NaN : Number(x)));
  if (parts.length !== 2 || parts.some((x) => !Number.isFinite(x)) || Math.abs(parts[0]) > 90 || Math.abs(parts[1]) > 180) {
    throw new Error(`--${name} must be LAT,LON`);
  }
  return { lat: parts[0], lon: parts[1] };
}

function number(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  const n = v.trim() === '' ? NaN : Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
}

function inRange(v: number | undefined, name: string, min: number, max: number, minExclusive = false): number | undefined {
  if (v === undefined) return undefined;
  if ((minExclusive ? v <= min : v < min) || v > max) {
    throw new Error(`--${name} must be ${minExclusive ? '>' : '≥'} ${min} and ≤ ${max} (got ${v})`);
  }
  return v;
}

/** YYYY-MM-DD that is a real calendar date (2026-02-30 is rejected, not rolled over) */
export function isoDate(v: string, name: string): string {
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const ok =
    m !== null &&
    (() => {
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const dt = new Date(Date.UTC(y, mo - 1, d));
      return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
    })();
  if (!ok) throw new Error(`--${name} must be a real date YYYY-MM-DD (got ${v})`);
  return v;
}

export function hhmm(v: string, name: string): string {
  const m = v.match(/^(\d{1,2}):(\d{2})$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`--${name} must be HH:MM, 00:00–23:59 (got ${v})`);
  return v;
}

function daysBetween(a: string, b: string): number {
  return (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;
}

export function parseCli(argv: string[], nowMs = Date.now()): ParsedCli {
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
  if (values.help) return { cmd: 'help', exitCode: 0 };
  if (cmd !== 'solve' && cmd !== 'when') return { cmd: 'help', exitCode: 2 };

  const target = latLon(values.target, 'target');
  if (values.body !== 'sun' && values.body !== 'moon') throw new Error('--body must be sun or moon');
  if (values.mode !== 'bottom' && values.mode !== 'center') throw new Error('--mode must be bottom or center');
  const height = inRange(number(values.height, 'height'), 'height', 0, 20000, true);
  const tipAsl = inRange(number(values['tip-asl'], 'tip-asl'), 'tip-asl', -500, 20000);
  if (height === undefined && tipAsl === undefined) throw new Error('need --height or --tip-asl');
  if (height !== undefined && tipAsl !== undefined) throw new Error('use --height or --tip-asl, not both');
  const eye = inRange(number(values.eye, 'eye'), 'eye', 0, 1000)!;
  const rangeKm = inRange(number(values.range, 'range'), 'range', 0, 1000, true);

  const common: CommonOpts = {
    target,
    height,
    tipAsl,
    kind: values.body,
    mode: values.mode === 'center' ? 'center' : 'bottom-touch',
    eye,
    refraction: !values['no-refraction'],
    rangeM: rangeKm !== undefined ? rangeKm * 1000 : undefined,
    base: values.base!,
  };
  const today = isoDateInTz(nowMs, tzAt(target.lat, target.lon));
  const text = values.text!;
  const cacheDir = values['cache-dir'];

  if (cmd === 'solve') {
    return {
      cmd,
      text,
      cacheDir,
      opts: {
        ...common,
        date: values.date !== undefined ? isoDate(values.date, 'date') : today,
        time: values.time !== undefined ? hhmm(values.time, 'time') : undefined,
        stepMin: inRange(number(values.step, 'step'), 'step', 0, MAX_STEP_MIN, true)!,
        all: values.all!,
      },
    };
  }

  const from = values.from !== undefined ? isoDate(values.from, 'from') : today;
  const to = values.to !== undefined ? isoDate(values.to, 'to') : shiftIsoDate(from, 30);
  if (to < from) throw new Error('--to is before --from');
  if (daysBetween(from, to) > MAX_WHEN_DAYS) throw new Error(`--from..--to spans more than ${MAX_WHEN_DAYS} days`);
  const limit = number(values.limit, 'limit')!;
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit must be a positive integer (got ${values.limit})`);
  return { cmd, text, cacheDir, opts: { ...common, at: latLon(values.at, 'at'), from, to, limit } };
}
