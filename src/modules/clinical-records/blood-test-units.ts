import { Decimal } from 'decimal.js';
import { type BloodTest } from './blood-work-result.entity';

interface TestUnits {
  us: string;
  international: string;
  factor: number;
  relabel?: Record<string, string>;
}

export const BLOOD_TEST_UNIT_PAIRS: Record<BloodTest, TestUnits> = {
  fsh: { us: 'mIU/mL', international: 'IU/L', factor: 1 },
  estradiol: { us: 'pg/mL', international: 'pmol/L', factor: 3.671 },
  testosterone_free: { us: 'pg/mL', international: 'pmol/L', factor: 3.467 },
  testosterone_total: { us: 'ng/dL', international: 'nmol/L', factor: 0.03467 },
  dhea_s: { us: 'µg/dL', international: 'µmol/L', factor: 0.02714 },
  vit_d3: { us: 'ng/mL', international: 'nmol/L', factor: 2.496, relabel: { 'ug/dl': 'ng/mL' } },
  tsh: { us: 'µIU/mL', international: 'mIU/L', factor: 1 },
  ferritin: { us: 'ng/mL', international: 'µg/L', factor: 1 },
  b12: { us: 'pg/mL', international: 'pmol/L', factor: 0.738 },
  progesterone: { us: 'ng/mL', international: 'nmol/L', factor: 3.18 },
  lh: { us: 'mIU/mL', international: 'IU/L', factor: 1 },
  shbg: { us: 'nmol/L', international: 'nmol/L', factor: 1 },
  prolactin: { us: 'ng/mL', international: 'mIU/L', factor: 21.2 },
  amh: { us: 'ng/mL', international: 'pmol/L', factor: 7.14 },
  cortisol: { us: 'µg/dL', international: 'nmol/L', factor: 27.59 },
};

export const BLOOD_TEST_UNITS = Object.fromEntries(
  Object.entries(BLOOD_TEST_UNIT_PAIRS).map(([test, pair]) => [test, pair.us]),
) as Record<BloodTest, string>;

const PREFIXES: Record<string, string> = { '': '1', m: '1e-3', u: '1e-6', n: '1e-9', p: '1e-12' };
const VOLUMES: Record<string, string> = { l: '1', dl: '0.1', ml: '1e-3' };

const normalise = (unit: string) =>
  unit
    .toLowerCase()
    .replace(/\s/g, '')
    .replace(/[\u00b5\u03bc]/g, 'u')
    .replace(/^mc/, 'u')
    .replace(/^([mu]?)lu\//, '$1iu/');

function parseUnit(unit: string) {
  const match = /^([munp]?)(g|mol|iu|u)\/(ml|dl|l)$/.exec(normalise(unit));
  if (!match) return null;
  const [, prefix = '', amount = '', volume = ''] = match;
  return {
    kind: amount === 'u' ? 'iu' : amount,
    scale: new Decimal(PREFIXES[prefix]!).div(VOLUMES[volume]!),
  };
}

const rounded = (value: Decimal) => value.toDecimalPlaces(value.abs().lt(1) ? 3 : 2).toFixed();

export function bloodValueInBothUnits(test: BloodTest, value: Decimal.Value, unit: string) {
  const pair = BLOOD_TEST_UNIT_PAIRS[test];
  const recorded = parseUnit(pair.relabel?.[normalise(unit)] ?? unit);
  const us = parseUnit(pair.us);
  const international = parseUnit(pair.international);
  if (!recorded || !us || !international) return { us: null, international: null };
  const toUs =
    recorded.kind === us.kind
      ? recorded.scale.div(us.scale)
      : recorded.kind === international.kind
        ? recorded.scale.div(international.scale).div(pair.factor)
        : null;
  if (!toUs) return { us: null, international: null };
  const toInternational =
    recorded.kind === international.kind ? recorded.scale.div(international.scale) : toUs.times(pair.factor);
  const amount = new Decimal(value);
  const convert = (ratio: Decimal) => (ratio.eq(1) ? amount.toFixed() : rounded(amount.times(ratio)));
  return { us: convert(toUs), international: convert(toInternational) };
}
