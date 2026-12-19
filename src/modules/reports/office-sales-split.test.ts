import { splitOfficeSales } from './office-sales-split';

const mishal = { id: 'm', name: 'Dr Mishal' };
const tehmina = { id: 't', name: 'Dr Tehmina' };
const hidden = { id: 'h', name: 'Dr Hidden' };
const sale = (amount: string, ...doctors: { id: string; name: string }[]) => ({
  branch: 'LHR',
  amount,
  doctors,
});

describe('splitOfficeSales', () => {
  it('accounts for every office sale the listed doctors do not explain', () => {
    const sales = [
      sale('1000.00', mishal),
      sale('500.00', tehmina, hidden),
      sale('300.00', mishal, tehmina),
      sale('200.00', hidden),
      sale('250.00'),
      sale('-50.00'),
    ];
    const split = splitOfficeSales(sales, new Set(['m', 't']));
    expect(JSON.parse(JSON.stringify(split))).toEqual({
      amount: '400.00',
      sharedAmount: '300.00',
      parts: [
        { doctor: 'Dr Hidden', amount: '200.00' },
        { doctor: null, amount: '200.00' },
      ],
    });
    const listed = 1000 + 300 + 500 + 300;
    expect(listed - Number(split.sharedAmount) + Number(split.amount)).toBe(2200);
  });
});
