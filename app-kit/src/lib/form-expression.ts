/**
 * Form expression language: AST parsing with input bounds, static type and
 * reference checking, cycle detection, exact BigInt decimal arithmetic,
 * built-in text formats, linear-time regex subset matching and bounded
 * evaluation matching Core's `forms/domain/expression` contract.
 * Imports nothing from external packages so kit items stay self-contained.
 */

export const MAX_EXPRESSION_DEPTH = 32;
export const MAX_NODES_PER_EXPRESSION = 500;
export const MAX_NODES_PER_DEFINITION = 20_000;
export const MAX_PATTERN_BYTES = 256;
export const MAX_MATCH_INPUT_RUNES = 4_000;
export const MAX_REGEX_QUANTIFIER = 100;
export const MAX_ROUND_PLACES = 6;
export const MAX_FIELD_KEY_BYTES = 64;

export const MAX_DECIMAL_SIGNIFICANT_DIGITS = 15;
export const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;
export const MAX_DECIMAL_EXPONENT = 38;
export const MAX_DECIMAL_SCALE = 10;
export const MAX_DECIMAL_LITERAL_BYTES = 128;

export const MAX_INTERMEDIATE_SIGNIFICANT_DIGITS = 38;
export const MAX_INTERMEDIATE_EXPONENT = 38;
export const DIVISION_SCALE = 10;

// Scales UTF-8 pattern bytes * (input runes + 1) into evaluation work units.
export const REGEX_WORK_WEIGHT = 1;

// Four times the measured production-shaped maximum definition work.
export const MAX_EXPRESSION_WORK = 400_000;

export const OPERATORS = [
  'add',
  'and',
  'contains',
  'count',
  'div',
  'gt',
  'gte',
  'if',
  'in',
  'is',
  'isEmpty',
  'isNot',
  'lt',
  'lte',
  'matches',
  'mul',
  'not',
  'or',
  'round',
  'sub',
  'sum',
] as const;

export type OperatorName = (typeof OPERATORS)[number];

export type FormTextFormat = 'email' | 'phone' | 'postcode' | 'personnummer';

export type ExpressionErrorCode =
  | 'expression_invalid'
  | 'expression_too_deep'
  | 'expression_too_large'
  | 'pattern_too_long'
  | 'number_out_of_range'
  | 'invalid_integer'
  | 'invalid_decimal'
  | 'work_limit_exceeded';

export class ExpressionError extends Error {
  readonly code: ExpressionErrorCode;

  constructor(code: ExpressionErrorCode, message: string) {
    super(message);
    this.name = 'ExpressionError';
    this.code = code;
  }
}

/** Explicit work counter charged before each node and repeat instance read. */
export class ExpressionBudget {
  private usedCount = 0;
  readonly limit: number;

  constructor(limit: number = MAX_EXPRESSION_WORK) {
    this.limit = limit > 0 ? limit : MAX_EXPRESSION_WORK;
  }

  charge(n: number): void {
    if (n < 0) {
      throw new ExpressionError(
        'expression_invalid',
        'budget charge must be non-negative',
      );
    }
    if (n > this.limit - this.usedCount) {
      this.usedCount = this.limit + 1;
      throw new ExpressionError(
        'work_limit_exceeded',
        `expression evaluation work exceeds ${this.limit}`,
      );
    }
    this.usedCount += n;
  }

  get used(): number {
    return this.usedCount;
  }
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function getOwn<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record !== undefined && hasOwn(record, key) ? record[key] : undefined;
}

/** Validate UTF-8 encodability (no lone surrogates) and absence of NUL bytes, returning UTF-8 byte length or -1. */
function validateStringBytes(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code === 0) return -1;
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= s.length) return -1;
      const next = s.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return -1;
      bytes += 4;
      i++;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return -1;
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else bytes += 3;
  }
  return bytes;
}

/** Return the UTF-8 byte length of a valid string without NUL bytes, or -1 if invalid. */
export function utf8ByteLength(s: string): number {
  return validateStringBytes(s);
}

/** Count Unicode code points (runes) in a string. */
export function runeCount(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    count++;
  }
  return count;
}

function countRunesUpTo(s: string, limit: number): number {
  let count = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    count++;
    if (count > limit) return count;
  }
  return count;
}

/** Evaluation work units for matching a pattern of patternBytes UTF-8 bytes against inputRunes code points. */
export function regexWork(patternBytes: number, inputRunes: number): number {
  if (patternBytes <= 0 || inputRunes < 0) return 0;
  return REGEX_WORK_WEIGHT * patternBytes * (inputRunes + 1);
}

// Exact decimal arithmetic on scaled BigInt (coeff * 10^exp)

export interface ExactDecimal {
  readonly coeff: bigint;
  readonly exp: number;
}

export const DECIMAL_ZERO: ExactDecimal = { coeff: 0n, exp: 0 };

const MAX_SAFE_INTEGER_BIGINT = BigInt(MAX_SAFE_INTEGER);
const DECIMAL_SYNTAX = /^(-)?(\d*)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;

/** Strip trailing zeros from coeff so exp reflects the least significant non-zero digit. */
export function normalizeDecimal(d: ExactDecimal): ExactDecimal {
  if (d.coeff === 0n) return DECIMAL_ZERO;
  let coeff = d.coeff;
  let exp = d.exp;
  while (coeff % 10n === 0n) {
    coeff /= 10n;
    exp += 1;
  }
  return { coeff, exp };
}

/** Parse a decimal string without the 15-digit definition cap (for comparing large intermediate expectations). */
export function parseDecimalUnbounded(literal: string): ExactDecimal | null {
  if (literal.length === 0) return null;
  const match = DECIMAL_SYNTAX.exec(literal);
  if (!match || (!match[2] && !match[3])) return null;
  const negative = match[1] === '-';
  const intPart = match[2]!;
  const fracPart = match[3] ?? '';
  const expPart = match[4];

  let expVal = 0;
  if (expPart !== undefined) {
    expVal = Number(expPart);
    if (!Number.isSafeInteger(expVal)) return null;
  }

  const combined = intPart + fracPart;
  const trimmedLead = combined.replace(/^0+/, '');
  const trimmed = trimmedLead.replace(/0+$/, '');
  if (trimmed.length === 0) return DECIMAL_ZERO;

  const trailingZeros = trimmedLead.length - trimmed.length;
  const exp = expVal - fracPart.length + trailingZeros;
  const coeff = (negative ? -1n : 1n) * BigInt(trimmed);
  return { coeff, exp };
}

/** Parse a decimal string enforcing byte, syntax, significant-digit, scale and exponent caps. */
export function parseDecimalString(s: string): ExactDecimal | null {
  const result = decimalResult(s);
  return typeof result === 'string' ? null : result;
}

export function decimalResult(
  raw: unknown,
):
  | ExactDecimal
  | 'decimal_precision'
  | 'decimal_scale'
  | 'decimal_exponent'
  | null {
  if (
    typeof raw !== 'string' &&
    (typeof raw !== 'number' || !Number.isFinite(raw))
  )
    return null;
  const s = String(raw);
  if (s.length === 0 || s.length > MAX_DECIMAL_LITERAL_BYTES) return null;
  const match = DECIMAL_SYNTAX.exec(s);
  if (!match || (!match[2] && !match[3])) return null;

  const negative = match[1] === '-';
  const intPart = match[2]!;
  const fracPart = match[3] ?? '';
  const expPart = match[4];

  let expVal = 0;
  if (expPart !== undefined) {
    const parsedExp = Number(expPart);
    if (
      !Number.isSafeInteger(parsedExp) ||
      Math.abs(parsedExp) > MAX_DECIMAL_EXPONENT
    ) {
      return 'decimal_exponent';
    }
    expVal = parsedExp;
  }

  const combined = intPart + fracPart;
  const trimmedLead = combined.replace(/^0+/, '');
  const trimmed = trimmedLead.replace(/0+$/, '');
  if (trimmed.length > MAX_DECIMAL_SIGNIFICANT_DIGITS)
    return 'decimal_precision';
  if (trimmed.length === 0) return DECIMAL_ZERO;

  const trailingZeros = trimmedLead.length - trimmed.length;
  const scale = fracPart.length - trailingZeros - expVal;
  if (scale > MAX_DECIMAL_SCALE) return 'decimal_scale';
  if (trimmed.length - 1 - scale > MAX_DECIMAL_EXPONENT)
    return 'decimal_exponent';

  const coeff = (negative ? -1n : 1n) * BigInt(trimmed);
  return { coeff, exp: -scale };
}

export function parseDecimal(raw: unknown): ExactDecimal | null {
  const result = decimalResult(raw);
  return typeof result === 'string' ? null : result;
}

/** Parse a JSON number literal enforcing safe-integer and decimal literal caps. */
function parseNumberLiteral(raw: number): ExactDecimal {
  if (!Number.isFinite(raw)) {
    throw new ExpressionError(
      'number_out_of_range',
      `number literal must be finite and within ±${MAX_SAFE_INTEGER}`,
    );
  }
  if (Number.isInteger(raw)) {
    if (!Number.isSafeInteger(raw)) {
      throw new ExpressionError(
        'number_out_of_range',
        `integer literal must be within ±${MAX_SAFE_INTEGER}`,
      );
    }
    return normalizeDecimal({ coeff: BigInt(raw), exp: 0 });
  }
  const literal = Object.is(raw, -0) ? '0' : String(raw);
  const parsed = parseDecimalString(literal);
  if (!parsed) {
    throw new ExpressionError(
      'number_out_of_range',
      'decimal literal exceeds digit, scale or exponent bounds',
    );
  }
  if (isIntegerDecimal(parsed)) {
    const intVal = decimalToBigIntInteger(parsed);
    if (
      intVal === null ||
      intVal > MAX_SAFE_INTEGER_BIGINT ||
      intVal < -MAX_SAFE_INTEGER_BIGINT
    ) {
      throw new ExpressionError(
        'number_out_of_range',
        `integer literal must be within ±${MAX_SAFE_INTEGER}`,
      );
    }
  }
  return parsed;
}

export function isIntegerDecimal(d: ExactDecimal): boolean {
  const norm = normalizeDecimal(d);
  return norm.coeff === 0n || norm.exp >= 0;
}

function decimalToBigIntInteger(d: ExactDecimal): bigint | null {
  const norm = normalizeDecimal(d);
  if (norm.coeff === 0n) return 0n;
  if (norm.exp < 0) return null;
  if (norm.exp > MAX_INTERMEDIATE_EXPONENT) return null;
  return norm.coeff * 10n ** BigInt(norm.exp);
}

/** Return the safe JS integer represented by d, or null if not an integer within ±MAX_SAFE_INTEGER. */
export function decimalToSafeInteger(d: ExactDecimal): number | null {
  const val = decimalToBigIntInteger(d);
  if (
    val === null ||
    val > MAX_SAFE_INTEGER_BIGINT ||
    val < -MAX_SAFE_INTEGER_BIGINT
  ) {
    return null;
  }
  return Number(val);
}

/** Check intermediate significant-digit (38) and exponent (±38) bounds. */
export function withinIntermediateCaps(d: ExactDecimal): ExactDecimal | null {
  const norm = normalizeDecimal(d);
  if (norm.coeff === 0n) return DECIMAL_ZERO;
  const absDigits = (norm.coeff < 0n ? -norm.coeff : norm.coeff).toString();
  if (absDigits.length > MAX_INTERMEDIATE_SIGNIFICANT_DIGITS) return null;
  if (
    norm.exp > MAX_INTERMEDIATE_EXPONENT ||
    norm.exp < -MAX_INTERMEDIATE_EXPONENT
  ) {
    return null;
  }
  return norm;
}

export function addDecimals(
  a: ExactDecimal,
  b: ExactDecimal,
): ExactDecimal | null {
  const na = withinIntermediateCaps(a);
  if (!na) return null;
  const nb = withinIntermediateCaps(b);
  if (!nb) return null;
  if (na.coeff === 0n) return nb;
  if (nb.coeff === 0n) return na;
  const minExp = Math.min(na.exp, nb.exp);
  const aScaled = na.coeff * 10n ** BigInt(na.exp - minExp);
  const bScaled = nb.coeff * 10n ** BigInt(nb.exp - minExp);
  return withinIntermediateCaps({ coeff: aScaled + bScaled, exp: minExp });
}

export function subDecimals(
  a: ExactDecimal,
  b: ExactDecimal,
): ExactDecimal | null {
  return addDecimals(a, { coeff: -b.coeff, exp: b.exp });
}

export function mulDecimals(
  a: ExactDecimal,
  b: ExactDecimal,
): ExactDecimal | null {
  const na = withinIntermediateCaps(a);
  if (!na) return null;
  const nb = withinIntermediateCaps(b);
  if (!nb) return null;
  if (na.coeff === 0n || nb.coeff === 0n) return DECIMAL_ZERO;
  return withinIntermediateCaps({
    coeff: na.coeff * nb.coeff,
    exp: na.exp + nb.exp,
  });
}

/** Divide a by b to DIVISION_SCALE (10) decimal places, rounding half away from zero. */
export function divDecimals(
  a: ExactDecimal,
  b: ExactDecimal,
): ExactDecimal | null {
  if (b.coeff === 0n) return null;
  const na = withinIntermediateCaps(a);
  if (!na) return null;
  const nb = withinIntermediateCaps(b);
  if (!nb) return null;
  if (na.coeff === 0n) return DECIMAL_ZERO;

  const neg = na.coeff < 0n !== nb.coeff < 0n;
  let num = na.coeff < 0n ? -na.coeff : na.coeff;
  let den = nb.coeff < 0n ? -nb.coeff : nb.coeff;
  const shift = na.exp - nb.exp + DIVISION_SCALE;
  if (shift > 0) {
    num *= 10n ** BigInt(shift);
  } else if (shift < 0) {
    den *= 10n ** BigInt(-shift);
  }
  let q = num / den;
  const r = num % den;
  if (r * 2n >= den) {
    q += 1n;
  }
  if (neg && q !== 0n) {
    q = -q;
  }
  return withinIntermediateCaps({ coeff: q, exp: -DIVISION_SCALE });
}

/** Round d half away from zero to places (0..MAX_ROUND_PLACES) decimal places. */
export function roundDecimal(
  d: ExactDecimal,
  places: number,
): ExactDecimal | null {
  if (!Number.isInteger(places) || places < 0 || places > MAX_ROUND_PLACES) {
    return null;
  }
  const norm = withinIntermediateCaps(d);
  if (!norm) return null;
  if (norm.coeff === 0n) return DECIMAL_ZERO;
  if (norm.exp >= -places) return norm;

  const drop = -places - norm.exp;
  const neg = norm.coeff < 0n;
  const abs = neg ? -norm.coeff : norm.coeff;
  const divisor = 10n ** BigInt(drop);
  let q = abs / divisor;
  const r = abs % divisor;
  if (r * 2n >= divisor) {
    q += 1n;
  }
  if (neg && q !== 0n) {
    q = -q;
  }
  return withinIntermediateCaps({ coeff: q, exp: -places });
}

export function compareDecimals(a: ExactDecimal, b: ExactDecimal): -1 | 0 | 1 {
  const na = normalizeDecimal(a);
  const nb = normalizeDecimal(b);
  if (na.coeff === 0n && nb.coeff === 0n) return 0;
  if (na.coeff === 0n) return nb.coeff > 0n ? -1 : 1;
  if (nb.coeff === 0n) return na.coeff > 0n ? 1 : -1;

  const aNeg = na.coeff < 0n;
  const bNeg = nb.coeff < 0n;
  if (aNeg !== bNeg) return aNeg ? -1 : 1;

  const aAbs = aNeg ? -na.coeff : na.coeff;
  const bAbs = bNeg ? -nb.coeff : nb.coeff;
  const aMag = aAbs.toString().length + na.exp;
  const bMag = bAbs.toString().length + nb.exp;
  if (aMag !== bMag) {
    const absCmp = aMag < bMag ? -1 : 1;
    return aNeg ? (-absCmp as -1 | 1) : absCmp;
  }

  const minExp = Math.min(na.exp, nb.exp);
  const aScaled = aAbs * 10n ** BigInt(na.exp - minExp);
  const bScaled = bAbs * 10n ** BigInt(nb.exp - minExp);
  if (aScaled === bScaled) return 0;
  const absCmp = aScaled < bScaled ? -1 : 1;
  return aNeg ? (-absCmp as -1 | 1) : absCmp;
}

/** Format d in plain decimal notation without trailing fractional zeros, normalizing -0 to "0". */
export function formatDecimal(d: ExactDecimal): string {
  const norm = normalizeDecimal(d);
  if (norm.coeff === 0n) return '0';
  const neg = norm.coeff < 0n;
  const digits = (neg ? -norm.coeff : norm.coeff).toString();
  const sign = neg ? '-' : '';
  if (norm.exp >= 0) {
    return `${sign}${digits}${'0'.repeat(norm.exp)}`;
  }
  const scale = -norm.exp;
  if (digits.length <= scale) {
    return `${sign}0.${'0'.repeat(scale - digits.length)}${digits}`;
  }
  const split = digits.length - scale;
  return `${sign}${digits.slice(0, split)}.${digits.slice(split)}`;
}

// Calendar date, wall time and RFC 3339 timestamp helpers

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MIN_DATETIME_MS = Date.parse('0001-01-02T00:00:00Z');
const END_DATETIME_MS = Date.parse('9999-12-31T00:00:00Z');
const DATETIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function isValidCalendarDate(
  year: number,
  month: number,
  day: number,
): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  let maxDay = 31;
  if (month === 2) {
    maxDay = isLeapYear(year) ? 29 : 28;
  } else if (month === 4 || month === 6 || month === 9 || month === 11) {
    maxDay = 30;
  }
  return day <= maxDay;
}

/** Check whether a value is a valid calendar date in YYYY-MM-DD format. */
export function isValidDateString(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const match = DATE_PATTERN.exec(raw);
  if (!match) return false;
  return isValidCalendarDate(
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  );
}

/** Check whether a value is a valid 24-hour clock time in HH:MM format. */
export function isValidTimeString(raw: unknown): raw is string {
  return typeof raw === 'string' && TIME_PATTERN.test(raw);
}

/** Parse a strict RFC 3339 timestamp to exact epoch nanoseconds, or null when invalid. */
export function parseDateTimeNanos(raw: unknown): bigint | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const match = DATETIME_PATTERN.exec(raw);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const fracStr = match[7] ?? '';
  const tzPart = match[8]!;

  if (!isValidCalendarDate(year, month, day)) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  if (tzPart !== 'Z') {
    const sign = match[9] === '-' ? -1 : 1;
    const offHour = Number(match[10]);
    const offMin = Number(match[11]);
    if (offHour > 23 || offMin > 59) return null;
    offsetMinutes = sign * (offHour * 60 + offMin);
  }

  const instant = new Date(0);
  instant.setUTCFullYear(year, month - 1, day);
  instant.setUTCHours(hour, minute, second, 0);
  const utcMs = instant.getTime() - offsetMinutes * 60_000;
  if (utcMs < MIN_DATETIME_MS || utcMs >= END_DATETIME_MS) return null;

  const fracNanos = BigInt(fracStr.padEnd(9, '0'));
  return BigInt(utcMs) * 1_000_000n + fracNanos;
}

// Built-in text formats (email, phone, postcode, personnummer)

function isASCIIDigitCode(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isASCIIAlphaNumCode(code: number): boolean {
  return (
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39)
  );
}

const EMAIL_LOCAL_SPECIAL = new Set([
  '!',
  '#',
  '$',
  '%',
  '&',
  "'",
  '*',
  '+',
  '-',
  '/',
  '=',
  '?',
  '^',
  '_',
  '`',
  '{',
  '|',
  '}',
  '~',
  '.',
]);

function isValidEmail(s: string): boolean {
  if (s.length === 0 || s.length > 254) return false;
  const atIdx = s.indexOf('@');
  if (atIdx <= 0 || s.indexOf('@', atIdx + 1) !== -1) return false;
  const local = s.slice(0, atIdx);
  const domain = s.slice(atIdx + 1);

  if (
    local.length === 0 ||
    local[0] === '.' ||
    local[local.length - 1] === '.' ||
    local.includes('..')
  ) {
    return false;
  }
  for (let i = 0; i < local.length; i++) {
    const ch = local[i]!;
    if (
      !isASCIIAlphaNumCode(ch.charCodeAt(0)) &&
      !EMAIL_LOCAL_SPECIAL.has(ch)
    ) {
      return false;
    }
  }
  if (!domain.includes('.')) return false;
  const labels = domain.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (
      !isASCIIAlphaNumCode(label.charCodeAt(0)) ||
      !isASCIIAlphaNumCode(label.charCodeAt(label.length - 1))
    ) {
      return false;
    }
    for (let i = 0; i < label.length; i++) {
      const code = label.charCodeAt(i);
      if (!isASCIIAlphaNumCode(code) && code !== 0x2d) {
        return false;
      }
    }
  }
  return true;
}

function isValidPhone(s: string): boolean {
  if (s.length === 0) return false;
  const e164 = s[0] === '+';
  let start = 0;
  if (e164) {
    start = 1;
    if (s.length < 2) return false;
    const second = s.charCodeAt(1);
    if (second < 0x31 || second > 0x39) return false;
  }
  let digitCount = 0;
  let firstDigit = 0;
  let prevSep = false;
  for (let i = start; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (isASCIIDigitCode(code)) {
      if (digitCount === 0) firstDigit = code;
      digitCount++;
      prevSep = false;
      continue;
    }
    if (code === 0x20 || code === 0x2d) {
      if (digitCount === 0 || prevSep || i === s.length - 1) return false;
      prevSep = true;
      continue;
    }
    return false;
  }
  if (e164) {
    return (
      digitCount >= 8 &&
      digitCount <= 15 &&
      firstDigit >= 0x31 &&
      firstDigit <= 0x39
    );
  }
  return firstDigit === 0x30 && digitCount >= 7 && digitCount <= 13;
}

function allASCIIDigits(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    if (!isASCIIDigitCode(s.charCodeAt(i))) return false;
  }
  return true;
}

function isValidPostcode(s: string): boolean {
  if (s.length === 5) return allASCIIDigits(s);
  if (s.length === 6) {
    return (
      allASCIIDigits(s.slice(0, 3)) &&
      s[3] === ' ' &&
      allASCIIDigits(s.slice(4))
    );
  }
  return false;
}

function luhnValid(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let value = digits.charCodeAt(digits.length - 1 - i) - 0x30;
    if (i % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
  }
  return sum % 10 === 0;
}

function isValidPersonnummer(s: string): boolean {
  let hasCentury = false;
  let century = 0;
  let sep = '';
  let ten = '';

  switch (s.length) {
    case 10:
      if (!allASCIIDigits(s)) return false;
      ten = s;
      break;
    case 11:
      if (s[6] !== '-' && s[6] !== '+') return false;
      if (!allASCIIDigits(s.slice(0, 6)) || !allASCIIDigits(s.slice(7))) {
        return false;
      }
      sep = s[6];
      ten = s.slice(0, 6) + s.slice(7);
      break;
    case 12:
      if (!allASCIIDigits(s)) return false;
      hasCentury = true;
      century = Number(s.slice(0, 2));
      ten = s.slice(2);
      break;
    case 13:
      if (s[8] !== '-') return false;
      if (!allASCIIDigits(s.slice(0, 8)) || !allASCIIDigits(s.slice(9))) {
        return false;
      }
      hasCentury = true;
      century = Number(s.slice(0, 2));
      ten = s.slice(2, 8) + s.slice(9);
      break;
    default:
      return false;
  }

  if (!luhnValid(ten)) return false;

  const yy = Number(ten.slice(0, 2));
  const month = Number(ten.slice(2, 4));
  const rawDay = Number(ten.slice(4, 6));
  const day = rawDay > 60 ? rawDay - 60 : rawDay;
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;

  if (hasCentury) {
    const year = century * 100 + yy;
    return year >= 1 && isValidCalendarDate(year, month, day);
  }
  if (sep === '+') {
    return (
      isValidCalendarDate(1800 + yy, month, day) ||
      isValidCalendarDate(1900 + yy, month, day)
    );
  }
  return (
    isValidCalendarDate(1900 + yy, month, day) ||
    isValidCalendarDate(2000 + yy, month, day)
  );
}

/** Validate a text value against one of the built-in formats without normalizing input. */
export function checkFormat(format: FormTextFormat, value: string): boolean {
  switch (format) {
    case 'email':
      return isValidEmail(value);
    case 'phone':
      return isValidPhone(value);
    case 'postcode':
      return isValidPostcode(value);
    case 'personnummer':
      return isValidPersonnummer(value);
    default:
      return false;
  }
}

// Shared regex subset: hand parser, canonical JS source, and Thompson NFA

type RegexAst =
  | { kind: 'empty' }
  | { kind: 'lit'; cp: number }
  | { kind: 'dot' }
  | { kind: 'class'; negated: boolean; ranges: [number, number][] }
  | { kind: 'seq'; items: RegexAst[] }
  | { kind: 'alt'; branches: RegexAst[] }
  | { kind: 'quant'; child: RegexAst; min: number; max: number | null };

interface ParsedRegexNode {
  ast: RegexAst;
  js: string;
  hasQuantifier: boolean;
  hasAlternation: boolean;
  empty: boolean;
}

const DIGIT_RANGES: [number, number][] = [[0x30, 0x39]];
const WORD_RANGES: [number, number][] = [
  [0x30, 0x39],
  [0x41, 0x5a],
  [0x5f, 0x5f],
  [0x61, 0x7a],
];

const JS_SYNTAX_ESCAPES = new Set([
  '\\',
  '.',
  '*',
  '+',
  '?',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  '^',
  '$',
]);

function escapeJsOutsideClass(ch: string): string {
  if (JS_SYNTAX_ESCAPES.has(ch)) return `\\${ch}`;
  if (ch === '\t') return '\\t';
  if (ch === '\n') return '\\n';
  if (ch === '\r') return '\\r';
  return ch;
}

function escapeJsInClass(ch: string): string {
  if (ch === '\\' || ch === ']' || ch === '-' || ch === '^') return `\\${ch}`;
  if (ch === '\t') return '\\t';
  if (ch === '\n') return '\\n';
  if (ch === '\r') return '\\r';
  return ch;
}

class RegexSubsetParser {
  private readonly src: string;
  private pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private readCodePoint(): { cp: number; ch: string } {
    const cp = this.src.codePointAt(this.pos)!;
    const width = cp > 0xffff ? 2 : 1;
    const ch = this.src.slice(this.pos, this.pos + width);
    this.pos += width;
    return { cp, ch };
  }

  parseAll(): { node: ParsedRegexNode } | { reason: string } {
    const res = this.parseAlternation(false);
    if ('reason' in res) return res;
    if (this.pos !== this.src.length) {
      return {
        reason:
          'pattern has an unmatched closing parenthesis; check group nesting',
      };
    }
    return res;
  }

  private parseAlternation(
    inGroup: boolean,
  ): { node: ParsedRegexNode } | { reason: string } {
    const first = this.parseSequence(inGroup);
    if ('reason' in first) return first;

    const branches: RegexAst[] = [first.node.ast];
    const jsParts: string[] = [first.node.js];
    let hasQuantifier = first.node.hasQuantifier;
    let hasAlternation = first.node.hasAlternation;
    let empty = first.node.empty;

    while (this.pos < this.src.length && this.src[this.pos] === '|') {
      this.pos++;
      const branch = this.parseSequence(inGroup);
      if ('reason' in branch) return branch;
      branches.push(branch.node.ast);
      jsParts.push(branch.node.js);
      hasAlternation = true;
      hasQuantifier = hasQuantifier || branch.node.hasQuantifier;
      empty = empty && branch.node.empty;
    }

    if (branches.length === 1) {
      return first;
    }
    return {
      node: {
        ast: { kind: 'alt', branches },
        js: jsParts.join('|'),
        hasQuantifier,
        hasAlternation,
        empty,
      },
    };
  }

  private parseSequence(
    inGroup: boolean,
  ): { node: ParsedRegexNode } | { reason: string } {
    const items: RegexAst[] = [];
    let js = '';
    let hasQuantifier = false;
    let hasAlternation = false;
    let empty = true;

    while (this.pos < this.src.length) {
      const ch = this.src[this.pos]!;
      if (ch === '|') break;
      if (ch === ')') {
        if (inGroup) break;
        return {
          reason:
            'pattern has an unmatched closing parenthesis; check group nesting',
        };
      }
      const atomRes = this.parseAtom();
      if ('reason' in atomRes) return atomRes;
      const quantRes = this.parseQuantifier(atomRes.node);
      if ('reason' in quantRes) return quantRes;

      const q = quantRes.node;
      if (q.ast.kind !== 'empty') {
        items.push(q.ast);
      }
      js += q.js;
      empty = empty && q.empty;
      hasQuantifier = hasQuantifier || q.hasQuantifier;
      hasAlternation = hasAlternation || q.hasAlternation;
    }

    const ast: RegexAst =
      items.length === 0
        ? { kind: 'empty' }
        : items.length === 1
          ? items[0]!
          : { kind: 'seq', items };

    return {
      node: { ast, js, hasQuantifier, hasAlternation, empty },
    };
  }

  private parseAtom(): { node: ParsedRegexNode } | { reason: string } {
    const ch = this.src[this.pos]!;
    switch (ch) {
      case '^':
      case '$':
        return {
          reason:
            'anchors (^, $, \\A, \\z) are not supported; matches already checks the whole value',
        };
      case '*':
      case '+':
      case '?':
        return {
          reason:
            'quantifier has nothing to repeat; place it after a character, class or group',
        };
      case '{':
        if (this.looksLikeQuantifier()) {
          return {
            reason:
              'quantifier has nothing to repeat; place it after a character, class or group',
          };
        }
        this.pos++;
        return {
          node: {
            ast: { kind: 'lit', cp: 0x7b },
            js: '\\{',
            hasQuantifier: false,
            hasAlternation: false,
            empty: false,
          },
        };
      case '.':
        this.pos++;
        return {
          node: {
            ast: { kind: 'dot' },
            js: '[^\\n]',
            hasQuantifier: false,
            hasAlternation: false,
            empty: false,
          },
        };
      case '(':
        return this.parseGroup();
      case '[':
        return this.parseCharClass();
      case '\\':
        return this.parseEscapeOutsideClass();
      default: {
        const { cp, ch: charStr } = this.readCodePoint();
        return {
          node: {
            ast: { kind: 'lit', cp },
            js: escapeJsOutsideClass(charStr),
            hasQuantifier: false,
            hasAlternation: false,
            empty: false,
          },
        };
      }
    }
  }

  private parseGroup(): { node: ParsedRegexNode } | { reason: string } {
    this.pos++; // consume '('
    let nonCapturing = false;
    if (this.pos < this.src.length && this.src[this.pos] === '?') {
      this.pos++; // consume '?'
      if (this.pos >= this.src.length) {
        return {
          reason: 'incomplete group construct; use (...) or (?:...) instead',
        };
      }
      const marker = this.src[this.pos]!;
      switch (marker) {
        case ':':
          this.pos++;
          nonCapturing = true;
          break;
        case '=':
        case '!':
          return {
            reason:
              'lookaround is not supported; write a simpler pattern or use a logical rule instead',
          };
        case '<':
          if (
            this.pos + 1 < this.src.length &&
            (this.src[this.pos + 1] === '=' || this.src[this.pos + 1] === '!')
          ) {
            return {
              reason:
                'lookaround is not supported; write a simpler pattern or use a logical rule instead',
            };
          }
          return {
            reason:
              'named groups are not supported; use a plain group (...) or (?:...) instead',
          };
        case 'P':
          return {
            reason:
              'named groups are not supported; use a plain group (...) or (?:...) instead',
          };
        default:
          return {
            reason:
              'inline flags are not supported; write explicit character classes such as [Aa] instead',
          };
      }
    }

    const inner = this.parseAlternation(true);
    if ('reason' in inner) return inner;
    if (this.pos >= this.src.length || this.src[this.pos] !== ')') {
      return {
        reason: "pattern has an unclosed group; add the matching ')'",
      };
    }
    this.pos++; // consume ')'
    return {
      node: {
        ...inner.node,
        js: nonCapturing ? `(?:${inner.node.js})` : `(${inner.node.js})`,
      },
    };
  }

  private parseCharClass(): { node: ParsedRegexNode } | { reason: string } {
    this.pos++; // consume '['
    let negated = false;
    if (this.pos < this.src.length && this.src[this.pos] === '^') {
      negated = true;
      this.pos++;
    }

    const ranges: [number, number][] = [];
    const jsParts: string[] = [];

    type ClassAtom =
      | { kind: 'single'; cp: number; js: string }
      | { kind: 'shorthand'; ranges: [number, number][]; js: string };

    const readClassAtom = (): { atom: ClassAtom } | { reason: string } => {
      const ch = this.src[this.pos]!;
      if (
        ch === '[' &&
        this.pos + 1 < this.src.length &&
        this.src[this.pos + 1] === ':'
      ) {
        return {
          reason:
            'POSIX character classes ([:...:]) are not supported; use explicit character ranges such as [A-Za-z] instead',
        };
      }
      if (ch === '\\') {
        const esc = this.parseEscapeChar();
        if ('reason' in esc) return esc;
        if (esc.kind === 'digit') {
          return {
            atom: { kind: 'shorthand', ranges: DIGIT_RANGES, js: '0-9' },
          };
        }
        if (esc.kind === 'word') {
          return {
            atom: {
              kind: 'shorthand',
              ranges: WORD_RANGES,
              js: '0-9A-Za-z_',
            },
          };
        }
        return {
          atom: {
            kind: 'single',
            cp: esc.cp,
            js: escapeJsInClass(esc.ch),
          },
        };
      }
      const { cp, ch: charStr } = this.readCodePoint();
      return {
        atom: {
          kind: 'single',
          cp,
          js: escapeJsInClass(charStr),
        },
      };
    };

    let first = true;
    while (this.pos < this.src.length) {
      if (this.src[this.pos] === ']' && !first) {
        this.pos++;
        return {
          node: {
            ast: { kind: 'class', negated, ranges },
            js: `[${negated ? '^' : ''}${jsParts.join('')}]`,
            hasQuantifier: false,
            hasAlternation: false,
            empty: false,
          },
        };
      }
      first = false;

      const startRes = readClassAtom();
      if ('reason' in startRes) return startRes;
      const startAtom = startRes.atom;

      // Range: <single>-<single> when '-' is not immediately followed by ']'.
      // A shorthand like \d or \w followed by '-' treats '-' as a literal (matching RE2).
      if (
        startAtom.kind === 'single' &&
        this.pos < this.src.length &&
        this.src[this.pos] === '-' &&
        this.pos + 1 < this.src.length &&
        this.src[this.pos + 1] !== ']'
      ) {
        this.pos++; // consume '-'
        const endRes = readClassAtom();
        if ('reason' in endRes) return endRes;
        const endAtom = endRes.atom;
        if (endAtom.kind !== 'single') {
          return {
            reason:
              'pattern has invalid regular expression syntax; check brackets, groups and quantifiers',
          };
        }
        if (startAtom.cp > endAtom.cp) {
          return {
            reason:
              'pattern has invalid regular expression syntax; check brackets, groups and quantifiers',
          };
        }
        ranges.push([startAtom.cp, endAtom.cp]);
        jsParts.push(`${startAtom.js}-${endAtom.js}`);
        continue;
      }

      if (startAtom.kind === 'shorthand') {
        ranges.push(...startAtom.ranges);
        jsParts.push(startAtom.js);
      } else {
        ranges.push([startAtom.cp, startAtom.cp]);
        jsParts.push(startAtom.js);
      }
    }

    return {
      reason: "pattern has an unclosed character class; add the matching ']'",
    };
  }

  private parseEscapeOutsideClass():
    | { node: ParsedRegexNode }
    | { reason: string } {
    const esc = this.parseEscapeChar();
    if ('reason' in esc) return esc;
    if (esc.kind === 'digit') {
      return {
        node: {
          ast: { kind: 'class', negated: false, ranges: DIGIT_RANGES },
          js: '[0-9]',
          hasQuantifier: false,
          hasAlternation: false,
          empty: false,
        },
      };
    }
    if (esc.kind === 'word') {
      return {
        node: {
          ast: { kind: 'class', negated: false, ranges: WORD_RANGES },
          js: '[0-9A-Za-z_]',
          hasQuantifier: false,
          hasAlternation: false,
          empty: false,
        },
      };
    }
    return {
      node: {
        ast: { kind: 'lit', cp: esc.cp },
        js: escapeJsOutsideClass(esc.ch),
        hasQuantifier: false,
        hasAlternation: false,
        empty: false,
      },
    };
  }

  private parseEscapeChar():
    | { kind: 'digit' }
    | { kind: 'word' }
    | { kind: 'lit'; cp: number; ch: string }
    | { reason: string } {
    this.pos++; // consume '\'
    if (this.pos >= this.src.length) {
      return {
        reason: 'pattern ends with a trailing backslash; escape it as \\\\',
      };
    }
    const { cp, ch } = this.readCodePoint();
    switch (ch) {
      case 'd':
        return { kind: 'digit' };
      case 'w':
        return { kind: 'word' };
      case 't':
        return { kind: 'lit', cp: 0x09, ch: '\t' };
      case 'n':
        return { kind: 'lit', cp: 0x0a, ch: '\n' };
      case 'r':
        return { kind: 'lit', cp: 0x0d, ch: '\r' };
      case '\\':
      case '.':
      case '*':
      case '+':
      case '?':
      case '(':
      case ')':
      case '[':
      case ']':
      case '{':
      case '}':
      case '|':
      case '^':
      case '$':
      case '/':
      case '-':
        return { kind: 'lit', cp, ch };
      case 's':
      case 'S':
        return {
          reason:
            'whitespace shorthand (\\s/\\S) is not supported; write a literal space or a character class such as [ \\t] instead',
        };
      case 'b':
      case 'B':
        return {
          reason:
            'word boundaries (\\b/\\B) are not supported; matches already checks the whole value',
        };
      case 'A':
      case 'z':
      case 'Z':
        return {
          reason:
            'anchors (^, $, \\A, \\z) are not supported; matches already checks the whole value',
        };
      case 'p':
      case 'P':
        return {
          reason:
            'Unicode property classes (\\p/\\P) are not supported; use explicit character ranges such as [A-Za-zÅÄÖåäö] instead',
        };
      case 'D':
      case 'W':
        return {
          reason:
            'negated shorthand (\\D/\\W) is not supported; use [^0-9] or [^0-9A-Za-z_] instead',
        };
      case '1':
      case '2':
      case '3':
      case '4':
      case '5':
      case '6':
      case '7':
      case '8':
      case '9':
      case 'k':
        return {
          reason:
            'backreferences are not supported; repeat the pattern or use a logical rule instead',
        };
      default:
        return {
          reason: `escape sequence \\${ch} is not supported; write the literal character or a supported class such as \\d or \\w`,
        };
    }
  }

  private parseQuantifier(
    atom: ParsedRegexNode,
  ): { node: ParsedRegexNode } | { reason: string } {
    if (this.pos >= this.src.length) return { node: atom };
    const ch = this.src[this.pos]!;
    let min = 0;
    let max: number | null = null;
    let quantJs = '';
    let literalSuffix: string | null = null;

    if (ch === '*') {
      this.pos++;
      min = 0;
      max = null;
      quantJs = '*';
    } else if (ch === '+') {
      this.pos++;
      min = 1;
      max = null;
      quantJs = '+';
    } else if (ch === '?') {
      this.pos++;
      min = 0;
      max = 1;
      quantJs = '?';
    } else if (ch === '{' && this.looksLikeQuantifier()) {
      const brace = this.parseBraceQuantifier();
      if ('reason' in brace) return brace;
      min = brace.min;
      max = brace.max;
      quantJs = brace.js;
      literalSuffix = brace.literalSuffix;
    } else {
      return { node: atom };
    }

    if (this.pos < this.src.length && this.src[this.pos] === '?') {
      return {
        reason:
          'lazy quantifiers (*?, +?, ??) are not supported; use greedy quantifiers (*, +, ?) instead',
      };
    }
    if (
      this.pos < this.src.length &&
      (this.src[this.pos] === '*' ||
        this.src[this.pos] === '+' ||
        this.src[this.pos] === '{')
    ) {
      return {
        reason:
          'nested quantifiers are not supported; rewrite the pattern without repeating a repeated expression',
      };
    }
    if (atom.empty) {
      return {
        reason:
          'quantifier cannot repeat an empty group; put characters inside the group',
      };
    }
    if (atom.hasQuantifier) {
      return {
        reason:
          'nested quantifiers are not supported; rewrite the pattern without repeating a repeated group',
      };
    }
    if (atom.hasAlternation) {
      return {
        reason:
          'quantified alternation is not supported; use a character class such as [ab]+ instead',
      };
    }

    // RE2 rejects leading zeros on multi-digit brace bounds and matches the braces literally.
    if (literalSuffix !== null) {
      const items: RegexAst[] = [atom.ast];
      let suffixJs = '';
      for (let i = 0; i < literalSuffix.length; i++) {
        const c = literalSuffix[i]!;
        items.push({ kind: 'lit', cp: c.charCodeAt(0) });
        suffixJs += escapeJsOutsideClass(c);
      }
      return {
        node: {
          ast: { kind: 'seq', items },
          js: `${atom.js}${suffixJs}`,
          hasQuantifier: true,
          hasAlternation: false,
          empty: false,
        },
      };
    }

    return {
      node: {
        ast: { kind: 'quant', child: atom.ast, min, max },
        js: `${atom.js}${quantJs}`,
        hasQuantifier: true,
        hasAlternation: false,
        empty: false,
      },
    };
  }

  private looksLikeQuantifier(): boolean {
    if (this.pos >= this.src.length || this.src[this.pos] !== '{') {
      return false;
    }
    let i = this.pos + 1;
    const start = i;
    while (i < this.src.length && isASCIIDigitCode(this.src.charCodeAt(i))) {
      i++;
    }
    if (i === start) return false;
    if (i < this.src.length && this.src[i] === '}') return true;
    if (i < this.src.length && this.src[i] === ',') {
      i++;
      while (i < this.src.length && isASCIIDigitCode(this.src.charCodeAt(i))) {
        i++;
      }
      return i < this.src.length && this.src[i] === '}';
    }
    return false;
  }

  private parseBraceQuantifier():
    | {
        min: number;
        max: number | null;
        js: string;
        literalSuffix: string | null;
      }
    | { reason: string } {
    const startPos = this.pos;
    this.pos++; // consume '{'
    const minRes = this.readSmallUint();
    if (minRes === null) {
      return {
        reason: `quantifier bound exceeds ${MAX_REGEX_QUANTIFIER}; use a bound of at most ${MAX_REGEX_QUANTIFIER}`,
      };
    }
    if (this.pos < this.src.length && this.src[this.pos] === '}') {
      this.pos++;
      return {
        min: minRes.val,
        max: minRes.val,
        js: `{${minRes.val}}`,
        literalSuffix: minRes.leadingZero
          ? this.src.slice(startPos, this.pos)
          : null,
      };
    }
    if (this.pos >= this.src.length || this.src[this.pos] !== ',') {
      return { reason: 'invalid quantifier syntax; use {n} or {n,m}' };
    }
    this.pos++; // consume ','
    if (this.pos < this.src.length && this.src[this.pos] === '}') {
      this.pos++;
      return {
        min: minRes.val,
        max: null,
        js: `{${minRes.val},}`,
        literalSuffix: minRes.leadingZero
          ? this.src.slice(startPos, this.pos)
          : null,
      };
    }
    const maxRes = this.readSmallUint();
    if (maxRes === null) {
      return {
        reason: `quantifier bound exceeds ${MAX_REGEX_QUANTIFIER}; use a bound of at most ${MAX_REGEX_QUANTIFIER}`,
      };
    }
    if (this.pos >= this.src.length || this.src[this.pos] !== '}') {
      return { reason: 'invalid quantifier syntax; use {n} or {n,m}' };
    }
    this.pos++; // consume '}'
    if (minRes.val > maxRes.val) {
      return {
        reason: 'quantifier minimum exceeds maximum; write {n,m} with n <= m',
      };
    }
    return {
      min: minRes.val,
      max: maxRes.val,
      js: `{${minRes.val},${maxRes.val}}`,
      literalSuffix:
        minRes.leadingZero || maxRes.leadingZero
          ? this.src.slice(startPos, this.pos)
          : null,
    };
  }

  private readSmallUint(): { val: number; leadingZero: boolean } | null {
    const start = this.pos;
    let val = 0;
    while (
      this.pos < this.src.length &&
      isASCIIDigitCode(this.src.charCodeAt(this.pos))
    ) {
      val = val * 10 + (this.src.charCodeAt(this.pos) - 0x30);
      if (val > MAX_REGEX_QUANTIFIER) return null;
      this.pos++;
    }
    const leadingZero = this.pos - start >= 2 && this.src[start] === '0';
    return { val, leadingZero };
  }
}

type NfaState =
  | { op: 'match' }
  | { op: 'split'; out1: number; out2: number }
  | { op: 'lit'; cp: number; out: number }
  | { op: 'dot'; out: number }
  | {
      op: 'class';
      negated: boolean;
      ranges: readonly [number, number][];
      out: number;
    };

interface CompiledRegex {
  source: string;
  states: NfaState[];
  start: number;
}

function compileNfa(ast: RegexAst, source: string): CompiledRegex {
  const states: NfaState[] = [{ op: 'match' }];
  const push = (state: NfaState): number => {
    states.push(state);
    return states.length - 1;
  };

  const emit = (node: RegexAst, next: number): number => {
    switch (node.kind) {
      case 'empty':
        return next;
      case 'lit':
        return push({ op: 'lit', cp: node.cp, out: next });
      case 'dot':
        return push({ op: 'dot', out: next });
      case 'class':
        return push({
          op: 'class',
          negated: node.negated,
          ranges: node.ranges,
          out: next,
        });
      case 'seq': {
        let cur = next;
        for (let i = node.items.length - 1; i >= 0; i--) {
          cur = emit(node.items[i]!, cur);
        }
        return cur;
      }
      case 'alt': {
        if (node.branches.length === 0) return next;
        let cur = emit(node.branches[node.branches.length - 1]!, next);
        for (let i = node.branches.length - 2; i >= 0; i--) {
          const branchStart = emit(node.branches[i]!, next);
          cur = push({ op: 'split', out1: branchStart, out2: cur });
        }
        return cur;
      }
      case 'quant': {
        let cur = next;
        if (node.max === null) {
          const loopIdx = push({ op: 'split', out1: -1, out2: next });
          const bodyStart = emit(node.child, loopIdx);
          (
            states[loopIdx] as { op: 'split'; out1: number; out2: number }
          ).out1 = bodyStart;
          cur = loopIdx;
        } else {
          for (let i = 0; i < node.max - node.min; i++) {
            const bodyStart = emit(node.child, cur);
            cur = push({ op: 'split', out1: bodyStart, out2: next });
          }
        }
        for (let i = 0; i < node.min; i++) {
          cur = emit(node.child, cur);
        }
        return cur;
      }
    }
  };

  const start = emit(ast, 0);
  return { source, states, start };
}

function matchClassRanges(
  ranges: readonly [number, number][],
  negated: boolean,
  cp: number,
): boolean {
  let matched = false;
  for (let i = 0; i < ranges.length; i++) {
    const [lo, hi] = ranges[i]!;
    if (cp >= lo && cp <= hi) {
      matched = true;
      break;
    }
  }
  return negated ? !matched : matched;
}

/** Run the Thompson NFA in guaranteed O(states * runes) linear time. */
function runNfa(compiled: CompiledRegex, value: string): boolean {
  const { states, start } = compiled;
  const visited = new Int32Array(states.length);
  const stack: number[] = [];
  let gen = 1;

  const addState = (idx: number, list: number[], mark: number): void => {
    stack.length = 0;
    stack.push(idx);
    while (stack.length > 0) {
      const s = stack.pop()!;
      if (visited[s] === mark) continue;
      visited[s] = mark;
      const st = states[s]!;
      if (st.op === 'split') {
        stack.push(st.out2, st.out1);
      } else {
        list.push(s);
      }
    }
  };

  let curr: number[] = [];
  let next: number[] = [];
  addState(start, curr, gen);

  for (let i = 0; i < value.length;) {
    if (curr.length === 0) return false;
    const cp = value.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;

    gen++;
    next.length = 0;
    for (let j = 0; j < curr.length; j++) {
      const st = states[curr[j]!]!;
      if (st.op === 'lit') {
        if (st.cp === cp) addState(st.out, next, gen);
      } else if (st.op === 'dot') {
        if (cp !== 0x0a) addState(st.out, next, gen);
      } else if (st.op === 'class') {
        if (matchClassRanges(st.ranges, st.negated, cp)) {
          addState(st.out, next, gen);
        }
      }
    }
    const swap = curr;
    curr = next;
    next = swap;
  }

  for (let j = 0; j < curr.length; j++) {
    if (states[curr[j]!]!.op === 'match') return true;
  }
  return false;
}

const MAX_COMPILED_REGEX_CACHE = 256;
const regexCache = new Map<string, CompiledRegex | string>();

function compileRegexInternal(pattern: string): CompiledRegex | string {
  const cached = regexCache.get(pattern);
  if (cached !== undefined) return cached;

  let result: CompiledRegex | string;
  if (pattern.length === 0) {
    result = 'pattern must not be empty; write the characters to match';
  } else {
    const bytes = validateStringBytes(pattern);
    if (bytes < 0) {
      result = 'pattern must be valid UTF-8 without NUL characters';
    } else if (bytes > MAX_PATTERN_BYTES) {
      result = `pattern exceeds ${MAX_PATTERN_BYTES} bytes; shorten the pattern`;
    } else {
      const parser = new RegexSubsetParser(pattern);
      const parsed = parser.parseAll();
      if ('reason' in parsed) {
        result = parsed.reason;
      } else {
        const canonicalJs = `^(?:${parsed.node.js})$`;
        try {
          // Verify the emitted canonical JS pattern compiles under Unicode mode.
          new RegExp(canonicalJs, 'u');
          result = compileNfa(parsed.node.ast, canonicalJs);
        } catch {
          result =
            'pattern has invalid regular expression syntax; check brackets, groups and quantifiers';
        }
      }
    }
  }

  if (regexCache.size >= MAX_COMPILED_REGEX_CACHE) {
    regexCache.clear();
  }
  regexCache.set(pattern, result);
  return result;
}

/** Check whether pattern belongs to the shared RE2/JavaScript regex subset. */
export function checkRegex(
  pattern: string,
): { ok: true; source: string } | { ok: false; reason: string } {
  const res = compileRegexInternal(pattern);
  if (typeof res === 'string') {
    return { ok: false, reason: res };
  }
  return { ok: true, source: res.source };
}

/** Match value in full against pattern under the shared regex subset. */
export function matchRegex(pattern: string, value: string): boolean {
  return matchRegexWithBudget(pattern, value);
}

function matchRegexWithLimit(
  pattern: string,
  value: string,
  maxRunes: number,
  budget?: ExpressionBudget,
): boolean {
  const effectiveCap =
    maxRunes >= 0 && maxRunes < MAX_MATCH_INPUT_RUNES
      ? maxRunes
      : MAX_MATCH_INPUT_RUNES;
  const runes = countRunesUpTo(value, effectiveCap);
  if (runes > effectiveCap) return false;
  const patternBytes = validateStringBytes(pattern);
  if (patternBytes < 0) return false;
  if (budget) {
    budget.charge(regexWork(patternBytes, runes));
  }
  const compiled = compileRegexInternal(pattern);
  if (typeof compiled === 'string') return false;
  return runNfa(compiled, value);
}

/**
 * Match value in full against pattern under the shared regex subset, charging
 * regexWork(utf8Bytes(pattern), actualRunes) to budget before matching.
 */
export function matchRegexWithBudget(
  pattern: string,
  value: string,
  budget?: ExpressionBudget,
): boolean {
  return matchRegexWithLimit(pattern, value, MAX_MATCH_INPUT_RUNES, budget);
}

// Expression AST, parsing, reference collection and node counting

export type CompareOp =
  | 'is'
  | 'isNot'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'contains'
  | 'matches'
  | 'isEmpty';

const COMPARE_OPS = new Set<string>([
  'is',
  'isNot',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'contains',
  'matches',
  'isEmpty',
]);

function isCompareOp(key: string): key is CompareOp {
  return COMPARE_OPS.has(key);
}

export interface FieldRef {
  readonly field: string;
  readonly item: string;
}

export type EvalValue =
  | { readonly kind: 'empty' }
  | { readonly kind: 'decimal'; readonly value: ExactDecimal }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'boolean'; readonly value: boolean }
  | { readonly kind: 'date'; readonly value: string }
  | { readonly kind: 'time'; readonly value: string }
  | {
      readonly kind: 'datetime';
      readonly value: string;
      readonly nanos: bigint;
    }
  | { readonly kind: 'choices'; readonly value: readonly string[] }
  | { readonly kind: 'list'; readonly length: number }
  | { readonly kind: 'imageMarks' }
  | { readonly kind: 'files'; readonly count: number };

export const EMPTY_VALUE: EvalValue = { kind: 'empty' };

export function decimalValue(value: ExactDecimal): EvalValue {
  return { kind: 'decimal', value };
}

export function textValue(value: string): EvalValue {
  if (value === '') return EMPTY_VALUE;
  return { kind: 'text', value };
}

export function boolValue(value: boolean): EvalValue {
  return { kind: 'boolean', value };
}

export function dateValue(value: string): EvalValue {
  if (value === '') return EMPTY_VALUE;
  return { kind: 'date', value };
}

export function timeValue(value: string): EvalValue {
  if (value === '') return EMPTY_VALUE;
  return { kind: 'time', value };
}

export function dateTimeValue(value: string, nanos: bigint): EvalValue {
  if (value === '') return EMPTY_VALUE;
  return { kind: 'datetime', value, nanos };
}

export function choicesValue(value: readonly string[]): EvalValue {
  if (value.length === 0) return EMPTY_VALUE;
  return { kind: 'choices', value: [...value] };
}

export function imageMarksValue(count: number): EvalValue {
  if (count <= 0) return EMPTY_VALUE;
  return { kind: 'imageMarks' };
}

/** A files value that holds the number of files, or the empty value for none. */
export function filesValue(count: number): EvalValue {
  if (count <= 0) return EMPTY_VALUE;
  return { kind: 'files', count };
}

export type Expr =
  | { readonly kind: 'literal'; readonly literal: EvalValue }
  | { readonly kind: 'field'; readonly ref: FieldRef }
  | { readonly kind: 'and'; readonly children: readonly Expr[] }
  | { readonly kind: 'or'; readonly children: readonly Expr[] }
  | { readonly kind: 'not'; readonly child: Expr }
  | {
      readonly kind: 'compare';
      readonly ref: FieldRef;
      readonly op: CompareOp;
      readonly pattern?: string;
      readonly inList?: readonly EvalValue[];
      readonly right?: Expr;
    }
  | { readonly kind: 'add'; readonly children: readonly Expr[] }
  | { readonly kind: 'mul'; readonly children: readonly Expr[] }
  | { readonly kind: 'sub'; readonly left: Expr; readonly right: Expr }
  | { readonly kind: 'div'; readonly left: Expr; readonly right: Expr }
  | { readonly kind: 'round'; readonly child: Expr; readonly places: number }
  | { readonly kind: 'sum'; readonly ref: FieldRef }
  | { readonly kind: 'count'; readonly ref: FieldRef }
  | {
      readonly kind: 'if';
      readonly cond: Expr;
      readonly thenExpr: Expr;
      readonly elseExpr: Expr;
    };

class ExprParser {
  private nodes = 0;

  private chargeNode(depth: number): void {
    if (depth > MAX_EXPRESSION_DEPTH) {
      throw new ExpressionError(
        'expression_too_deep',
        `expression depth exceeds ${MAX_EXPRESSION_DEPTH}`,
      );
    }
    this.nodes++;
    if (this.nodes > MAX_NODES_PER_EXPRESSION) {
      throw new ExpressionError(
        'expression_too_large',
        `expression node count exceeds ${MAX_NODES_PER_EXPRESSION}`,
      );
    }
  }

  private readKeyString(raw: unknown, name: string): string {
    if (typeof raw !== 'string' || raw.length === 0) {
      throw new ExpressionError(
        'expression_invalid',
        `${name} must be a string between 1 and ${MAX_FIELD_KEY_BYTES} bytes`,
      );
    }
    const bytes = validateStringBytes(raw);
    if (bytes < 0) {
      throw new ExpressionError(
        'expression_invalid',
        'expression string must be valid UTF-8 without NUL characters',
      );
    }
    if (bytes > MAX_FIELD_KEY_BYTES) {
      throw new ExpressionError(
        'expression_invalid',
        `${name} must be a string between 1 and ${MAX_FIELD_KEY_BYTES} bytes`,
      );
    }
    return raw;
  }

  private parseLiteralValue(raw: unknown): EvalValue {
    if (raw === null) return EMPTY_VALUE;
    if (typeof raw === 'boolean') return boolValue(raw);
    if (typeof raw === 'string') {
      if (validateStringBytes(raw) < 0) {
        throw new ExpressionError(
          'expression_invalid',
          'expression string must be valid UTF-8 without NUL characters',
        );
      }
      return textValue(raw);
    }
    if (typeof raw === 'number') {
      return decimalValue(parseNumberLiteral(raw));
    }
    throw new ExpressionError(
      'expression_invalid',
      'literal must be null, boolean, string or number',
    );
  }

  parseExpr(raw: unknown, depth: number): Expr {
    this.chargeNode(depth);
    if (
      raw === null ||
      typeof raw === 'boolean' ||
      typeof raw === 'string' ||
      typeof raw === 'number'
    ) {
      return { kind: 'literal', literal: this.parseLiteralValue(raw) };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ExpressionError(
        'expression_invalid',
        'expression node must be a JSON object or primitive literal',
      );
    }
    return this.parseObject(raw as Record<string, unknown>, depth);
  }

  private parseObject(obj: Record<string, unknown>, depth: number): Expr {
    const keys = Object.keys(obj);
    if (keys.length === 0) {
      throw new ExpressionError(
        'expression_invalid',
        'expression object must not be empty',
      );
    }

    const firstKey = keys[0]!;
    switch (firstKey) {
      case 'and':
      case 'or':
      case 'add':
      case 'mul': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        const children = this.parseExprArray(obj[firstKey], depth + 1, 1);
        return { kind: firstKey, children };
      }
      case 'not': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        return { kind: 'not', child: this.parseExpr(obj.not, depth + 1) };
      }
      case 'sub':
      case 'div': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        const [left, right] = this.parseBinaryArray(obj[firstKey], depth + 1);
        return { kind: firstKey, left, right };
      }
      case 'round': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        const [child, places] = this.parseRoundArray(obj.round, depth + 1);
        return { kind: 'round', child, places };
      }
      case 'sum': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        return { kind: 'sum', ref: this.parseAggregateRef(obj.sum, true) };
      }
      case 'count': {
        if (keys.length !== 1) {
          throw new ExpressionError(
            'expression_invalid',
            'expression object contains unexpected extra keys',
          );
        }
        return { kind: 'count', ref: this.parseAggregateRef(obj.count, false) };
      }
      case 'if':
      case 'then':
      case 'else': {
        for (const key of keys) {
          if (key !== 'if' && key !== 'then' && key !== 'else') {
            throw new ExpressionError(
              'expression_invalid',
              'if expression contains an unknown key',
            );
          }
        }
        if (
          !hasOwn(obj, 'if') ||
          !hasOwn(obj, 'then') ||
          !hasOwn(obj, 'else')
        ) {
          throw new ExpressionError(
            'expression_invalid',
            'if expression must include if, then and else',
          );
        }
        const cond = this.parseExpr(obj.if, depth + 1);
        const thenExpr = this.parseExpr(obj.then, depth + 1);
        const elseExpr = this.parseExpr(obj.else, depth + 1);
        return { kind: 'if', cond, thenExpr, elseExpr };
      }
      default: {
        if (
          firstKey === 'field' ||
          firstKey === 'item' ||
          isCompareOp(firstKey)
        ) {
          return this.parseFieldOrCompareObject(obj, keys, depth);
        }
        throw new ExpressionError(
          'expression_invalid',
          'expression contains an unknown operator',
        );
      }
    }
  }

  private parseFieldOrCompareObject(
    obj: Record<string, unknown>,
    keys: string[],
    depth: number,
  ): Expr {
    let field = '';
    let hasField = false;
    let item = '';
    let op: CompareOp | undefined;
    let pattern: string | undefined;
    let inList: EvalValue[] | undefined;
    let right: Expr | undefined;

    for (const key of keys) {
      if (key === 'field') {
        field = this.readKeyString(obj.field, 'field');
        hasField = true;
      } else if (key === 'item') {
        item = this.readKeyString(obj.item, 'item');
      } else if (isCompareOp(key)) {
        if (op !== undefined) {
          throw new ExpressionError(
            'expression_invalid',
            'comparison object must contain at most one operator',
          );
        }
        op = key;
        const val = obj[key];
        if (op === 'isEmpty') {
          if (val !== true) {
            throw new ExpressionError(
              'expression_invalid',
              'isEmpty operand must be true',
            );
          }
        } else if (op === 'matches') {
          if (typeof val !== 'string') {
            throw new ExpressionError(
              'expression_invalid',
              'matches operand must be a pattern string',
            );
          }
          const bytes = validateStringBytes(val);
          if (bytes < 0) {
            throw new ExpressionError(
              'expression_invalid',
              'expression string must be valid UTF-8 without NUL characters',
            );
          }
          if (bytes > MAX_PATTERN_BYTES) {
            throw new ExpressionError(
              'pattern_too_long',
              `pattern exceeds ${MAX_PATTERN_BYTES} bytes`,
            );
          }
          pattern = val;
        } else if (op === 'in') {
          inList = this.parseLiteralArray(val, depth + 1);
        } else {
          right = this.parseExpr(val, depth + 1);
        }
      } else {
        throw new ExpressionError(
          'expression_invalid',
          'expression contains an unknown operator',
        );
      }
    }

    if (!hasField) {
      throw new ExpressionError(
        'expression_invalid',
        'field or comparison expression must specify field',
      );
    }
    const ref: FieldRef = { field, item };
    if (op === undefined) {
      return { kind: 'field', ref };
    }
    return { kind: 'compare', ref, op, pattern, inList, right };
  }

  private parseExprArray(raw: unknown, depth: number, minLen: number): Expr[] {
    if (!Array.isArray(raw)) {
      throw new ExpressionError(
        'expression_invalid',
        'operator expects an array of expressions',
      );
    }
    const out: Expr[] = [];
    for (const elem of raw) {
      out.push(this.parseExpr(elem, depth));
    }
    if (out.length < minLen) {
      throw new ExpressionError(
        'expression_invalid',
        `operator requires at least ${minLen} operand(s)`,
      );
    }
    return out;
  }

  private parseBinaryArray(raw: unknown, depth: number): [Expr, Expr] {
    const elems = this.parseExprArray(raw, depth, 2);
    if (elems.length !== 2) {
      throw new ExpressionError(
        'expression_invalid',
        'binary operator requires exactly 2 operands',
      );
    }
    return [elems[0]!, elems[1]!];
  }

  private parseRoundArray(raw: unknown, depth: number): [Expr, number] {
    if (!Array.isArray(raw) || raw.length !== 2) {
      throw new ExpressionError(
        'expression_invalid',
        'round expects a two-element array [value, places]',
      );
    }
    const val = this.parseExpr(raw[0], depth);
    this.chargeNode(depth);
    const places = raw[1];
    if (
      typeof places !== 'number' ||
      !Number.isInteger(places) ||
      places < 0 ||
      places > MAX_ROUND_PLACES
    ) {
      throw new ExpressionError(
        'expression_invalid',
        `round places must be an integer between 0 and ${MAX_ROUND_PLACES}`,
      );
    }
    return [val, places];
  }

  private parseLiteralArray(raw: unknown, depth: number): EvalValue[] {
    if (!Array.isArray(raw)) {
      throw new ExpressionError(
        'expression_invalid',
        'in operator expects a JSON array of literals',
      );
    }
    const out: EvalValue[] = [];
    for (const elem of raw) {
      this.chargeNode(depth);
      out.push(this.parseLiteralValue(elem));
    }
    return out;
  }

  private parseAggregateRef(raw: unknown, requireField: boolean): FieldRef {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ExpressionError(
        'expression_invalid',
        'aggregate operator expects an object operand',
      );
    }
    const obj = raw as Record<string, unknown>;
    let field = '';
    let item = '';
    for (const key of Object.keys(obj)) {
      if (key === 'field') {
        field = this.readKeyString(obj.field, 'field');
      } else if (key === 'item') {
        item = this.readKeyString(obj.item, 'item');
      } else {
        throw new ExpressionError(
          'expression_invalid',
          'aggregate operand contains an unknown key',
        );
      }
    }
    if (item === '') {
      throw new ExpressionError(
        'expression_invalid',
        'aggregate operand must specify item',
      );
    }
    if (requireField && field === '') {
      throw new ExpressionError(
        'expression_invalid',
        'sum operand must specify field and item',
      );
    }
    return { field, item };
  }
}

/** Parse a JSON expression tree into a validated AST, enforcing depth, node, literal and pattern caps. */
export function parseExpression(raw: unknown): Expr {
  if (raw === undefined) {
    throw new ExpressionError(
      'expression_invalid',
      'expression must not be empty',
    );
  }
  return new ExprParser().parseExpr(raw, 1);
}

/** Return the total AST node count of expr, matching Core's Nodes count. */
export function countExpressionNodes(expr: Expr): number {
  switch (expr.kind) {
    case 'literal':
    case 'field':
    case 'sum':
    case 'count':
      return 1;
    case 'not':
      return 1 + countExpressionNodes(expr.child);
    case 'and':
    case 'or':
    case 'add':
    case 'mul': {
      let n = 1;
      for (const child of expr.children) n += countExpressionNodes(child);
      return n;
    }
    case 'sub':
    case 'div':
      return (
        1 + countExpressionNodes(expr.left) + countExpressionNodes(expr.right)
      );
    case 'round':
      return 2 + countExpressionNodes(expr.child);
    case 'if':
      return (
        1 +
        countExpressionNodes(expr.cond) +
        countExpressionNodes(expr.thenExpr) +
        countExpressionNodes(expr.elseExpr)
      );
    case 'compare':
      if (expr.op === 'isEmpty' || expr.op === 'matches') return 1;
      if (expr.op === 'in') return 1 + (expr.inList?.length ?? 0);
      return 1 + (expr.right ? countExpressionNodes(expr.right) : 0);
  }
}

/** Return every field and repeat-group reference in deterministic traversal order. */
export function collectReferences(expr: Expr): FieldRef[] {
  const refs: FieldRef[] = [];
  const walk = (node: Expr): void => {
    switch (node.kind) {
      case 'literal':
        return;
      case 'field':
      case 'sum':
      case 'count':
        refs.push(node.ref);
        return;
      case 'not':
        walk(node.child);
        return;
      case 'and':
      case 'or':
      case 'add':
      case 'mul':
        for (const child of node.children) walk(child);
        return;
      case 'sub':
      case 'div':
        walk(node.left);
        walk(node.right);
        return;
      case 'round':
        walk(node.child);
        return;
      case 'if':
        walk(node.cond);
        walk(node.thenExpr);
        walk(node.elseExpr);
        return;
      case 'compare':
        refs.push(node.ref);
        if (node.right) walk(node.right);
        return;
    }
  };
  walk(expr);
  return refs;
}

// Static expression checking and topological ordering / cycle detection

export type ExprDataType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'date'
  | 'time'
  | 'datetime'
  | 'choice'
  | 'choices'
  | 'boolean'
  | 'repeat'
  | 'imageMarks'
  | 'file';

export interface FieldInfo {
  readonly dataType: ExprDataType;
  readonly optionValues?: ReadonlySet<string>;
  readonly pageIndex?: number;
  readonly repeat?: string;
}

export type FieldTable = Readonly<Record<string, FieldInfo>>;

export type ExpectedKind = '' | 'boolean' | 'numeric';

export interface CheckSite {
  readonly pageIndex?: number;
  readonly ownKey?: string;
  readonly repeat?: string;
  readonly expected?: ExpectedKind;
}

export type ExpressionIssueCode =
  | 'unknown_field'
  | 'type_mismatch'
  | 'later_page_reference'
  | 'self_reference'
  | 'repeat_scope'
  | 'cycle'
  | 'regex_refused';

export interface ExpressionIssue {
  readonly code: ExpressionIssueCode;
  readonly reason: string;
  readonly referencedKey: string;
}

type ExprType =
  | 'unknown'
  | 'empty'
  | 'number'
  | 'text'
  | 'choice'
  | 'choices'
  | 'boolean'
  | 'date'
  | 'time'
  | 'datetime'
  | 'repeat'
  | 'imageMarks'
  | 'files';

function dataTypeToExprType(dt: ExprDataType): ExprType {
  switch (dt) {
    case 'text':
      return 'text';
    case 'integer':
    case 'decimal':
      return 'number';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    case 'datetime':
      return 'datetime';
    case 'choice':
      return 'choice';
    case 'choices':
      return 'choices';
    case 'boolean':
      return 'boolean';
    case 'repeat':
      return 'repeat';
    case 'imageMarks':
      return 'imageMarks';
    case 'file':
      return 'files';
  }
}

function literalExprType(v: EvalValue): ExprType {
  switch (v.kind) {
    case 'empty':
      return 'empty';
    case 'decimal':
      return 'number';
    case 'text':
      return 'text';
    case 'boolean':
      return 'boolean';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    case 'datetime':
      return 'datetime';
    case 'choices':
      return 'choices';
    case 'list':
      return 'unknown';
    case 'imageMarks':
      return 'imageMarks';
    case 'files':
      return 'files';
  }
}

function literalCompatibleWith(lhs: ExprType, lit: EvalValue): boolean {
  switch (lhs) {
    case 'number':
    case 'files':
      return lit.kind === 'decimal';
    case 'text':
    case 'choice':
      return lit.kind === 'text';
    case 'boolean':
      return lit.kind === 'boolean';
    case 'date':
      return lit.kind === 'text' && isValidDateString(lit.value);
    case 'time':
      return lit.kind === 'text' && isValidTimeString(lit.value);
    case 'datetime':
      return lit.kind === 'text' && parseDateTimeNanos(lit.value) !== null;
    default:
      return false;
  }
}

function rhsCompatibleWith(
  lhs: ExprType,
  rhsExpr: Expr,
  rhs: ExprType,
): boolean {
  if (rhs === 'unknown' || rhs === 'empty') return true;
  if (rhsExpr.kind === 'literal') {
    return literalCompatibleWith(lhs, rhsExpr.literal);
  }
  // A file field compares its number of files.
  if (lhs === 'files') return rhs === 'number';
  if (lhs === rhs) return true;
  if (
    (lhs === 'text' && rhs === 'choice') ||
    (lhs === 'choice' && rhs === 'text')
  ) {
    return true;
  }
  return false;
}

function isOrderableType(t: ExprType): boolean {
  return (
    t === 'number' ||
    t === 'date' ||
    t === 'time' ||
    t === 'datetime' ||
    t === 'files'
  );
}

/** Statically validate expr against fields and site. */
export function checkExpression(
  expr: Expr,
  fields: FieldTable,
  site: CheckSite = {},
): ExpressionIssue[] {
  const issues: ExpressionIssue[] = [];
  const sitePage = site.pageIndex ?? 0;
  const siteOwnKey = site.ownKey ?? '';
  const siteRepeat = site.repeat ?? '';

  const add = (
    code: ExpressionIssueCode,
    reason: string,
    referencedKey: string,
  ): void => {
    issues.push({ code, reason, referencedKey });
  };

  /**
   * Whether the expression is a calculated question, where a file field has no
   * meaning. Adds the issue when it is.
   */
  const refuseFileInCalculation = (field: string): boolean => {
    if (site.expected !== 'numeric') return false;
    add('type_mismatch', 'a file field cannot be used in a calculation', field);
    return true;
  };

  const checkFieldRef = (ref: FieldRef): ExprType => {
    const info = getOwn(fields, ref.field);
    if (!info) {
      add('unknown_field', `unknown field "${ref.field}"`, ref.field);
      return 'unknown';
    }
    if (siteOwnKey !== '' && ref.field === siteOwnKey) {
      add(
        'self_reference',
        `field "${ref.field}" cannot reference itself`,
        ref.field,
      );
    }
    if ((info.pageIndex ?? 0) > sitePage) {
      add(
        'later_page_reference',
        `field "${ref.field}" is on a later page`,
        ref.field,
      );
    }
    const infoRepeat = info.repeat ?? '';
    if (infoRepeat !== '') {
      if (siteRepeat !== infoRepeat) {
        add(
          'repeat_scope',
          `field "${ref.field}" belongs to repeat group "${infoRepeat}" and must be aggregated with sum or count`,
          ref.field,
        );
      } else if (ref.item !== '' && ref.item !== infoRepeat) {
        add(
          'repeat_scope',
          `field "${ref.field}" belongs to repeat group "${infoRepeat}", not "${ref.item}"`,
          ref.field,
        );
      }
    } else if (ref.item !== '') {
      add(
        'repeat_scope',
        `field "${ref.field}" is not inside repeat group "${ref.item}"`,
        ref.field,
      );
    }
    if (info.dataType === 'file' && refuseFileInCalculation(ref.field)) {
      return 'unknown';
    }
    return dataTypeToExprType(info.dataType);
  };

  const checkAggregateRef = (ref: FieldRef, requireNumeric: boolean): void => {
    if (ref.field !== '') {
      const info = getOwn(fields, ref.field);
      if (!info) {
        add('unknown_field', `unknown field "${ref.field}"`, ref.field);
        return;
      }
      if ((info.repeat ?? '') !== ref.item) {
        add(
          'repeat_scope',
          `field "${ref.field}" is not inside repeat group "${ref.item}"`,
          ref.field,
        );
      }
      if (
        siteOwnKey !== '' &&
        (ref.field === siteOwnKey || ref.item === siteOwnKey)
      ) {
        add(
          'self_reference',
          `cannot reference own field "${siteOwnKey}"`,
          siteOwnKey,
        );
      }
      if ((info.pageIndex ?? 0) > sitePage) {
        add(
          'later_page_reference',
          `field "${ref.field}" is on a later page`,
          ref.field,
        );
      }
      if (info.dataType === 'file') {
        if (!refuseFileInCalculation(ref.field)) {
          add(
            'type_mismatch',
            `sum and count cannot be used with file field "${ref.field}"`,
            ref.field,
          );
        }
        return;
      }
      if (
        requireNumeric &&
        info.dataType !== 'integer' &&
        info.dataType !== 'decimal'
      ) {
        add(
          'type_mismatch',
          `sum requires a numeric field, but "${ref.field}" has type ${info.dataType}`,
          ref.field,
        );
      }
      return;
    }

    const groupInfo = getOwn(fields, ref.item);
    if (groupInfo) {
      if (groupInfo.dataType !== 'repeat') {
        add('repeat_scope', `"${ref.item}" is not a repeat group`, ref.item);
      }
      if (siteOwnKey !== '' && ref.item === siteOwnKey) {
        add(
          'self_reference',
          `repeat group "${ref.item}" cannot reference itself`,
          ref.item,
        );
      }
      if ((groupInfo.pageIndex ?? 0) > sitePage) {
        add(
          'later_page_reference',
          `repeat group "${ref.item}" is on a later page`,
          ref.item,
        );
      }
      return;
    }

    let found = false;
    let minPage = -1;
    for (const key of Object.keys(fields)) {
      const info = fields[key]!;
      if (info.repeat === ref.item) {
        const p = info.pageIndex ?? 0;
        if (!found || p < minPage) minPage = p;
        found = true;
      }
    }
    if (!found) {
      add('unknown_field', `unknown repeat group "${ref.item}"`, ref.item);
      return;
    }
    if (siteOwnKey !== '' && ref.item === siteOwnKey) {
      add(
        'self_reference',
        `repeat group "${ref.item}" cannot reference itself`,
        ref.item,
      );
    }
    if (minPage > sitePage) {
      add(
        'later_page_reference',
        `repeat group "${ref.item}" is on a later page`,
        ref.item,
      );
    }
  };

  const checkOptionLiteral = (field: string, literal: EvalValue): boolean => {
    const options = getOwn(fields, field)?.optionValues;
    if (options && literal.kind === 'text' && !options.has(literal.value)) {
      add('type_mismatch', 'comparison value is not a declared option', field);
      return false;
    }
    return true;
  };

  const checkNode = (node: Expr): ExprType => {
    switch (node.kind) {
      case 'literal':
        return literalExprType(node.literal);
      case 'field':
        return checkFieldRef(node.ref);
      case 'and':
      case 'or':
        for (const child of node.children) {
          const ct = checkNode(child);
          if (ct !== 'unknown' && ct !== 'boolean') {
            add('type_mismatch', `${node.kind} requires boolean operands`, '');
          }
        }
        return 'boolean';
      case 'not': {
        const ct = checkNode(node.child);
        if (ct !== 'unknown' && ct !== 'boolean') {
          add('type_mismatch', 'not requires a boolean operand', '');
        }
        return 'boolean';
      }
      case 'compare': {
        const lhsType = checkFieldRef(node.ref);
        if (
          node.right?.kind === 'literal' &&
          ((lhsType === 'choice' && (node.op === 'is' || node.op === 'isNot')) ||
            (lhsType === 'choices' && node.op === 'contains'))
        ) {
          checkOptionLiteral(node.ref.field, node.right.literal);
        }
        switch (node.op) {
          case 'isEmpty':
            return 'boolean';
          case 'matches': {
            if (lhsType !== 'unknown' && lhsType !== 'text') {
              add(
                'type_mismatch',
                'matches only applies to text fields',
                node.ref.field,
              );
            }
            const checked = checkRegex(node.pattern ?? '');
            if (!checked.ok) {
              add('regex_refused', checked.reason, node.ref.field);
            }
            return 'boolean';
          }
          case 'in': {
            if (
              lhsType === 'choices' ||
              lhsType === 'repeat' ||
              lhsType === 'imageMarks' ||
              lhsType === 'files'
            ) {
              add(
                'type_mismatch',
                'in cannot be used with this field type',
                node.ref.field,
              );
              return 'boolean';
            }
            if (lhsType !== 'unknown' && node.inList) {
              for (const elem of node.inList) {
                if (!literalCompatibleWith(lhsType, elem)) {
                  add(
                    'type_mismatch',
                    'in list contains a value that does not match the field type',
                    node.ref.field,
                  );
                  break;
                }
                if (lhsType === 'choice' && !checkOptionLiteral(node.ref.field, elem)) {
                  break;
                }
              }
            }
            return 'boolean';
          }
          case 'contains': {
            const rhsType = node.right ? checkNode(node.right) : 'unknown';
            if (
              lhsType !== 'unknown' &&
              lhsType !== 'text' &&
              lhsType !== 'choices'
            ) {
              add(
                'type_mismatch',
                'contains only applies to text and multi-choice fields',
                node.ref.field,
              );
            }
            if (
              rhsType !== 'unknown' &&
              rhsType !== 'empty' &&
              rhsType !== 'text' &&
              rhsType !== 'choice'
            ) {
              add(
                'type_mismatch',
                'contains requires a text operand',
                node.ref.field,
              );
            }
            return 'boolean';
          }
          case 'gt':
          case 'gte':
          case 'lt':
          case 'lte': {
            const rhsType = node.right ? checkNode(node.right) : 'unknown';
            if (lhsType !== 'unknown' && !isOrderableType(lhsType)) {
              add(
                'type_mismatch',
                `${node.op} only applies to numbers, dates, times, date-times and files`,
                node.ref.field,
              );
              return 'boolean';
            }
            if (
              lhsType !== 'unknown' &&
              node.right &&
              !rhsCompatibleWith(lhsType, node.right, rhsType)
            ) {
              add(
                'type_mismatch',
                `${node.op} operand does not match the field type`,
                node.ref.field,
              );
            }
            return 'boolean';
          }
          case 'is':
          case 'isNot': {
            const rhsType = node.right ? checkNode(node.right) : 'unknown';
            if (
              lhsType === 'choices' ||
              lhsType === 'repeat' ||
              lhsType === 'imageMarks'
            ) {
              add(
                'type_mismatch',
                `${node.op} cannot be used with this field type`,
                node.ref.field,
              );
              return 'boolean';
            }
            if (
              lhsType !== 'unknown' &&
              node.right &&
              !rhsCompatibleWith(lhsType, node.right, rhsType)
            ) {
              add(
                'type_mismatch',
                `${node.op} operand does not match the field type`,
                node.ref.field,
              );
            }
            return 'boolean';
          }
        }
      }
      case 'add':
      case 'mul':
        for (const child of node.children) {
          const ct = checkNode(child);
          if (ct !== 'unknown' && ct !== 'empty' && ct !== 'number') {
            add('type_mismatch', `${node.kind} requires numeric operands`, '');
          }
        }
        return 'number';
      case 'sub':
      case 'div': {
        const lt = checkNode(node.left);
        if (lt !== 'unknown' && lt !== 'empty' && lt !== 'number') {
          add('type_mismatch', `${node.kind} requires numeric operands`, '');
        }
        const rt = checkNode(node.right);
        if (rt !== 'unknown' && rt !== 'empty' && rt !== 'number') {
          add('type_mismatch', `${node.kind} requires numeric operands`, '');
        }
        return 'number';
      }
      case 'round': {
        const ct = checkNode(node.child);
        if (ct !== 'unknown' && ct !== 'empty' && ct !== 'number') {
          add('type_mismatch', 'round requires a numeric operand', '');
        }
        return 'number';
      }
      case 'sum':
        checkAggregateRef(node.ref, true);
        return 'number';
      case 'count':
        checkAggregateRef(node.ref, false);
        return 'number';
      case 'if': {
        const ct = checkNode(node.cond);
        if (ct !== 'unknown' && ct !== 'boolean') {
          add('type_mismatch', 'if condition must be a boolean', '');
        }
        const thenType = checkNode(node.thenExpr);
        const elseType = checkNode(node.elseExpr);
        if (thenType === 'unknown' || thenType === 'empty') return elseType;
        if (elseType === 'unknown' || elseType === 'empty') return thenType;
        if (thenType === elseType) return thenType;
        if (
          (thenType === 'text' && elseType === 'choice') ||
          (thenType === 'choice' && elseType === 'text')
        ) {
          return 'text';
        }
        add('type_mismatch', 'if branches must return compatible types', '');
        return 'unknown';
      }
    }
  };

  const rootType = checkNode(expr);
  if (site.expected === 'boolean') {
    if (rootType !== 'unknown' && rootType !== 'boolean') {
      add('type_mismatch', 'expression must evaluate to a boolean', '');
    }
  } else if (site.expected === 'numeric') {
    if (
      rootType !== 'unknown' &&
      rootType !== 'empty' &&
      rootType !== 'number'
    ) {
      add('type_mismatch', 'expression must evaluate to a number', '');
    }
  }
  return issues;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Topologically sort keys in deps (where deps[a] lists keys that a depends on)
 * in deterministic order. Nodes participating in a cycle are returned as cycle
 * issues sorted by key.
 */
export function orderDependencies(
  deps:
    | ReadonlyMap<string, readonly string[]>
    | Readonly<Record<string, readonly string[]>>,
): { order: string[]; issues: ExpressionIssue[] } {
  const entries: [string, readonly string[]][] =
    deps instanceof Map
      ? [...(deps as ReadonlyMap<string, readonly string[]>).entries()]
      : Object.entries(deps as Readonly<Record<string, readonly string[]>>);
  if (entries.length === 0) return { order: [], issues: [] };

  const nodeSet = new Set<string>();
  const rawDeps = new Map<string, readonly string[]>();
  for (const [k, list] of entries) {
    nodeSet.add(k);
    rawDeps.set(k, list);
  }
  const nodes = [...nodeSet].sort(compareStrings);

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  const adj = new Map<string, string[]>();

  for (const k of nodes) {
    inDegree.set(k, 0);
    dependents.set(k, []);
    adj.set(k, []);
  }

  for (const k of nodes) {
    const seen = new Set<string>();
    const kAdj = adj.get(k)!;
    for (const dep of rawDeps.get(k) ?? []) {
      if (!nodeSet.has(dep) || seen.has(dep)) continue;
      seen.add(dep);
      inDegree.set(k, (inDegree.get(k) ?? 0) + 1);
      dependents.get(dep)!.push(k);
      kAdj.push(dep);
    }
    kAdj.sort(compareStrings);
  }
  for (const list of dependents.values()) {
    list.sort(compareStrings);
  }

  const ready: string[] = [];
  for (const k of nodes) {
    if (inDegree.get(k) === 0) ready.push(k);
  }

  const order: string[] = [];
  while (ready.length > 0) {
    const curr = ready.shift()!;
    order.push(curr);
    for (const next of dependents.get(curr) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg === 0) {
        // Insert into sorted ready queue.
        let lo = 0;
        let hi = ready.length;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if (ready[mid]! < next) lo = mid + 1;
          else hi = mid;
        }
        ready.splice(lo, 0, next);
      }
    }
  }

  if (order.length === nodes.length) {
    return { order, issues: [] };
  }

  // Tarjan's strongly connected components to isolate exact cycle members.
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cyclic: string[] = [];

  const strongConnect = (v: string): void => {
    index++;
    indices.set(v, index);
    lowlink.set(v, index);
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      while (true) {
        const w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
        if (w === v) break;
      }
      if (comp.length > 1 || (adj.get(v) ?? []).includes(v)) {
        cyclic.push(...comp);
      }
    }
  };

  for (const n of nodes) {
    if (!indices.has(n)) strongConnect(n);
  }
  cyclic.sort(compareStrings);

  const issues: ExpressionIssue[] = cyclic.map((key) => ({
    code: 'cycle',
    reason: `circular dependency involving "${key}"`,
    referencedKey: key,
  }));
  return { order, issues };
}

// Runtime evaluation

export interface EvalEnv {
  readonly answers: Readonly<Record<string, EvalValue>>;
  readonly repeats?: Readonly<
    Record<string, readonly Readonly<Record<string, EvalValue>>[]>
  >;
  readonly repeatGroup?: string;
  readonly instance?: Readonly<Record<string, EvalValue>>;
  readonly textMaxLengths?: Readonly<Record<string, number>>;
  /** Keys of the file fields. */
  readonly fileFields?: ReadonlySet<string>;
}

/** Convert a raw answer value into a typed EvalValue for dataType. */
export function valueFromRaw(dataType: ExprDataType, raw: unknown): EvalValue {
  if (raw === undefined || raw === null) return EMPTY_VALUE;

  switch (dataType) {
    case 'text':
    case 'choice': {
      if (typeof raw !== 'string') {
        throw new ExpressionError(
          'expression_invalid',
          'expected string answer value',
        );
      }
      if (validateStringBytes(raw) < 0) {
        throw new ExpressionError(
          'expression_invalid',
          'answer text must be valid UTF-8',
        );
      }
      return textValue(raw);
    }
    case 'choices': {
      if (!Array.isArray(raw)) {
        throw new ExpressionError(
          'expression_invalid',
          'expected list of choice strings',
        );
      }
      const out: string[] = [];
      for (const elem of raw) {
        if (typeof elem !== 'string') {
          throw new ExpressionError(
            'expression_invalid',
            'choices elements must be strings',
          );
        }
        out.push(elem);
      }
      return choicesValue(out);
    }
    case 'boolean': {
      if (typeof raw !== 'boolean') {
        throw new ExpressionError(
          'expression_invalid',
          'expected boolean answer value',
        );
      }
      return boolValue(raw);
    }
    case 'integer': {
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
        throw new ExpressionError(
          'invalid_integer',
          `integer value must be a whole number within ±${MAX_SAFE_INTEGER}`,
        );
      }
      return decimalValue(normalizeDecimal({ coeff: BigInt(raw), exp: 0 }));
    }
    case 'decimal': {
      const parsed = parseDecimal(raw);
      if (!parsed) {
        throw new ExpressionError(
          'invalid_decimal',
          'decimal value must be a valid decimal within bounds',
        );
      }
      return decimalValue(parsed);
    }
    case 'date': {
      if (!isValidDateString(raw)) {
        throw new ExpressionError(
          'expression_invalid',
          'date answer must use YYYY-MM-DD format',
        );
      }
      return dateValue(raw);
    }
    case 'time': {
      if (!isValidTimeString(raw)) {
        throw new ExpressionError(
          'expression_invalid',
          'time answer must use HH:MM format',
        );
      }
      return timeValue(raw);
    }
    case 'datetime': {
      const nanos = parseDateTimeNanos(raw);
      if (nanos === null || typeof raw !== 'string') {
        throw new ExpressionError(
          'expression_invalid',
          'datetime answer must be a valid RFC 3339 timestamp',
        );
      }
      return dateTimeValue(raw, nanos);
    }
    case 'imageMarks': {
      if (!Array.isArray(raw)) {
        throw new ExpressionError(
          'expression_invalid',
          'expected list of image marks',
        );
      }
      return imageMarksValue(raw.length);
    }
    case 'file': {
      if (!Array.isArray(raw)) {
        throw new ExpressionError(
          'expression_invalid',
          'expected list of files',
        );
      }
      return filesValue(raw.length);
    }
    default:
      throw new ExpressionError(
        'expression_invalid',
        'unsupported field data type',
      );
  }
}

function lookupRef(ref: FieldRef, env: EvalEnv): EvalValue {
  if (ref.item !== '') {
    if (env.repeatGroup === ref.item && env.instance !== undefined) {
      return getOwn(env.instance, ref.field) ?? EMPTY_VALUE;
    }
    return EMPTY_VALUE;
  }
  if (env.instance !== undefined) {
    const instVal = getOwn(env.instance, ref.field);
    if (instVal !== undefined) return instVal;
  }
  const ansVal = getOwn(env.answers, ref.field);
  if (ansVal !== undefined) return ansVal;

  const rep = getOwn(env.repeats, ref.field);
  if (rep !== undefined) {
    if (rep.length === 0) return EMPTY_VALUE;
    return { kind: 'list', length: rep.length };
  }
  return EMPTY_VALUE;
}

function fileCount(value: { readonly count: number }): ExactDecimal {
  return normalizeDecimal({ coeff: BigInt(value.count), exp: 0 });
}

function valuesEqual(lhs: EvalValue, rhs: EvalValue): boolean {
  if (lhs.kind === 'empty' || rhs.kind === 'empty') return false;
  switch (lhs.kind) {
    case 'files':
      return (
        rhs.kind === 'decimal' &&
        compareDecimals(fileCount(lhs), rhs.value) === 0
      );
    case 'decimal':
      return (
        rhs.kind === 'decimal' && compareDecimals(lhs.value, rhs.value) === 0
      );
    case 'text':
      return rhs.kind === 'text' && lhs.value === rhs.value;
    case 'boolean':
      return rhs.kind === 'boolean' && lhs.value === rhs.value;
    case 'date':
      if (rhs.kind === 'date') return lhs.value === rhs.value;
      if (rhs.kind === 'text' && isValidDateString(rhs.value)) {
        return lhs.value === rhs.value;
      }
      return false;
    case 'time':
      if (rhs.kind === 'time') return lhs.value === rhs.value;
      if (rhs.kind === 'text' && isValidTimeString(rhs.value)) {
        return lhs.value === rhs.value;
      }
      return false;
    case 'datetime':
      if (rhs.kind === 'datetime') return lhs.nanos === rhs.nanos;
      if (rhs.kind === 'text') {
        const parsed = parseDateTimeNanos(rhs.value);
        return parsed !== null && lhs.nanos === parsed;
      }
      return false;
    default:
      return false;
  }
}

function compareEvalValues(lhs: EvalValue, rhs: EvalValue): -1 | 0 | 1 | null {
  if (lhs.kind === 'empty' || rhs.kind === 'empty') return null;
  switch (lhs.kind) {
    case 'files':
      if (rhs.kind !== 'decimal') return null;
      return compareDecimals(fileCount(lhs), rhs.value);
    case 'decimal':
      if (rhs.kind !== 'decimal') return null;
      return compareDecimals(lhs.value, rhs.value);
    case 'date':
      if (rhs.kind === 'date') {
        return lhs.value < rhs.value ? -1 : lhs.value > rhs.value ? 1 : 0;
      }
      if (rhs.kind === 'text' && isValidDateString(rhs.value)) {
        return lhs.value < rhs.value ? -1 : lhs.value > rhs.value ? 1 : 0;
      }
      return null;
    case 'time':
      if (rhs.kind === 'time') {
        return lhs.value < rhs.value ? -1 : lhs.value > rhs.value ? 1 : 0;
      }
      if (rhs.kind === 'text' && isValidTimeString(rhs.value)) {
        return lhs.value < rhs.value ? -1 : lhs.value > rhs.value ? 1 : 0;
      }
      return null;
    case 'datetime':
      if (rhs.kind === 'datetime') {
        return lhs.nanos < rhs.nanos ? -1 : lhs.nanos > rhs.nanos ? 1 : 0;
      }
      if (rhs.kind === 'text') {
        const parsed = parseDateTimeNanos(rhs.value);
        if (parsed === null) return null;
        return lhs.nanos < parsed ? -1 : lhs.nanos > parsed ? 1 : 0;
      }
      return null;
    default:
      return null;
  }
}

/** Evaluate expr against env, charging budget before each node and repeat instance read. */
export function evaluate(
  expr: Expr,
  env: EvalEnv,
  budget: ExpressionBudget = new ExpressionBudget(MAX_EXPRESSION_WORK),
): EvalValue {
  budget.charge(1);

  switch (expr.kind) {
    case 'literal':
      return expr.literal;
    case 'field':
      return lookupRef(expr.ref, env);
    case 'and':
      for (const child of expr.children) {
        const val = evaluate(child, env, budget);
        if (val.kind !== 'boolean' || !val.value) return boolValue(false);
      }
      return boolValue(true);
    case 'or':
      for (const child of expr.children) {
        const val = evaluate(child, env, budget);
        if (val.kind === 'boolean' && val.value) return boolValue(true);
      }
      return boolValue(false);
    case 'not': {
      const val = evaluate(expr.child, env, budget);
      return boolValue(val.kind !== 'boolean' || !val.value);
    }
    case 'compare': {
      let lhs = lookupRef(expr.ref, env);
      switch (expr.op) {
        case 'isEmpty':
          return boolValue(lhs.kind === 'empty');
        case 'matches': {
          if (lhs.kind !== 'text') return boolValue(false);
          const fieldMax = getOwn(env.textMaxLengths, expr.ref.field);
          const limit =
            fieldMax !== undefined &&
            fieldMax >= 0 &&
            fieldMax < MAX_MATCH_INPUT_RUNES
              ? fieldMax
              : MAX_MATCH_INPUT_RUNES;
          return boolValue(
            matchRegexWithLimit(expr.pattern ?? '', lhs.value, limit, budget),
          );
        }
        case 'in': {
          if (lhs.kind === 'empty') return boolValue(false);
          for (const elem of expr.inList ?? []) {
            budget.charge(1);
            if (valuesEqual(lhs, elem)) return boolValue(true);
          }
          return boolValue(false);
        }
      }
      if (lhs.kind === 'empty' && env.fileFields?.has(expr.ref.field)) {
        // An unanswered or hidden file field has 0 files.
        lhs = { kind: 'files', count: 0 };
      }
      if (!expr.right) return boolValue(false);
      const rhs = evaluate(expr.right, env, budget);
      switch (expr.op) {
        case 'is':
          return boolValue(valuesEqual(lhs, rhs));
        case 'isNot':
          return boolValue(!valuesEqual(lhs, rhs));
        case 'contains':
          if (lhs.kind === 'empty' || rhs.kind !== 'text') {
            return boolValue(false);
          }
          if (lhs.kind === 'text') {
            return boolValue(lhs.value.includes(rhs.value));
          }
          if (lhs.kind === 'choices') {
            return boolValue(lhs.value.includes(rhs.value));
          }
          return boolValue(false);
        case 'gt':
        case 'gte':
        case 'lt':
        case 'lte': {
          const cmp = compareEvalValues(lhs, rhs);
          if (cmp === null) return boolValue(false);
          if (expr.op === 'gt') return boolValue(cmp > 0);
          if (expr.op === 'gte') return boolValue(cmp >= 0);
          if (expr.op === 'lt') return boolValue(cmp < 0);
          return boolValue(cmp <= 0);
        }
      }
    }
    case 'add': {
      let acc: ExactDecimal | null = null;
      for (const child of expr.children) {
        const val = evaluate(child, env, budget);
        if (val.kind !== 'decimal') return EMPTY_VALUE;
        if (acc === null) {
          acc = withinIntermediateCaps(val.value);
        } else {
          acc = addDecimals(acc, val.value);
        }
        if (acc === null) return EMPTY_VALUE;
      }
      return acc === null ? EMPTY_VALUE : decimalValue(acc);
    }
    case 'sub': {
      const lv = evaluate(expr.left, env, budget);
      if (lv.kind !== 'decimal') return EMPTY_VALUE;
      const rv = evaluate(expr.right, env, budget);
      if (rv.kind !== 'decimal') return EMPTY_VALUE;
      const res = subDecimals(lv.value, rv.value);
      return res === null ? EMPTY_VALUE : decimalValue(res);
    }
    case 'mul': {
      let acc: ExactDecimal | null = null;
      for (const child of expr.children) {
        const val = evaluate(child, env, budget);
        if (val.kind !== 'decimal') return EMPTY_VALUE;
        if (acc === null) {
          acc = withinIntermediateCaps(val.value);
        } else {
          acc = mulDecimals(acc, val.value);
        }
        if (acc === null) return EMPTY_VALUE;
      }
      return acc === null ? EMPTY_VALUE : decimalValue(acc);
    }
    case 'div': {
      const lv = evaluate(expr.left, env, budget);
      if (lv.kind !== 'decimal') return EMPTY_VALUE;
      const rv = evaluate(expr.right, env, budget);
      if (rv.kind !== 'decimal') return EMPTY_VALUE;
      const res = divDecimals(lv.value, rv.value);
      return res === null ? EMPTY_VALUE : decimalValue(res);
    }
    case 'round': {
      const val = evaluate(expr.child, env, budget);
      if (val.kind !== 'decimal') return EMPTY_VALUE;
      const res = roundDecimal(val.value, expr.places);
      return res === null ? EMPTY_VALUE : decimalValue(res);
    }
    case 'sum': {
      const instances = getOwn(env.repeats, expr.ref.item) ?? [];
      let acc: ExactDecimal = DECIMAL_ZERO;
      for (const inst of instances) {
        budget.charge(1);
        const val = getOwn(inst, expr.ref.field);
        if (!val || val.kind === 'empty') continue;
        if (val.kind !== 'decimal') return EMPTY_VALUE;
        const next = addDecimals(acc, val.value);
        if (next === null) return EMPTY_VALUE;
        acc = next;
      }
      return decimalValue(acc);
    }
    case 'count': {
      const instances = getOwn(env.repeats, expr.ref.item) ?? [];
      let count = 0;
      for (const inst of instances) {
        budget.charge(1);
        if (expr.ref.field === '') {
          count++;
          continue;
        }
        const val = getOwn(inst, expr.ref.field);
        if (val && val.kind !== 'empty') {
          count++;
        }
      }
      return decimalValue(normalizeDecimal({ coeff: BigInt(count), exp: 0 }));
    }
    case 'if': {
      const cond = evaluate(expr.cond, env, budget);
      if (cond.kind === 'boolean' && cond.value) {
        return evaluate(expr.thenExpr, env, budget);
      }
      return evaluate(expr.elseExpr, env, budget);
    }
  }
}
