/**
 * Small helpers that keep the PR-queue ports faithful to the Python they came from (hub tools/fleetcore/prqueue.py,
 * tools/check_rollup.py, tools/weekly/closeout.py): Python's truthiness, its f-string spelling of None and
 * booleans, code-point slicing, `str.splitlines()`, and `datetime.fromisoformat` for GitHub's timestamps.
 *
 * Internal to the engine: the PR modules import it; the package index does not export it.
 */

/** A JSON-ish record read from GitHub or a cache: every field may be missing or of another type. */
export type Loose = Record<string, unknown>;

/** Python's truthiness: None, False, 0, "", an empty list and an empty dict are false. */
export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false || value === 0 || value === "") return false;
  if (typeof value === "number" && Number.isNaN(value)) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return true;
}

/** Python's `a or b or …`: the first truthy value, else the last one. */
export function or<T>(...values: T[]): T {
  for (const value of values) if (truthy(value)) return value;
  return values[values.length - 1] as T;
}

/** A plain object (Python's `isinstance(x, dict)`), never an array or null. */
export function isRecord(value: unknown): value is Loose {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `x.get(key)` on something that may not be a dict. */
export function get(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

/** A dict, or `{}` (Python's `x or {}` for a value that should be a dict). */
export function rec(value: unknown): Loose {
  return isRecord(value) ? value : {};
}

/** A list, or `[]` (Python's `x or []` for a value that should be a list). */
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** How Python's f-string and `str()` write a value: None, True, False and integers as Python does. */
export function pyStr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (value === true) return "True";
  if (value === false) return "False";
  return String(value);
}

/** `s[:n]` by code points, as Python slices a str. */
export function cut(text: string, n: number): string {
  let out = "";
  let count = 0;
  for (const ch of text) {
    if (count >= n) break;
    out += ch;
    count += 1;
  }
  return out;
}

/** The line boundaries `str.splitlines()` recognises, besides `\r\n` (LF, VT, FF, CR, FS, GS, RS, NEL, LS, PS). */
const LINE_BREAKS = new Set([0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x85, 0x2028, 0x2029]);

/** `str.splitlines()`: the line boundaries Python recognises, without the trailing empty line. */
export function splitLines(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (!LINE_BREAKS.has(c)) continue;
    parts.push(text.slice(start, i));
    if (c === 0x0d && text.charCodeAt(i + 1) === 0x0a) i += 1;
    start = i + 1;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

/** `str.strip()` (whitespace only). */
export function strip(text: string): string {
  return text.trim();
}

/** `dict.fromkeys(items)`: the items once each, in first-seen order. */
export function unique<T>(items: Iterable<T>): T[] {
  return [...new Set(items)];
}

const ISO_RX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,6})\d*)?)?)?(Z|[+-]\d{2}(?::?\d{2}(?::?\d{2})?)?)?$/i;

/**
 * `datetime.fromisoformat` for the stamps GitHub and the caches write, as epoch microseconds in UTC. A stamp
 * without a zone is read as UTC, as the hub does. Null for anything that is not such a stamp.
 */
export function isoMicros(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const m = ISO_RX.exec(value.trim() === value ? value : "");
  if (!m) return null;
  const [, y, mo, d, h = "0", mi = "0", s = "0", frac = "", zone = ""] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(ms);
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) return null;
  let offsetS = 0;
  if (zone && zone.toUpperCase() !== "Z") {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(/:/g, "");
    offsetS =
      sign *
      (Number(digits.slice(0, 2)) * 3600 + Number(digits.slice(2, 4) || "0") * 60 + Number(digits.slice(4, 6) || "0"));
  }
  const micros = Number(frac.padEnd(6, "0") || "0");
  return (ms - offsetS * 1000) * 1000 + micros;
}

/** Whole days from `stamp` to `now` (Python's `timedelta.days`), never negative; null when unreadable. */
export function daysSince(stamp: unknown, now: Date): number | null {
  const at = isoMicros(typeof stamp === "string" ? stamp : pyStr(stamp));
  if (at === null) return null;
  const diff = now.getTime() * 1000 - at;
  return Math.max(0, Math.floor(diff / 86_400_000_000));
}

/** Python's comparison of str, int, float and bool (False < True). */
export function cmp(a: string | number | boolean, b: string | number | boolean): number {
  const x = typeof a === "boolean" ? Number(a) : a;
  const y = typeof b === "boolean" ? Number(b) : b;
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

/** Python's tuple comparison. */
export function cmpTuple(a: readonly (string | number | boolean)[], b: readonly (string | number | boolean)[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    const c = cmp(a[i] as string | number | boolean, b[i] as string | number | boolean);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

/** A record without the keys whose value is null or undefined (the hub's `if v is not None` filter). */
export function dropNone<T extends Loose>(value: T): T {
  const out: Loose = {};
  for (const [key, v] of Object.entries(value)) if (v !== null && v !== undefined) out[key] = v;
  return out as T;
}

/** A record without the keys whose value is falsy (the hub's `if v` filter). */
export function dropFalsy<T extends Loose>(value: T): T {
  const out: Loose = {};
  for (const [key, v] of Object.entries(value)) if (truthy(v)) out[key] = v;
  return out as T;
}

/** `str(x or "")` for a value read from GitHub. */
export function str(value: unknown): string {
  return truthy(value) ? pyStr(value) : "";
}

/** A regular expression source compiled case-insensitively, or null when it does not compile. */
export function compileI(source: string): RegExp | null {
  try {
    return new RegExp(source, "i");
  } catch {
    return null;
  }
}

/** Escape a literal for use inside a regular expression. */
export function escapeRx(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
