import { getCountries, getCountryCallingCode, isSupportedCountry, parsePhoneNumberFromString } from 'libphonenumber-js';

const names = new Intl.DisplayNames('en', { type: 'region' });
export const COUNTRIES = getCountries().map((c) => [c, `${names.of(c)} (+${getCountryCallingCode(c)})`]).sort((a, b) => a[1].localeCompare(b[1], 'en'));
export const isCountry = (c) => typeof c === 'string' && isSupportedCountry(c);
export const countryName = (c) => names.of(c);

/** Turn what people type (0470 12 34 56, +32..., 0032...) into +E.164, or null. A + or 00 number ignores `country`. */
export function normalPhone(input, country) {
  const s = String(input ?? '').trim();
  let d = s.replace(/\D/g, '');
  if (/^(whatsapp:)?\s*\+/i.test(s)) d = `+${d}`;
  else if (d.startsWith('00')) d = `+${d.slice(2)}`;
  const p = parsePhoneNumberFromString(d, country);
  return p?.isPossible() ? p.number : null;
}
export const phoneCountry = (phone) => (phone && parsePhoneNumberFromString(phone)?.country) || null;

export function zonesOf(country) {
  const l = new Intl.Locale(`und-${country}`);
  return l.getTimeZones?.() ?? l.timeZones ?? [];
}
/** Older installs stored a dialling code instead of a country. */
export const countryForCode = (code) =>
  ['US', 'GB', 'IT', 'NO', 'RU', 'AU', 'MA', 'FI', ...getCountries()].find((c) => getCountryCallingCode(c) === code) ?? 'BE';
