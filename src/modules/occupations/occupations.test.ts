import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';

const fake = installFakeSupabase();
const app = createApp();

describe('common occupation list', () => {
  let doctor: { id: string };
  let islamabadDoctor: { id: string };
  let pharmacy: { id: string };

  const api = (method: 'get' | 'post', who: { id: string }) =>
    request(app)[method]('/api/v1/branch/occupations').set(bearer(who));

  beforeAll(async () => {
    const lahore = await createBranch({ code: 'LHR' });
    const islamabad = await createBranch({ code: 'ISB' });
    doctor = await createStaff(fake, { role: 'doctor', branchId: lahore.id });
    islamabadDoctor = await createStaff(fake, { role: 'doctor', branchId: islamabad.id });
    pharmacy = await createStaff(fake, { role: 'warehouse_keeper', branchId: lahore.id });
  });

  it('lists the occupations A to Z', async () => {
    for (const name of ['Teacher', 'Banker', 'Pilot']) await api('post', doctor).send({ name });
    const res = await api('get', doctor);
    expect(res.status).toBe(200);
    expect((res.body.data as { name: string }[]).map((o) => o.name)).toEqual(['Banker', 'Pilot', 'Teacher']);
  });

  it('adds a new occupation once and shares it with every branch', async () => {
    const added = await api('post', doctor).send({ name: '  Gold   smith ' });
    expect(added.status).toBe(201);
    expect(added.body.data.name).toBe('Gold smith');
    const again = await api('post', islamabadDoctor).send({ name: 'GOLD SMITH' });
    expect(again.body.data.id).toBe(added.body.data.id);
    const seen = (await api('get', islamabadDoctor)).body.data as { name: string }[];
    expect(seen.filter((o) => o.name === 'Gold smith')).toHaveLength(1);
    expect((await api('post', doctor).send({ name: 'x' })).status).toBe(400);
  });

  it('keeps the list to staff who work with consultations', async () => {
    expect((await api('get', pharmacy)).status).toBe(403);
    expect((await api('post', pharmacy).send({ name: 'Driver' })).status).toBe(403);
  });
});
