import { region } from '../../config/region';

export interface NormalizedPhone {
  normalized: string;
  last9: string;
}

export const digitsOf = (value: string) => value.replace(/\D+/g, '');

function pakistanDigits(digits: string) {
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `92${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith('3')) return `92${digits}`;
  return digits;
}

function usaDigits(digits: string) {
  if (digits.startsWith('011')) return digits.slice(3);
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.length === 10) return `1${digits}`;
  return digits;
}

export function normalizePhone(raw: string): NormalizedPhone | null {
  const typed = digitsOf(raw);
  const digits = region.code === 'us' ? usaDigits(typed) : pakistanDigits(typed);
  if (digits.length < 10 || digits.length > 15) return null;
  return { normalized: `+${digits}`, last9: digits.slice(-9) };
}

const NO_PHONE_MATCH = '-';

export function phoneLike(search: string): string {
  const prefix = region.code === 'us' ? /^(011|00)?1?/ : /^(00)?(92|0)?/;
  const core = digitsOf(search).replace(prefix, '');
  return core.length >= 4 ? `%${core}%` : NO_PHONE_MATCH;
}

export function last9Of(raw: string): string | null {
  const digits = digitsOf(raw);
  return digits.length >= 9 ? digits.slice(-9) : null;
}
