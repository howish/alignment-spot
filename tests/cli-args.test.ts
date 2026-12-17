import { describe, expect, it } from 'vitest';
import { parseCli } from '../cli/args';

const NOW = Date.UTC(2026, 11, 17, 3); // 2026-12-17 12:00 JST
const solve = (...a: string[]) => parseCli(['solve', '--target', '35.36,138.73', '--height', '10', ...a], NOW);
const when = (...a: string[]) =>
  parseCli(['when', '--target', '35.36,138.73', '--height', '10', '--at', '35.8,139.8', ...a], NOW);

describe('CLI argument validation', () => {
  it('accepts a normal solve and when, with target-local defaults', () => {
    const s = solve();
    expect(s.cmd).toBe('solve');
    if (s.cmd === 'solve') expect(s.opts).toMatchObject({ date: '2026-12-17', stepMin: 1, eye: 1.6 });
    const w = when('--limit', '3');
    if (w.cmd === 'when') expect(w.opts).toMatchObject({ from: '2026-12-17', to: '2027-01-16', limit: 3 });
  });

  it('rejects zero, negative and huge --step (would hang or explode)', () => {
    expect(() => solve('--step', '0')).toThrow(/--step must be > 0/);
    expect(() => solve('--step=-5')).toThrow(/--step must be > 0/);
    expect(() => solve('--step', '5000')).toThrow(/--step must be > 0 and ≤ 1440/);
    expect(() => solve('--step', 'abc')).toThrow(/--step must be a number/);
    expect(() => solve('--step=')).toThrow(/--step must be a number/);
  });

  it('rejects impossible calendar dates instead of rolling them over', () => {
    expect(() => solve('--date', '2026-02-30')).toThrow(/real date/);
    expect(() => solve('--date', '2026-13-01')).toThrow(/real date/);
    expect(() => when('--from', '2026-04-31')).toThrow(/real date/);
    expect(() => when('--to', '2027-02-29')).toThrow(/real date/);
    const leap = solve('--date', '2028-02-29');
    if (leap.cmd === 'solve') expect(leap.opts.date).toBe('2028-02-29');
  });

  it('rejects out-of-range --time', () => {
    expect(() => solve('--time', '25:99')).toThrow(/--time/);
    expect(() => solve('--time', '24:00')).toThrow(/--time/);
    expect(() => solve('--time', '12:60')).toThrow(/--time/);
    expect(() => solve('--time', 'noon')).toThrow(/--time/);
    const ok = solve('--time', '23:59');
    if (ok.cmd === 'solve') expect(ok.opts.time).toBe('23:59');
  });

  it('rejects bad --limit, negative --eye and non-positive --range', () => {
    // `--opt=-1` reaches our validation; `--opt -1` is refused earlier by parseArgs
    expect(() => when('--limit=-1')).toThrow(/--limit must be a positive integer/);
    expect(() => when('--limit', '0')).toThrow(/--limit must be a positive integer/);
    expect(() => when('--limit', '2.5')).toThrow(/--limit must be a positive integer/);
    expect(() => when('--limit', '-1')).toThrow(/--limit/);
    expect(() => solve('--eye=-1')).toThrow(/--eye must be ≥ 0/);
    expect(() => solve('--range=-30')).toThrow(/--range must be > 0/);
    expect(() => solve('--range', '0')).toThrow(/--range must be > 0/);
    const e0 = solve('--eye', '0');
    if (e0.cmd === 'solve') expect(e0.opts.eye).toBe(0);
  });

  it('rejects bad heights, coordinates and windows', () => {
    expect(() => parseCli(['solve', '--target', '35,138'], NOW)).toThrow(/--height or --tip-asl/);
    expect(() => solve('--height', '0')).toThrow(/--height/);
    expect(() => parseCli(['solve', '--target', '35,138', '--height', '1', '--tip-asl', '10'], NOW)).toThrow(/not both/);
    expect(() => parseCli(['solve', '--target', '95,138', '--height', '1'], NOW)).toThrow(/--target/);
    expect(() => parseCli(['solve', '--target', ',138', '--height', '1'], NOW)).toThrow(/--target/);
    expect(() => when('--from', '2027-01-02', '--to', '2027-01-01')).toThrow(/before/);
    expect(() => when('--from', '2026-01-01', '--to', '2028-01-01')).toThrow(/spans/);
    expect(() => solve('--body', 'mars')).toThrow(/--body/);
  });

  it('routes help and unknown commands to the help screen', () => {
    expect(parseCli(['--help'], NOW)).toEqual({ cmd: 'help', exitCode: 0 });
    expect(parseCli(['bogus'], NOW)).toEqual({ cmd: 'help', exitCode: 2 });
  });
});
