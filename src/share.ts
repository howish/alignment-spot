// Share-link codec: the full view state <-> a short URL hash. Pure (no DOM),
// shared by the app and the CLI so both write the same links.
//
// Format (hash, URLSearchParams syntax, every field optional):
//   #t=35.36060,138.72740&h=1&hm=1&b=sun&m=b&d=2027-01-02&tm=16:27
//    &e=1.6&r=1&km=50&l=1&c=35.61790,139.27570,9.80
// A hash (not a query) never reaches the server, so it survives any base path
// and the service worker's navigation cache.

export interface ShareState {
  /** target position */
  structure: { lat: number; lon: number };
  /** alignment height above the target's ground, meters */
  height: number;
  /** side bar range top, meters (only differs from height after dragging) */
  barMax: number;
  kind: 'sun' | 'moon';
  mode: 'bottom-touch' | 'center';
  /** YYYY-MM-DD in the target's timezone */
  date: string;
  /** selected time as minutes since target-local midnight */
  timeOfDayMin: number;
  eyeHeight: number;
  refraction: boolean;
  /** solver search range, meters */
  maxDistance: number;
  locked: boolean;
  camera: { lng: number; lat: number; zoom: number };
}

/** search ranges the app offers (settings select, share links), meters */
export const SEARCH_RANGES = [30000, 50000, 100000, 150000];

const fix = (v: number, dp: number) => {
  const s = v.toFixed(dp);
  return dp > 1 ? s : String(Number(s)); // coords keep fixed width; small numbers trim
};

export function encodeShare(s: Partial<ShareState>): string {
  const p: string[] = [];
  if (s.structure) p.push(`t=${fix(s.structure.lat, 5)},${fix(s.structure.lon, 5)}`);
  if (s.height !== undefined) p.push(`h=${fix(s.height, 1)}`);
  if (s.barMax !== undefined && s.barMax !== s.height) p.push(`hm=${fix(s.barMax, 1)}`);
  if (s.kind) p.push(`b=${s.kind}`);
  if (s.mode) p.push(`m=${s.mode === 'center' ? 'c' : 'b'}`);
  if (s.date) p.push(`d=${s.date}`);
  if (s.timeOfDayMin !== undefined) {
    const m = Math.round(s.timeOfDayMin) % 1440;
    p.push(`tm=${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  }
  if (s.eyeHeight !== undefined) p.push(`e=${fix(s.eyeHeight, 1)}`);
  if (s.refraction !== undefined) p.push(`r=${s.refraction ? 1 : 0}`);
  if (s.maxDistance !== undefined) p.push(`km=${Math.round(s.maxDistance / 1000)}`);
  if (s.locked !== undefined) p.push(`l=${s.locked ? 1 : 0}`);
  if (s.camera) p.push(`c=${fix(s.camera.lat, 5)},${fix(s.camera.lng, 5)},${s.camera.zoom.toFixed(2)}`);
  return p.join('&');
}

/** Full share URL; `base` is the app's page URL (any existing hash is dropped). */
export function shareUrl(base: string, s: Partial<ShareState>): string {
  return `${base.split('#')[0]}#${encodeShare(s)}`;
}

const num = (v: string | null): number | null => {
  if (v === null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const validDate = (d: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const [y, m, day] = d.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, day));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === day;
};

/**
 * Decode a hash (with or without the leading '#'). Each field is validated on
 * its own; anything missing or malformed is simply absent from the result.
 */
export function decodeShare(hash: string): Partial<ShareState> {
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const out: Partial<ShareState> = {};

  const t = q.get('t')?.split(',').map((x) => num(x));
  if (t && t.length === 2 && t[0] !== null && t[1] !== null && Math.abs(t[0]) <= 90 && Math.abs(t[1]) <= 180) {
    out.structure = { lat: t[0], lon: t[1] };
  }
  const h = num(q.get('h'));
  if (h !== null && h > 0 && h <= 20000) out.height = h;
  const hm = num(q.get('hm'));
  if (hm !== null && hm > 0 && hm <= 20000) out.barMax = hm;
  // keep the thumb inside the bar
  if (out.height !== undefined && (out.barMax === undefined || out.barMax < out.height)) out.barMax = out.height;

  const b = q.get('b');
  if (b === 'sun' || b === 'moon') out.kind = b;
  const m = q.get('m');
  if (m === 'b') out.mode = 'bottom-touch';
  else if (m === 'c') out.mode = 'center';

  const d = q.get('d');
  if (d && validDate(d)) out.date = d;
  const tm = q.get('tm')?.match(/^(\d{1,2}):(\d{2})$/);
  if (tm && Number(tm[1]) < 24 && Number(tm[2]) < 60) out.timeOfDayMin = Number(tm[1]) * 60 + Number(tm[2]);

  const e = num(q.get('e'));
  if (e !== null && e >= 0 && e <= 1000) out.eyeHeight = e;
  const r = q.get('r');
  if (r === '1' || r === '0') out.refraction = r === '1';
  const km = num(q.get('km'));
  if (km !== null && SEARCH_RANGES.includes(km * 1000)) out.maxDistance = km * 1000;
  const l = q.get('l');
  if (l === '1' || l === '0') out.locked = l === '1';

  const c = q.get('c')?.split(',').map((x) => num(x));
  if (c && c.length === 3 && c.every((x) => x !== null) && Math.abs(c[0]!) <= 90 && Math.abs(c[1]!) <= 180) {
    out.camera = { lat: c[0]!, lng: c[1]!, zoom: Math.min(Math.max(c[2]!, 1), 20) };
  }
  return out;
}
