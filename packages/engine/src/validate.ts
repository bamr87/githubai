/**
 * The validators every surface applies before a value reaches a GitHub path, a label or a workflow input: a
 * repository as owner/name, a login, a label, a name, a dispatch field, a pull request reference, a positive id and
 * free text within bounds. The server applies them again whatever the client did.
 *
 * Ported from hub tools/console/core.py (`NAME_RX`, `FIELD_RX` :100-102, `NWO_RX`, `PR_REF_RX` :801),
 * tools/console/web/src/api/ghdirect.ts (`NWO_RX`, `LABEL_RX`, `FIELD_RX` :27-29, `labels`, `text`, `n`) and
 * tools/console/github_link.py (`_num`, `_text`, `_labels` :646-668). `NWO_RX` is the canonical copy of the pattern
 * the wire schema's `NwoSchema` uses.
 */
import { LOGIN_PATTERN, LOGIN_SOURCE, NWO_PATTERN } from "./schemas/common";

/** `owner/name`, as GitHub spells it; a name of `.` or `..` is refused (it would walk a URL path). */
export const NWO_RX: RegExp = NWO_PATTERN;
/** A user or organization login. */
export const LOGIN_RX: RegExp = LOGIN_PATTERN;
/** A repository or other short name. */
export const NAME_RX = /^[A-Za-z0-9._-]{1,64}$/;
/** A workflow-dispatch input value the page passes through (letters, digits and a few separators). */
export const FIELD_RX = /^[A-Za-z0-9._,/: -]{0,120}$/;
/** A pull request as owner/name#number. */
export const PR_REF_RX = new RegExp(`^${LOGIN_SOURCE}\\/(?!\\.\\.?#)[A-Za-z0-9._-]{1,100}#[0-9]{1,7}$`);
/** The longest label GitHub accepts. */
export const LABEL_MAX = 50;
/** The most labels one operation adds or removes. */
export const LABELS_MAX = 20;
/** The largest id a path may carry. */
export const ID_MAX = 10 ** 12;

/** A value a validator refused, with the field it names. The message never echoes the value. */
export class ValidationError extends Error {
  readonly field: string;
  constructor(field: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

export function isNwo(value: unknown): value is string {
  return typeof value === "string" && NWO_RX.test(value);
}

/** `[owner, name]` of a valid owner/name, or null. */
export function splitNwo(value: unknown): [owner: string, name: string] | null {
  if (!isNwo(value)) return null;
  const [owner, name] = value.split("/");
  return owner && name ? [owner, name] : null;
}

export function isLogin(value: unknown): value is string {
  return typeof value === "string" && LOGIN_RX.test(value);
}

/** A label: 1-50 characters, no control character. */
export function isLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > LABEL_MAX) return false;
  for (let i = 0; i < value.length; i += 1) if (value.charCodeAt(i) < 0x20) return false;
  return true;
}

export function isName(value: unknown): value is string {
  return typeof value === "string" && NAME_RX.test(value);
}

export function isField(value: unknown): value is string {
  return typeof value === "string" && FIELD_RX.test(value);
}

export function isPrRef(value: unknown): value is string {
  return typeof value === "string" && PR_REF_RX.test(value);
}

/** The owner/name, or a ValidationError. */
export function checkNwo(value: unknown, field = "repo"): string {
  if (!isNwo(value)) throw new ValidationError(field, `${field}: expected owner/name`);
  return value;
}

/** A positive id up to 10^12 (a run, issue, pull request or workflow number), from a number or a digit string. */
export function positiveId(value: unknown, field: string): number {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  if (!Number.isInteger(n)) throw new ValidationError(field, `${field} must be a number`);
  if (n <= 0 || n > ID_MAX) throw new ValidationError(field, `${field} is out of range`);
  return n;
}

/** Free text, trimmed, within `lo`-`hi` characters. */
export function boundedText(value: unknown, field: string, lo: number, hi: number): string {
  const s = String(value ?? "").trim();
  if (s.length < lo || s.length > hi) throw new ValidationError(field, `${field} must be ${lo}-${hi} characters`);
  return s;
}

/** Labels from a list or a comma-separated string: at most 20 names, each a valid label. */
export function labelList(value: unknown, field = "labels"): string[] {
  const items = Array.isArray(value) ? value : String(value ?? "").split(",");
  const out = items.map((x) => String(x).trim()).filter(Boolean);
  if (out.length > LABELS_MAX || !out.every(isLabel)) {
    throw new ValidationError(field, `${field}: at most ${LABELS_MAX} names, ${LABEL_MAX} characters each`);
  }
  return out;
}
