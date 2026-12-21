import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { hasPermission } from '../../lib/permissions';
import { createApp } from '../../app';

const fake = installFakeSupabase();
const app = createApp();

describe('common city list', () => {
  let frontDesk: { id: string };
  let islamabadFrontDesk: { id: string };

  const list = (who: { id: string }, query: string) =>
    request(app).get(`/api/v1/branch/cities?${query}`).set(bearer(who));
  const add = (who: { id: string }, body: object) =>
    request(app).post('/api/v1/branch/cities').set(bearer(who)).send(body);
  const names = (res: request.Response) => (res.body.data as { name: string }[]).map((c) => c.name);

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR' });
    const islamabad = await createBranch({ code: 'ISB' });
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId: lahore.id });
    islamabadFrontDesk = await createStaff(fake, { role: 'front_desk', branchId: islamabad.id });
  });

  it('adds a new city once and shares it with every branch', async () => {
    const added = await add(frontDesk, { country: 'Pakistan', name: '  Pind   Dadan Khan ' });
    expect(added.status).toBe(201);
    expect(added.body.data).toMatchObject({ country: 'Pakistan', name: 'Pind Dadan Khan' });
    const again = await add(islamabadFrontDesk, { country: 'pakistan', name: 'PIND DADAN KHAN' });
    expect(again.body.data.id).toBe(added.body.data.id);
    const seen = await list(islamabadFrontDesk, 'country=Pakistan');
    expect(seen.status).toBe(200);
    expect(names(seen)).toEqual(['Pind Dadan Khan']);
    expect((await add(frontDesk, { country: 'Pakistan', name: 'x' })).status).toBe(400);
  });

  it('keeps each country to its own cities and searches by name', async () => {
    await add(frontDesk, { country: 'Pakistan', name: 'Chak Jhumra' });
    await add(frontDesk, { country: 'United States', name: 'Chak Town' });
    expect(names(await list(frontDesk, 'country=Pakistan&q=chak'))).toEqual(['Chak Jhumra']);
    expect(names(await list(frontDesk, 'country=Pakistan'))).toEqual(['Chak Jhumra', 'Pind Dadan Khan']);
    expect(names(await list(frontDesk, 'country=United%20States'))).toEqual(['Chak Town']);
    expect(names(await list(frontDesk, 'country=Pakistan&q=%25'))).toEqual([]);
    expect((await list(frontDesk, '')).status).toBe(400);
  });

  it('keeps the list to staff who work with patients', async () => {
    expect(hasPermission('warehouse_keeper', 'patients.view')).toBe(false);
    const keeper = await createStaff(fake, {
      role: 'warehouse_keeper',
      branchId: (await createBranch({ code: 'WH' })).id,
    });
    expect((await list(keeper, 'country=Pakistan')).status).toBe(403);
    expect((await add(keeper, { country: 'Pakistan', name: 'Kot Addu' })).status).toBe(403);
  });
});
