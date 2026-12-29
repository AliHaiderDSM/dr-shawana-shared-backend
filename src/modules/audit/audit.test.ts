import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { auditService } from './audit.service';

const fake = installFakeSupabase();
const app = createApp();

describe('audit log page', () => {
  let superAdmin: { id: string; firstName: string; lastName: string };
  let admin: { id: string };
  let branchId: string;

  const get = (path: string, who: { id: string }) => request(app).get(`/api/v1${path}`).set(bearer(who));

  beforeAll(async () => {
    branchId = (await createBranch({ code: 'LHR' })).id;
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });
    admin = await createStaff(fake, { role: 'branch_admin', branchId });
    const actor = {
      userId: superAdmin.id,
      role: 'super_admin' as const,
      branchId: null,
      isSuperAdmin: true,
      ip: '1.2.3.4',
    };
    await auditService.record({
      actor,
      branchId,
      action: 'view',
      entity: 'chat_conversation',
      entityId: 'c-1',
    });
    await auditService.record({
      actor,
      branchId,
      action: 'update',
      entity: 'sale',
      entityId: 's-1',
      before: { invoiceNo: 'LHR-000001', total: '100.00' },
      after: { invoiceNo: 'LHR-000001', total: '90.00' },
    });
    await auditService.record({
      actor: null,
      branchId: null,
      action: 'create',
      entity: 'mystery',
      entityId: null,
    });
    await AppDataSource.query(
      `UPDATE audit_logs SET created_at = '2026-01-10T10:00:00+05:00' WHERE entity = 'mystery'`,
    );
  });

  it('lists every entry for the Super Admin with tabs and filters', async () => {
    const all = await get('/admin/audit-logs', superAdmin);
    expect(all.status).toBe(200);
    expect(all.body.meta).toMatchObject({ page: 1, total: 3 });
    const sale = all.body.data.find((r: { entity: string }) => r.entity === 'sale');
    expect(sale).toMatchObject({
      action: 'update',
      label: 'LHR-000001',
      branch: { id: branchId, code: 'LHR' },
      actor: {
        id: superAdmin.id,
        name: `${superAdmin.firstName} ${superAdmin.lastName}`,
        role: 'super_admin',
      },
      ip: '1.2.3.4',
      before: { total: '100.00' },
      after: { total: '90.00' },
    });

    const chats = await get('/admin/audit-logs?tab=chats', superAdmin);
    expect(chats.body.data.map((r: { entity: string }) => r.entity)).toEqual(['chat_conversation']);
    const other = await get('/admin/audit-logs?tab=other', superAdmin);
    expect(other.body.data.map((r: { entity: string }) => r.entity)).toEqual(['mystery']);
    const bySearch = await get('/admin/audit-logs?search=LHR-0000', superAdmin);
    expect(bySearch.body.data).toHaveLength(1);
    const byActor = await get(`/admin/audit-logs?actorId=${superAdmin.id}&action=view`, superAdmin);
    expect(byActor.body.data).toHaveLength(1);
    const byDate = await get('/admin/audit-logs?from=2026-01-10&to=2026-01-10', superAdmin);
    expect(byDate.body.data.map((r: { entity: string }) => r.entity)).toEqual(['mystery']);
    const paged = await get('/admin/audit-logs?pageSize=1&page=2', superAdmin);
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.meta).toMatchObject({ total: 3, totalPages: 3 });
    expect((await get('/admin/audit-logs?tab=nope', superAdmin)).status).toBe(400);

    const filters = await get('/admin/audit-logs/filters', superAdmin);
    expect(filters.status).toBe(200);
    expect(filters.body.data.entities).toEqual(['chat_conversation', 'mystery', 'sale']);
    expect(filters.body.data.actions).toEqual(['create', 'update', 'view']);
    expect(filters.body.data.actors).toEqual([
      { id: superAdmin.id, name: `${superAdmin.firstName} ${superAdmin.lastName}`, role: 'super_admin' },
    ]);
  });

  it('refuses everyone but the Super Admin', async () => {
    expect((await get('/admin/audit-logs', admin)).status).toBe(403);
    expect((await get('/admin/audit-logs/filters', admin)).status).toBe(403);
  });
});
