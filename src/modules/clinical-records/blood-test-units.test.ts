import { BLOOD_TESTS } from './blood-work-result.entity';
import { BLOOD_TEST_UNIT_PAIRS, bloodValueInBothUnits } from './blood-test-units';

describe('blood values in US and international units', () => {
  it.each([
    ['estradiol', '24', 'pg/mL', '24', '88.1'],
    ['estradiol', '88.1', 'pmol/L', '24', '88.1'],
    ['fsh', '7.77', 'IU/L', '7.77', '7.77'],
    ['testosterone_total', '20.49', 'ng/dL', '20.49', '0.71'],
    ['testosterone_total', '0.2', 'ng/mL', '20', '0.693'],
    ['testosterone_free', '1.02', 'pg/mL', '1.02', '3.54'],
    ['dhea_s', '81.9', 'ug/dL', '81.9', '2.22'],
    ['vit_d3', '30', 'ng/mL', '30', '74.88'],
    ['vit_d3', '30', 'µg/dL', '30', '74.88'],
    ['tsh', '2.1', 'μIU/mL', '2.1', '2.1'],
    ['ferritin', '37.79', 'ng/mL', '37.79', '37.79'],
    ['progesterone', '10', 'ng/mL', '10', '31.8'],
    ['prolactin', '212', 'mIU/L', '10', '212'],
    ['amh', '1', 'ng/mL', '1', '7.14'],
    ['cortisol', '10', 'mcg/dL', '10', '275.9'],
    ['shbg', '50', 'nmol/L', '50', '50'],
  ] as const)('%s %s %s', (test, value, unit, us, international) => {
    expect(bloodValueInBothUnits(test, value, unit)).toEqual({ us, international });
  });

  it('does not guess when the recorded unit is unknown', () => {
    expect(bloodValueInBothUnits('estradiol', '24', 'ratio')).toEqual({ us: null, international: null });
    expect(bloodValueInBothUnits('fsh', '24', 'pg/mL')).toEqual({ us: null, international: null });
  });

  it('can convert every test from its own two units', () => {
    for (const test of BLOOD_TESTS) {
      const pair = BLOOD_TEST_UNIT_PAIRS[test];
      for (const unit of [pair.us, pair.international])
        expect(bloodValueInBothUnits(test, '100', unit)).toEqual({
          us: expect.any(String),
          international: expect.any(String),
        });
    }
  });
});
