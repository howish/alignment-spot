import { describe, expect, it } from 'vitest';
import { decodeShare, encodeShare, shareUrl, type ShareState } from '../src/share';

const full: ShareState = {
  structure: { lat: 35.3606, lon: 138.7274 },
  height: 12,
  barMax: 50,
  kind: 'moon',
  mode: 'center',
  date: '2027-01-02',
  timeOfDayMin: 16 * 60 + 27,
  eyeHeight: 1.6,
  refraction: false,
  maxDistance: 50000,
  locked: true,
  camera: { lat: 35.6179, lng: 139.2757, zoom: 9.8 },
};

describe('share link codec', () => {
  it('round-trips the full state', () => {
    expect(decodeShare(encodeShare(full))).toEqual(full);
  });

  it('writes short readable params with fixed coordinate precision', () => {
    const s = encodeShare(full);
    expect(s).toBe(
      't=35.36060,138.72740&h=12&hm=50&b=moon&m=c&d=2027-01-02&tm=16:27&e=1.6&r=0&km=50&l=1&c=35.61790,139.27570,9.80',
    );
  });

  it('rounds coordinates to 5 dp', () => {
    const d = decodeShare(encodeShare({ structure: { lat: 35.123456789, lon: -120.987654321 } }));
    expect(d.structure).toEqual({ lat: 35.12346, lon: -120.98765 });
  });

  it('omits hm when the bar top equals the height, and decodes barMax = height', () => {
    const s = encodeShare({ height: 100, barMax: 100 });
    expect(s).toBe('h=100');
    expect(decodeShare(s)).toEqual({ height: 100, barMax: 100 });
  });

  it('builds a URL on any base, replacing an old hash', () => {
    expect(shareUrl('https://howish.github.io/alignment-spot/#old=1', { kind: 'sun' })).toBe(
      'https://howish.github.io/alignment-spot/#b=sun',
    );
    expect(shareUrl('http://localhost:4173/', { kind: 'sun' })).toBe('http://localhost:4173/#b=sun');
  });

  it('accepts a leading # and an empty hash', () => {
    expect(decodeShare('#b=sun')).toEqual({ kind: 'sun' });
    expect(decodeShare('')).toEqual({});
    expect(decodeShare('#')).toEqual({});
  });

  it('drops invalid fields one by one and keeps the valid ones', () => {
    const d = decodeShare(
      't=95,10&h=-3&b=mars&m=x&d=2027-02-30&tm=25:00&e=abc&r=yes&km=42&l=2&c=1,2&hm=NaN',
    );
    expect(d).toEqual({});
    const mixed = decodeShare('t=35,139&h=abc&b=sun&d=2026-13-01&tm=06:05&km=100&c=35,139,99');
    expect(mixed).toEqual({
      structure: { lat: 35, lon: 139 },
      kind: 'sun',
      timeOfDayMin: 365,
      maxDistance: 100000,
      camera: { lat: 35, lng: 139, zoom: 20 },
    });
  });

  it('never throws on garbage', () => {
    for (const g of ['%%%', '&&&', 't=,', 't=1,2,3', 'c=a,b,c', '=1', 'tm=:', 'h=1e999']) {
      expect(() => decodeShare(g)).not.toThrow();
    }
    expect(decodeShare('h=1e999')).toEqual({});
  });

  it('accepts every offered search range, including 150 km, and nothing else', () => {
    for (const km of [30, 50, 100, 150]) {
      expect(decodeShare(`km=${km}`)).toEqual({ maxDistance: km * 1000 });
      expect(encodeShare({ maxDistance: km * 1000 })).toBe(`km=${km}`);
    }
    for (const km of ['0', '40', '120', '200', '-150', '150.5']) expect(decodeShare(`km=${km}`)).toEqual({});
  });

  it('clamps a bar top below the height up to the height', () => {
    expect(decodeShare('h=80&hm=20')).toEqual({ height: 80, barMax: 80 });
  });
});
