import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { Product } from '../products/product.entity';

const fake = installFakeSupabase();
const app = createApp();

describe('Bundle sharing across branches', () => {
  let superAdmin: { id: string };
  let source: string;
  let branchA: string;
  let branchC: string;
  let serumRoot: string;
  let tonerRoot: string;

  const asSuper = (method: 'post' | 'get', path: string, branchId: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${branchId}`)
      .set(bearer(superAdmin));

  const categories = new Map<string, string>();
  async function categoryFor(branchId: string) {
    const cached = categories.get(branchId);
    if (cached) return cached;
    const id = (await asSuper('post', '/branch/categories', branchId).send({ name: 'Skin' })).body.data.id;
    categories.set(branchId, id);
    return id;
  }

  async function makeProduct(branchId: string, name: string, originProductId: string | null) {
    const categoryId = await categoryFor(branchId);
    const created = await asSuper('post', '/branch/products', branchId).send({
      name,
      categoryId,
      initialPurchase: { date: '2026-09-01', quantity: '10', unitPrice: '100' },
    });
    const id = created.body.data.id as string;
    if (originProductId) {
      await AppDataSource.getRepository(Product).update({ id }, { originProductId });
    }
    return id;
  }

  beforeAll(async () => {
    const src = await createBranch({ code: 'SRC', city: 'Lahore' });
    const a = await createBranch({ code: 'BRA', city: 'Multan' });
    const c = await createBranch({ code: 'BRC', city: 'Karachi' });
    source = src.id;
    branchA = a.id;
    branchC = c.id;
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });

    serumRoot = await makeProduct(source, 'Serum', null);
    tonerRoot = await makeProduct(source, 'Toner', null);
    await makeProduct(branchA, 'Serum', serumRoot);
    await makeProduct(branchA, 'Toner', tonerRoot);
    await makeProduct(branchC, 'Serum', serumRoot);
  });

  it('copies the bundle to branches that have all products and skips the rest', async () => {
    const bundleId = (
      await asSuper('post', '/branch/bundles', source).send({
        name: 'Glow Kit',
        items: [
          { productId: serumRoot, price: '900' },
          { productId: tonerRoot, price: '400', qty: '2' },
        ],
      })
    ).body.data.id as string;

    const res = await asSuper('post', `/branch/bundles/${bundleId}/share`, source).send({});
    expect(res.status).toBe(200);
    const { shared, skipped } = res.body.data;

    expect(shared).toHaveLength(1);
    expect(shared[0].branchId).toBe(branchA);
    expect(shared[0].action).toBe('created');

    expect(skipped).toHaveLength(1);
    expect(skipped[0].branchId).toBe(branchC);
    expect(skipped[0].missing).toEqual(['Toner']);

    const copied = await asSuper('get', '/branch/bundles', branchA);
    const kit = copied.body.data.find((b: { name: string }) => b.name === 'Glow Kit');
    expect(kit.totalPrice).toBe('1700.00');
    expect(kit.items).toHaveLength(2);
  });

  it('updates an existing bundle of the same name instead of duplicating', async () => {
    const bundleId = (
      await asSuper('get', '/branch/bundles', source)
    ).body.data.find((b: { name: string }) => b.name === 'Glow Kit').id as string;

    await asSuper('post', `/branch/bundles/${bundleId}/share`, source).send({ branchIds: [branchA] });
    const copied = await asSuper('get', '/branch/bundles', branchA);
    const kits = copied.body.data.filter((b: { name: string }) => b.name === 'Glow Kit');
    expect(kits).toHaveLength(1);
  });

  it('forbids non super admins', async () => {
    const teamManager = await createStaff(fake, { role: 'team_manager', branchId: source });
    const bundleId = (
      await asSuper('get', '/branch/bundles', source)
    ).body.data.find((b: { name: string }) => b.name === 'Glow Kit').id as string;
    const res = await request(app)
      .post(`/api/v1/branch/bundles/${bundleId}/share?branchId=${source}`)
      .set(bearer(teamManager))
      .send({});
    expect(res.status).toBe(403);
  });
});
