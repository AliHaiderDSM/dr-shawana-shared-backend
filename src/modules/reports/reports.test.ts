import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { region } from '../../config/region';
import { AppDataSource } from '../../database/data-source';
import { catalogService } from '../prescriptions/prescriptions.service';

const fake = installFakeSupabase();
const app = createApp();

describe('accounts, expenses, reports and dashboard', () => {
  let admin: { id: string };
  let owner: { id: string };
  let ownerBranch: string;
  const owned = (method: 'post' | 'patch', path: string) =>
    request(app)
      [method](`/api/v1${path}${path.includes('?') ? '&' : '?'}branchId=${ownerBranch}`)
      .set(bearer(owner));
  const catalog = (path: string, body: object) => owned('post', path).send(body);
  let accountant: { id: string };
  let frontDesk: { id: string; firstName: string; lastName: string };
  let doctorUser: { id: string };
  let islamabadAdmin: { id: string };
  let superAdmin: { id: string };
  let lahoreId: string;
  let cashSheet: string;
  let bankSheet: string;
  let isbCash: string;
  let serum: string;
  let patientId: string;
  let doctorId: string;
  let categoryId: string;
  let journalId: string;
  let expenseId: string;

  const api = (method: 'get' | 'post' | 'patch' | 'put' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const report = async (name: string, who: { id: string }, query = '') =>
    api('get', `/branch/reports/${name}${query ? `?${query}` : ''}`, who);

  beforeAll(async () => {
    lahoreId = (await createBranch({ code: 'LHR', city: 'Lahore' })).id;
    const islamabadId = (await createBranch({ code: 'ISB', city: 'Islamabad' })).id;
    await catalogService.seedBranch(lahoreId);
    admin = await createStaff(fake, { role: 'branch_admin', branchId: lahoreId });
    owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    ownerBranch = lahoreId;
    accountant = await createStaff(fake, { role: 'accountant', branchId: lahoreId });
    frontDesk = await createStaff(fake, { role: 'team_manager', branchId: lahoreId });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId: lahoreId });
    islamabadAdmin = await createStaff(fake, { role: 'branch_admin', branchId: islamabadId });
    superAdmin = await createStaff(fake, { role: 'super_admin', branchId: null });

    cashSheet = (
      await owned('post', '/branch/account-sheets').send({
        accountName: 'Cash',
        accountCode: 'C1',
        type: 'cash',
        date: '2026-08-01',
      })
    ).body.data.id;
    bankSheet = (
      await owned('post', '/branch/account-sheets').send({
        accountName: 'Bank',
        accountCode: 'B1',
        type: 'bank',
        bankName: 'Meezan',
      })
    ).body.data.id;
    isbCash = (
      await api('post', `/branch/account-sheets?branchId=${islamabadId}`, superAdmin).send({
        accountName: 'ISB Cash',
        accountCode: 'I1',
        type: 'cash',
      })
    ).body.data.id;

    const supplierId = (
      await catalog('/branch/suppliers', {
        name: 'Falcon',
        phone: '923001111111',
        type: 'supplier',
      })
    ).body.data.id;
    const productCategory = (await catalog('/branch/categories', { name: 'Skin' })).body.data.id;
    serum = (
      await catalog('/branch/products', {
        name: 'Serum',
        categoryId: productCategory,
      })
    ).body.data.id;
    await catalog(`/branch/products/${serum}/purchases`, {
      supplierId,
      date: '2026-09-01',
      quantity: '10',
      unitPrice: '1000',
    });
    patientId = (
      await api('post', '/branch/patients', frontDesk).send({
        name: 'Ayesha',
        phone: '923001234567',
        city: 'Lahore',
      })
    ).body.data.id;
    doctorId = (
      await api('post', '/branch/doctors', admin).send({
        staffId: doctorUser.id,
        displayName: 'Dr. Shawana',
        commissionPercent: '4',
      })
    ).body.data.id;

    const appointment = await api('post', '/branch/appointments', frontDesk).send({
      patientId,
      doctorId,
      date: '2026-09-05',
      timeFrom: '10:00',
      timeTo: '10:30',
      mode: 'online',
      visitType: 'new',
      payments: [
        { method: 'cash', amount: '3000', date: '2026-09-05', accountSheetId: cashSheet },
        { method: 'online', amount: '2000', date: '2026-09-06', accountSheetId: bankSheet },
      ],
    });
    const consultationId = (
      await api('post', `/branch/appointments/${appointment.body.data.id}/consultation`, doctorUser)
    ).body.data.id;
    await api('put', `/branch/consultations/${consultationId}/sections/mrs_scale`, doctorUser).send({
      date: '2026-09-05',
      hotFlushes: 4,
      irritability: 2,
    });
    await api('put', `/branch/consultations/${consultationId}/sections/clinical_assessment`, doctorUser).send(
      {
        menopauseStage: ['perimenopause'],
      },
    );
    await api('post', `/branch/patients/${patientId}/blood-work`, doctorUser).send({
      results: [{ test: 'fsh', value: '42', testDate: '2026-09-01' }],
    });
    const progest = (await api('get', '/branch/prescription-catalog', doctorUser)).body.data.find(
      (c: { code: string }) => c.code === 'pres_progest1',
    ).id;
    await api('post', '/branch/prescriptions', doctorUser).send({
      consultationId,
      diagnosis: 'Perimenopause',
      followupDate: '2099-12-31',
      items: [{ catalogItemId: progest }],
    });

    const sale = await api('post', '/branch/sales', frontDesk).send({
      patientId,
      date: '2026-09-10',
      saleType: 'office',
      items: [{ productId: serum, qty: '2' }],
      payments: [{ method: 'cash', amount: '2000', date: '2026-09-10', accountSheetId: cashSheet }],
    });
    expect(
      (await api('post', `/branch/sales/${sale.body.data.id}/payments/approve`, frontDesk).send({})).status,
    ).toBe(403);
  });

  describe('journal', () => {
    it('refuses unbalanced entries, in the service and in the database', async () => {
      const bad = await api('post', '/branch/journal-entries', accountant).send({
        date: '2026-09-15',
        narration: 'Transfer',
        lines: [
          { accountSheetId: cashSheet, debit: '0', credit: '500' },
          { accountSheetId: bankSheet, debit: '400', credit: '0' },
        ],
      });
      expect(bad.status).toBe(422);
      expect(bad.body.error.details).toEqual({ debit: '400.00', credit: '500.00' });

      await expect(
        AppDataSource.transaction(async (em) => {
          const [entry] = (await em.query(
            `INSERT INTO journal_entries (branch_id, entry_seq, entry_no, date, narration) VALUES ($1, 999, 'X', '2026-09-15', 'x') RETURNING id`,
            [lahoreId],
          )) as { id: string }[];
          await em.query(
            `INSERT INTO journal_lines (branch_id, journal_entry_id, account_sheet_id, debit, credit) VALUES ($1, $2, $3, 10, 0)`,
            [lahoreId, entry?.id, cashSheet],
          );
        }),
      ).rejects.toThrow(/not balanced/);
    });

    it('posts, numbers, edits and lists balanced entries', async () => {
      const res = await api('post', '/branch/journal-entries', accountant).send({
        date: '2026-09-15',
        narration: 'Cash to bank',
        lines: [
          { accountSheetId: cashSheet, credit: '500', description: 'Deposit' },
          { accountSheetId: bankSheet, debit: '500' },
        ],
      });
      expect(res.status).toBe(201);
      journalId = res.body.data.id;
      expect(res.body.data).toMatchObject({
        entryNo: 'LHR-JV-000001',
        totalDebit: '500.00',
        totalCredit: '500.00',
        source: 'manual',
      });
      expect(
        (await api('patch', `/branch/journal-entries/${journalId}`, accountant).send({ narration: 'x' }))
          .status,
      ).toBe(403);
      const edited = await api('patch', `/branch/journal-entries/${journalId}`, admin).send({
        lines: [
          { accountSheetId: cashSheet, credit: '600' },
          { accountSheetId: bankSheet, debit: '600' },
        ],
      });
      expect(edited.body.data.totalDebit).toBe('600.00');
      const list = await api('get', `/branch/journal-entries?accountSheetId=${bankSheet}`, accountant);
      expect(list.body.meta.totals).toEqual({ debit: '600.00', credit: '600.00' });
      expect((await api('get', '/branch/journal-entries', frontDesk)).status).toBe(403);
    });
  });

  describe('expenses', () => {
    it('posts an expense to the journal and follows its edits', async () => {
      categoryId = (await api('post', '/branch/expense-categories', admin).send({ name: 'Electricity' })).body
        .data.id;
      const res = await request(app)
        .post('/api/v1/branch/expenses')
        .set(bearer(accountant))
        .field(
          'data',
          JSON.stringify({
            date: '2026-09-20',
            categoryId,
            amount: '700',
            accountSheetId: cashSheet,
            note: 'LESCO',
          }),
        )
        .attach('attachment', Buffer.from('%PDF-1.4'), {
          filename: 'bill.pdf',
          contentType: 'application/pdf',
        });
      expect(res.status).toBe(201);
      expenseId = res.body.data.id;
      expect(res.body.data).toMatchObject({
        amount: '700.00',
        hasAttachment: true,
        category: { name: 'Electricity' },
      });
      const entry = await api('get', `/branch/journal-entries/${res.body.data.journalEntryId}`, admin);
      expect(entry.body.data).toMatchObject({
        source: 'expense',
        totalDebit: '700.00',
        totalCredit: '700.00',
      });
      expect(
        (await api('delete', `/branch/journal-entries/${res.body.data.journalEntryId}`, admin)).status,
      ).toBe(409);

      const edited = await api('patch', `/branch/expenses/${expenseId}`, admin).send({ amount: '750' });
      expect(edited.body.data.amount).toBe('750.00');
      const after = await api('get', `/branch/journal-entries/${res.body.data.journalEntryId}`, admin);
      expect(after.body.data.totalCredit).toBe('750.00');
      expect((await api('get', `/branch/expenses/${expenseId}/attachment-url`, admin)).status).toBe(200);
      expect((await api('delete', `/branch/expense-categories/${categoryId}`, admin)).status).toBe(409);
      const list = await api('get', '/branch/expenses?month=2026-09', accountant);
      expect(list.body.meta.totalAmount).toBe('750.00');
    });
  });

  describe('reports', () => {
    it('computes account balances from sale and appointment payments, journal and expenses', async () => {
      const res = await report('accounts-balance', accountant, 'month=2026-09');
      expect(res.status).toBe(200);
      const cash = res.body.data.rows.find((r: { accountCode: string }) => r.accountCode === 'C1');
      expect(cash).not.toHaveProperty('opening');
      expect(cash).toMatchObject({
        debit: '5000.00',
        credit: '1350.00',
        closing: '3650.00',
      });
      const bank = res.body.data.rows.find((r: { accountCode: string }) => r.accountCode === 'B1');
      expect(bank).toMatchObject({ debit: '2600.00', closing: '2600.00' });
      const isb = await report('accounts-balance', islamabadAdmin, 'month=2026-09');
      expect(isb.body.data.rows.find((r: { accountCode: string }) => r.accountCode === 'B1')).toMatchObject({
        branch: 'Shared',
        debit: '0.00',
        closing: '0.00',
      });
      expect(isb.body.data.rows.find((r: { accountCode: string }) => r.accountCode === 'C1')).toMatchObject({
        debit: '0.00',
        closing: '0.00',
      });

      const october = await report('accounts-balance', accountant, 'month=2026-10');
      expect(
        october.body.data.rows.find((r: { accountCode: string }) => r.accountCode === 'C1'),
      ).toMatchObject({
        debit: '0.00',
        closing: '3650.00',
      });

      const ledger = await report('accounts-balance', accountant, `accountSheetId=${cashSheet}`);
      expect(ledger.body.data.rows.map((r: { source: string }) => r.source)).toEqual([
        'appointment_payment',
        'sale_payment',
        'journal',
        'journal',
      ]);
      expect(ledger.body.data.summary).toEqual({ opening: '0.00', closing: '3650.00' });
      expect(ledger.body.data.rows[3].balance).toBe('3650.00');
    });

    it('lists the finance report (journal lines) and the expenses report', async () => {
      const finance = await report('finance', accountant, 'month=2026-09');
      expect(finance.body.data.rows).toHaveLength(4);
      expect(finance.body.data.totals).toEqual({ debit: '1350.00', credit: '1350.00' });
      const expenses = await report('expenses', accountant, 'from=2026-09-01&to=2026-09-30');
      expect(expenses.body.data.summary.byCategory).toEqual([{ category: 'Electricity', amount: '750.00' }]);
    });

    it('gives Payments & Sales the values of every sale products filter', async () => {
      const approver = await createStaff(fake, { role: 'payment_approver', branchId: lahoreId });
      const warehouse = await createBranch({ code: 'WHS', city: 'Lahore' });
      await AppDataSource.query(`UPDATE branches SET kind = 'warehouse' WHERE id = $1`, [warehouse.id]);
      const category = await api('post', `/branch/categories?branchId=${warehouse.id}`, superAdmin).send({
        name: 'Skin',
      });
      const stock = await api('post', `/branch/products?branchId=${warehouse.id}`, superAdmin).send({
        name: 'Warehouse Serum',
        categoryId: category.body.data.id,
      });
      expect(stock.status).toBe(201);
      const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

      const all = await report('sale-products/filters', approver);
      expect(all.status).toBe(200);
      expect(all.body.data.products).toEqual([{ id: stock.body.data.id, name: 'Warehouse Serum' }]);
      expect(ids(all.body.data.accounts)).toEqual(expect.arrayContaining([cashSheet, bankSheet]));
      expect(ids(all.body.data.staff)).toEqual(expect.arrayContaining([frontDesk.id, islamabadAdmin.id]));

      const lahore = await report('sale-products/filters', approver, `branchId=${lahoreId}`);
      expect(ids(lahore.body.data.products)).toEqual([serum]);
      expect(ids(lahore.body.data.staff)).toContain(frontDesk.id);
      expect(ids(lahore.body.data.staff)).not.toContain(islamabadAdmin.id);

      for (const filter of [`productId=${serum}`, `accountSheetId=${cashSheet}`, `createdBy=${frontDesk.id}`])
        expect((await report('sale-products', approver, `month=2026-09&${filter}`)).status).toBe(200);
      expect((await report('sale-products/filters', frontDesk)).status).toBe(403);
    });

    it('gives Payments & Sales the values of every appointment payments filter', async () => {
      const approver = await createStaff(fake, { role: 'payment_approver', branchId: lahoreId });
      const isb = (await AppDataSource.query(`SELECT id FROM branches WHERE code = 'ISB'`))[0].id as string;
      const isbDoctorUser = await createStaff(fake, { role: 'doctor', branchId: isb });
      const isbDoctor = await api('post', '/branch/doctors', islamabadAdmin).send({
        staffId: isbDoctorUser.id,
        displayName: 'Dr. Islamabad',
      });
      expect(isbDoctor.status).toBe(201);

      const all = await report('appointment-payments/filters', approver);
      expect(all.status).toBe(200);
      expect(all.body.data.doctors).toEqual([
        { id: isbDoctor.body.data.id, name: 'Dr. Islamabad · ISB' },
        { id: doctorId, name: 'Dr. Shawana · LHR' },
      ]);
      expect(all.body.data.accounts.map((a: { id: string }) => a.id)).toEqual(
        expect.arrayContaining([cashSheet, bankSheet]),
      );

      const lahore = await report('appointment-payments/filters', approver, `branchId=${lahoreId}`);
      expect(lahore.body.data.doctors).toEqual([{ id: doctorId, name: 'Dr. Shawana' }]);

      const rowsFor = async (filter: string) =>
        (await report('appointment-payments', approver, `month=2026-09&${filter}`)).body.data.rows;
      expect(await rowsFor(`doctorId=${doctorId}`)).toHaveLength(1);
      expect(await rowsFor(`doctorId=${isbDoctor.body.data.id}`)).toHaveLength(0);
      expect(await rowsFor(`accountSheetId=${cashSheet}`)).toHaveLength(1);
      expect((await report('appointment-payments/filters', frontDesk)).status).toBe(403);

      const accountant = await createStaff(fake, { role: 'accountant', branchId: lahoreId });
      const forAccountant = await report('appointment-payments/filters', accountant);
      expect(forAccountant.status).toBe(200);
      expect(forAccountant.body.data.doctors).toHaveLength(2);

      const appointmentRows = async (type: string) => ({
        payments: (await report('appointment-payments', accountant, `month=2026-09&appointmentType=${type}`))
          .body.data.rows,
        appointments: (await report('appointments', accountant, `month=2026-09&appointmentType=${type}`)).body
          .data.rows,
      });
      const mainBefore = await appointmentRows('main');
      expect(mainBefore.payments).toHaveLength(1);
      expect(mainBefore.appointments.length).toBeGreaterThan(0);
      expect((await appointmentRows('repeat')).payments).toHaveLength(0);
      const paid = mainBefore.payments[0].id as string;
      await AppDataSource.query(`UPDATE appointments SET repeat_no = 1, repeat_of_id = id WHERE id = $1`, [
        paid,
      ]);
      const repeat = await appointmentRows('repeat');
      expect(repeat.payments.map((r: { id: string }) => r.id)).toEqual([paid]);
      expect(repeat.appointments.map((r: { id: string }) => r.id)).toEqual([paid]);
      expect((await appointmentRows('main')).payments).toHaveLength(0);
      await AppDataSource.query(
        `UPDATE appointments SET repeat_no = NULL, repeat_of_id = NULL WHERE id = $1`,
        [paid],
      );
      expect((await report('appointments', accountant, 'appointmentType=other')).status).toBe(400);
    });

    it('builds the sale, purchase and stock reports', async () => {
      const sales = await report('sale-products', frontDesk, 'month=2026-09');
      expect(sales.body.data.rows).toHaveLength(1);
      expect(sales.body.data.rows[0]).toMatchObject({
        products: 'Serum x 2',
        totalQty: '2.000',
        total: '2000.00',
        received: '2000.00',
        remaining: '0.00',
        payment: 'Cash',
        invoiceNo: 'LHR-000001',
      });
      expect(sales.body.data.totals).toMatchObject({ total: '2000.00', totalQty: '2.000' });
      const setPayment = (status: string, received: string, remaining: string) =>
        AppDataSource.query(
          'UPDATE sales SET payment_status = $1, received = $2, remaining = $3 WHERE invoice_no = $4',
          [status, received, remaining, 'LHR-000001'],
        );
      await setPayment('partial', '1500', '500');
      expect((await report('sale-products', frontDesk, 'month=2026-09')).body.data.totals).toMatchObject({
        received: '1500.00',
        remaining: '500.00',
      });
      await setPayment('unpaid', '0', '2000');
      expect((await report('sale-products', frontDesk, 'month=2026-09')).body.data.rows).toHaveLength(0);
      await setPayment('paid', '2000', '0');
      expect(sales.body.data.columns[0]).toEqual({ key: 'sr', label: 'Sr.' });
      expect(sales.body.data.rows[0].sr).toBe(1);
      const wide = (await report('sale-products', frontDesk, 'month=2026-09&layout=products')).body.data;
      expect(wide.columns.map((c: { label: string }) => c.label)).toEqual([
        'Sr.',
        'Sale ID',
        'Date',
        'Customer',
        'Phone',
        'Serum',
        'Qty',
        'Price',
        ...(region.clinic ? ['Labels'] : []),
        'Total Qty',
        'Total Amount',
        'Discount',
        'Received',
        'Remaining',
        'Payment',
      ]);
      expect(wide.rows[0]).toMatchObject({ sr: 1, p0Name: 'Serum', p0Qty: '2', p0Price: '2000' });
      expect(wide.totals).toMatchObject({ p0Qty: '2', p0Price: '2000', totalQty: '2', received: '2000.00' });
      const csv = await request(app)
        .get('/api/v1/branch/reports/sale-products?month=2026-09&layout=products&format=csv')
        .set(bearer(frontDesk));
      expect(csv.text.split(String.fromCharCode(13, 10))[0]).toContain(
        'Sr.,Sale ID,Date,Customer,Phone,Serum,Qty,Price',
      );
      const byCustomer = await report('sale-products', frontDesk, 'month=2026-09&customer=ayes');
      expect(byCustomer.body.data.rows).toHaveLength(1);
      const online = await report('sale-products', frontDesk, 'month=2026-09&saleType=online');
      expect(online.body.data.rows).toHaveLength(0);
      const purchases = await report('purchases', accountant, 'month=2026-09');
      expect(purchases.body.data.rows[0]).toMatchObject({
        supplier: 'Falcon',
        qty: '10.000',
        amount: '10000.00',
      });
      const stock = await report('stock', admin, 'month=2026-09');
      expect(stock.body.data.totals).toMatchObject({ bought: '10.000', sold: '2.000' });
      expect((await report('purchases', frontDesk)).status).toBe(403);
    });

    it('builds the appointment, doctor sale and patient history reports', async () => {
      const appointments = await report('appointments', frontDesk, 'month=2026-09');
      expect(appointments.body.data.rows[0]).toMatchObject({
        doctor: 'Dr. Shawana',
        amount: '5000.00',
        methods: 'cash, online',
      });
      const [isb] = await AppDataSource.query(`SELECT id FROM branches WHERE code = 'ISB'`);
      for (const role of ['accountant', 'payment_approver'] as const) {
        const elsewhere = await createStaff(fake, { role, branchId: isb.id });
        const every = await report('appointments', elsewhere, 'month=2026-09');
        expect(every.status).toBe(200);
        expect(every.body.data.rows).toHaveLength(appointments.body.data.rows.length);
        const lahoreOnly = await report('appointments', elsewhere, `month=2026-09&branchId=${lahoreId}`);
        expect(lahoreOnly.body.data.rows).toHaveLength(appointments.body.data.rows.length);
      }
      const isbAdminView = await report('appointments', islamabadAdmin, 'month=2026-09');
      expect(isbAdminView.body.data.rows).toHaveLength(0);
      const enteredBy = appointments.body.data.rows[0].enteredBy as string;
      expect(enteredBy).toBeTruthy();
      const appointmentsByEntry = await report(
        'appointments',
        frontDesk,
        `month=2026-09&enteredBy=${encodeURIComponent(enteredBy)}`,
      );
      expect(appointmentsByEntry.body.data.rows).toHaveLength(appointments.body.data.rows.length);
      expect(
        (await report('appointments', frontDesk, 'month=2026-09&enteredBy=Nobody')).body.data.rows,
      ).toHaveLength(0);
      const appointmentEntryFilters = await api('get', '/branch/reports/appointments/filters', frontDesk);
      expect(appointmentEntryFilters.status).toBe(200);
      expect(appointmentEntryFilters.body.data.enteredBy).toContain(enteredBy);
      const cashOnly = await report('appointments', frontDesk, 'month=2026-09&method=cash');
      expect(cashOnly.body.data.totals.amount).toBe('3000.00');
      const payments = await report('appointment-payments', frontDesk, `accountSheetId=${bankSheet}`);
      expect(payments.body.data.totals.amount).toBe('2000.00');

      const doctorSales = await report('doctor-sales', doctorUser);
      expect(doctorSales.body.data.rows[0]).toMatchObject({
        total: '2000.00',
        commissionPercent: '4.00',
        commission: '80.00',
        enteredBy: `${frontDesk.firstName} ${frontDesk.lastName}`,
      });
      const byEntry = await report('doctor-sales', doctorUser, `createdBy=${frontDesk.id}`);
      expect(byEntry.body.data.rows).toHaveLength(doctorSales.body.data.rows.length);
      const byOther = await report('doctor-sales', doctorUser, `createdBy=${doctorUser.id}`);
      expect(byOther.body.data.rows).toHaveLength(0);
      const entryFilters = await api('get', '/branch/reports/doctor-sales/filters', doctorUser);
      expect(entryFilters.status).toBe(200);
      expect(entryFilters.body.data.staff).toEqual([
        { id: frontDesk.id, name: `${frontDesk.firstName} ${frontDesk.lastName}` },
      ]);
      expect((await api('get', '/branch/reports/doctor-sales/filters', frontDesk)).status).toBe(403);
      expect((await report('doctor-sales', frontDesk)).status).toBe(403);

      const history = await report('patient-history', admin);
      expect(history.body.data.rows[0]).toMatchObject({
        sr: 1,
        patientCode: expect.stringMatching(/^PatID-\d+$/),
        namePhone: expect.stringContaining('Ayesha'),
        menopauseStage: 'perimenopause',
        hotFlushes: 4,
        somaticMrs: 4,
        psychologicalMrs: 2,
        totalMrs: 6,
        fsh: '42',
        progesteroneTreatment: 'Take one capsule every day at bed time',
      });
    });

    it('finds a product and a doctor sale in every branch, office and online', async () => {
      const isb = (await AppDataSource.query(`SELECT id FROM branches WHERE code = 'ISB'`))[0].id as string;
      const copy = async (table: string, id: string, changes: object) =>
        (
          await AppDataSource.query(
            `INSERT INTO ${table} SELECT (jsonb_populate_record(t, $2::jsonb || jsonb_build_object('id', gen_random_uuid()))).*
               FROM ${table} t WHERE t.id = $1 RETURNING id`,
            [id, JSON.stringify(changes)],
          )
        )[0].id as string;
      const [office] = await AppDataSource.query(`SELECT id, branch_id AS "branchId" FROM sales LIMIT 1`);
      const [item] = await AppDataSource.query(`SELECT id FROM sale_items WHERE sale_id = $1 LIMIT 1`, [
        office.id,
      ]);
      const chained = await copy('products', serum, { branch_id: isb, origin_product_id: serum });
      const nested = await copy('products', serum, {
        branch_id: isb,
        origin_product_id: chained,
        name: 'Serum old',
      });
      const unlinked = await copy('products', serum, {
        branch_id: isb,
        origin_product_id: null,
        name: ' SERUM ',
      });
      const other = await copy('products', serum, {
        branch_id: isb,
        origin_product_id: null,
        name: 'Cream',
      });
      const soldIds: string[] = [];
      for (const [index, product] of [chained, nested, unlinked, other].entries()) {
        const sale = await copy('sales', office.id, {
          branch_id: isb,
          invoice_seq: 900 + index,
          invoice_no: `ISB-00090${index}`,
          sale_type: 'online',
          gdn_no: null,
          delivery_status: 'delivered',
        });
        await copy('sale_items', item.id, { sale_id: sale, product_id: product, branch_id: isb });
        soldIds.push(sale);
      }
      const numbers = (rows: { invoiceNo: string }[]) => rows.map((r) => r.invoiceNo).sort();
      const found = ['ISB-000900', 'ISB-000901', 'ISB-000902', 'LHR-000001'];

      const list = await api('get', `/branch/sales?productId=${serum}&pageSize=50`, superAdmin);
      expect(numbers(list.body.data)).toEqual(found);
      const products = await report('sale-products', superAdmin, `productId=${serum}`);
      expect(numbers(products.body.data.rows)).toEqual(found);

      const extra = await copy('sale_items', item.id, {
        sale_id: soldIds[0],
        product_id: other,
        branch_id: isb,
        qty: '3',
      });
      const itemBefore = await AppDataSource.query(
        'SELECT qty, unit_price, discount_amount, line_total FROM sale_items WHERE id = $1',
        [extra],
      );
      await AppDataSource.query(
        'UPDATE sale_items SET unit_price = 350, discount_amount = 50, line_total = 1000 WHERE id = $1',
        [extra],
      );
      await AppDataSource.query(
        `UPDATE sales SET total_qty = 5, subtotal = 3000, discount_amount = 100, delivery_charge = 200,
                total = 3100, received = 1000, remaining = 2100, payment_status = 'partial' WHERE id = $1`,
        [soldIds[0]],
      );
      const split = (await report('sale-products', superAdmin, 'layout=lines&saleType=online')).body.data;
      const start = split.rows.findIndex((r: { invoice?: string }) => r.invoice === 'ISB-000900');
      const [first, second, delivery, total, gap] = split.rows.slice(start, start + 5);
      const head = {
        sr: first.sr,
        branch: first.branch,
        entry: 'Sale',
        no: 'ISB-000900',
        date: first.date,
        customer: first.customer,
        phone: first.phone,
        saleType: 'Online sale',
        payment: first.payment,
        account: first.account,
        status: 'Partly paid',
      };
      for (const row of [first, second, delivery]) expect(row).toMatchObject(head);
      const byPrice = [first, second].sort((a, b) => Number(b.net) - Number(a.net));
      expect(byPrice[0]).toMatchObject({ gross: '2000.00', discount: '66.67', net: '1933.33' });
      expect(byPrice[1]).toMatchObject({ gross: '1050.00', discount: '83.33', net: '966.67' });
      expect(delivery).toMatchObject({ product: 'Delivery charge', gross: '200.00', net: '200.00' });
      expect(total).toEqual({
        product: 'Sale total',
        qty: '5',
        gross: '3250.00',
        discount: '150.00',
        net: '3100.00',
        received: '1000.00',
        remaining: '2100.00',
      });
      const sum = (key: string) =>
        [first, second, delivery].reduce((n, r) => n + Number(r[key]), 0).toFixed(2);
      for (const key of ['gross', 'discount', 'net', 'received', 'remaining'])
        expect(sum(key)).toBe(total[key]);
      expect(gap).toEqual({});
      const labels = split.columns.map((c: { label: string }) => c.label);
      expect(labels.slice(labels.indexOf('Gross amount'), labels.indexOf('Gross amount') + 3)).toEqual([
        'Gross amount',
        'Discount',
        'Net amount',
      ]);
      expect(labels[0]).toBe('Sr No.');
      const invoices = split.rows.filter((r: { entry?: string }) => r.entry === 'Sale');
      expect(invoices[0].sr).toBe(new Set(invoices.map((r: { no: string }) => r.no)).size);
      expect(invoices.at(-1).sr).toBe(1);
      expect(labels).not.toContain('Actual amount');
      const sheet = await report('sale-products', superAdmin, 'layout=lines&saleType=online&format=csv');
      expect(sheet.text.trimEnd().split('\r\n').at(-1)).toMatch(/^Total,/);
      const [old] = itemBefore as Record<string, string>[];
      await AppDataSource.query(
        'UPDATE sale_items SET unit_price = $2, discount_amount = $3, line_total = $4 WHERE id = $1',
        [extra, old!.unit_price, old!.discount_amount, old!.line_total],
      );
      const mixed = (await report('sale-products', superAdmin, `productId=${serum}`)).body.data;
      expect(mixed.columns).toEqual(
        expect.arrayContaining([
          { key: 'productQty', label: 'Serum Qty' },
          { key: 'productAmount', label: 'Serum Amount' },
        ]),
      );
      expect(mixed.rows.find((r: { id: string }) => r.id === soldIds[0])).toMatchObject({
        productQty: '2.000',
        productAmount: '2000.00',
        totalQty: '5.000',
      });
      expect(mixed.totals).toMatchObject({
        productQty: '8.000',
        productAmount: '8000.00',
        totalQty: '11.000',
      });
      const plain = (await report('sale-products', superAdmin)).body.data;
      expect(plain.columns.map((c: { key: string }) => c.key)).not.toContain('productQty');
      const byProduct = (await report('sale-products', superAdmin, 'layout=summary')).body.data;
      expect(byProduct.columns.map((c: { label: string }) => c.label)).toEqual([
        'Product',
        'Sales',
        'Units Sold',
        'Amount',
      ]);
      const unitsOf = (rows: { product: string; units: string; sales: number }[]) =>
        Object.fromEntries(rows.map((r) => [r.product, [r.units, r.sales]]));
      expect(unitsOf(byProduct.rows)).toEqual({ Serum: ['6', 3], Cream: ['5', 2], 'Serum old': ['2', 1] });
      expect(Number(byProduct.totals.units)).toBe(Number(plain.totals.totalQty));
      expect(byProduct.totals.sales).toBe(
        String(
          plain.rows.filter((r: { id?: string; saleType: string }) => r.saleType !== 'Replacement').length,
        ),
      );
      const serumOnly = (await report('sale-products', superAdmin, `layout=summary&productId=${serum}`)).body
        .data;
      expect(unitsOf(serumOnly.rows)).toEqual({ Serum: ['6', 3], 'Serum old': ['2', 1] });
      await AppDataSource.query('DELETE FROM sale_items WHERE id = $1', [extra]);

      const doctorSales = await report('doctor-sales', superAdmin, `doctorId=${doctorId}&productId=${serum}`);
      expect(numbers(doctorSales.body.data.rows)).toEqual(found);
      const types = doctorSales.body.data.rows.map((r: { saleType: string }) => r.saleType);
      expect(new Set(types)).toEqual(new Set(['Office sale', 'Online sale']));
      const online = await report('doctor-sales', superAdmin, 'saleType=online');
      expect(numbers(online.body.data.rows)).toEqual([...found.slice(0, 3), 'ISB-000903']);

      await AppDataSource.query('DELETE FROM sale_items WHERE sale_id = ANY($1)', [soldIds]);
      await AppDataSource.query('DELETE FROM sales WHERE id = ANY($1)', [soldIds]);
      await AppDataSource.query('DELETE FROM products WHERE id = ANY($1)', [
        [nested, chained, unlinked, other],
      ]);
    });

    it('exports CSV', async () => {
      const csv = await report('sale-products', frontDesk, 'month=2026-09&format=csv');
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.headers['content-disposition']).toContain('sale-products-report.csv');
      const lines = csv.text.replace('﻿', '').trim().split('\r\n');
      expect(lines[0]).toBe(
        'Sr.,Invoice,Date,Entry Date,Customer,Phone,City,Sale Type,Sale City,Products,Total Qty,Total Amount,Discount,After Discount,Received,Remaining,Payment,Account',
      );
      expect(lines[1]).toContain('1,LHR-000001,2026-09-10,');
      expect(lines[1]).toContain(',Ayesha,');
      expect(lines[2]?.startsWith('Total,')).toBe(true);
    });

    it('keeps branches apart and gives super admin every branch with a breakdown', async () => {
      await api('post', '/branch/journal-entries', islamabadAdmin).send({
        date: '2026-09-15',
        narration: 'Opening cash',
        lines: [
          { accountSheetId: isbCash, debit: '300' },
          { accountSheetId: isbCash, credit: '300' },
        ],
      });
      const own = await report('finance', islamabadAdmin, 'month=2026-09');
      expect(own.body.data.rows).toHaveLength(2);
      const all = await report('finance', superAdmin, 'month=2026-09');
      expect(all.body.data.columns[0]).toEqual({ key: 'branch', label: 'Branch' });
      expect(all.body.data.rows).toHaveLength(6);
      expect(all.body.data.byBranch).toEqual([
        { branch: 'ISB', debit: '300.00', credit: '300.00' },
        { branch: 'LHR', debit: '1350.00', credit: '1350.00' },
      ]);
      const one = await report('finance', superAdmin, `month=2026-09&branchId=${lahoreId}`);
      expect(one.body.data.rows).toHaveLength(4);
    });
  });

  describe('dashboard', () => {
    it('returns the KPIs each role may see', async () => {
      const adminView = await api('get', '/branch/dashboard?year=2026', admin);
      expect(adminView.status).toBe(200);
      expect(adminView.body.data.counts).toEqual({ patients: 1, products: 1 });
      expect(adminView.body.data.charts.salesAmount[8]).toBe('2000.00');
      expect(adminView.body.data.charts.appointmentAmount[8]).toBe('5000.00');
      expect(adminView.body.data.charts.appointmentCount).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
      expect(adminView.body.data.charts.productSales[0]).toMatchObject({ product: 'Serum' });
      expect(adminView.body.data.stock).toBeDefined();
      expect(adminView.body.data.pendingDeliveries).toBe(0);

      const doctorView = await api('get', '/branch/dashboard', doctorUser);
      expect(doctorView.body.data.appointments).toBeDefined();
      expect(doctorView.body.data.sales).toBeUndefined();
      expect(doctorView.body.data.stock).toBeUndefined();

      const all = await api('get', '/branch/dashboard', superAdmin);
      expect(all.body.data.scope).toBe('all_branches');
      expect(all.body.data.byBranch.map((b: { branch: string }) => b.branch)).toEqual(['ISB', 'LHR']);
    });

    it('counts what was entered today, whatever its own date', async () => {
      const booked = async (who = superAdmin, query = '') =>
        api('get', `/branch/dashboard/booked-today${query}`, who);
      const all = await booked();
      expect(all.status).toBe(200);
      const lahore = all.body.data.branches.find((b: { branch: string }) => b.branch === 'LHR');
      expect(lahore).toMatchObject({
        salesCount: 1,
        salesAmount: '2000.00',
        appointmentsCount: 1,
        appointmentsAmount: '5000.00',
      });
      expect(all.body.data.yesterdayAmount).toBe('0.00');
      const one = await booked(superAdmin, `?branchId=${lahoreId}`);
      expect(one.body.data).toMatchObject({ salesAmount: '2000.00', appointmentsAmount: '5000.00' });
      expect(one.body.data.branches).toHaveLength(1);

      const shift = (interval: string) =>
        AppDataSource.query(`UPDATE sales SET created_at = created_at ${interval}`);
      await shift("- interval '1 day'");
      const moved = await booked();
      const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(
        Date.now() - 86_400_000,
      );
      const earlier = await booked(superAdmin, `?date=${yesterday}`);
      await shift("+ interval '1 day'");
      expect(earlier.body.data).toMatchObject({
        date: yesterday,
        salesAmount: '2000.00',
        appointmentsAmount: '0.00',
        yesterdayAmount: '0.00',
      });
      expect((await booked(superAdmin, '?date=2999-01-01')).body.data.date).toBe(all.body.data.date);

      const [dispatch] = (await AppDataSource.query(
        `SELECT id FROM branches WHERE kind::text = 'dispatch' AND deleted_at IS NULL LIMIT 1`,
      )) as { id: string }[];
      if (!dispatch)
        await AppDataSource.query(
          `INSERT INTO branches (name, code, city, kind, status) VALUES ('Al-Latif Center', 'ALC', 'Lahore', 'dispatch', 'active')`,
        );
      await AppDataSource.query(`UPDATE sales SET sale_type = 'online', delivery_status = 'pending'`);
      const online = await booked();
      await AppDataSource.query(`UPDATE sales SET sale_type = 'office', delivery_status = NULL`);
      const row = (code: string) =>
        online.body.data.branches.find((b: { branch: string }) => b.branch === code);
      expect(row('LHR')).toMatchObject({ salesCount: 0, salesAmount: '0.00', appointmentsAmount: '5000.00' });
      const alc = online.body.data.branches.at(-1);
      expect(alc).toMatchObject({ salesCount: 1, salesAmount: '2000.00', appointmentsAmount: '0.00' });
      expect(online.body.data.salesAmount).toBe('2000.00');
      expect((await booked(superAdmin, '?date=19-12-2026')).status).toBe(400);
      expect(moved.body.data).toMatchObject({ salesAmount: '0.00', yesterdayAmount: '2000.00' });
      expect((await booked(admin)).status).toBe(403);
    });

    it('breaks one month down day by day for the revenue chart', async () => {
      const total = (values: (string | number)[]) => values.reduce<number>((sum, v) => sum + Number(v), 0);
      const adminView = await api('get', '/branch/dashboard/daily-revenue?month=2026-09', admin);
      expect(adminView.status).toBe(200);
      expect(adminView.body.data.days).toHaveLength(30);
      expect(adminView.body.data.days[0]).toBe('2026-09-01');
      expect(total(adminView.body.data.salesAmount)).toBe(2000);
      expect(total(adminView.body.data.appointmentAmount)).toBe(5000);
      expect(total(adminView.body.data.appointmentCount)).toBe(1);

      const doctorView = await api('get', '/branch/dashboard/daily-revenue?month=2026-09', doctorUser);
      expect(doctorView.body.data.salesAmount).toBeUndefined();
      expect(doctorView.body.data.appointmentAmount).toBeDefined();

      const all = await api('get', '/branch/dashboard/daily-revenue?month=2026-09', superAdmin);
      expect(total(all.body.data.appointmentAmount)).toBeGreaterThanOrEqual(5000);

      const bad = await api('get', '/branch/dashboard/daily-revenue?month=2026-13', admin);
      expect(bad.status).toBe(400);
    });

    it('lists the top products of today, this month or this year', async () => {
      const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
      const top = (who: { id: string }, range: string) =>
        api('get', `/branch/dashboard/top-products?range=${range}`, who);
      const today = await top(admin, 'today');
      expect(today.status).toBe(200);
      expect(today.body.data).toMatchObject({ range: 'today', from: day, to: day });
      expect((await top(admin, 'month')).body.data.from).toBe(`${day.slice(0, 7)}-01`);
      const year = (await top(superAdmin, 'year')).body.data;
      expect(year.from).toBe(`${day.slice(0, 4)}-01-01`);
      if (day.startsWith('2026')) {
        expect(year.items[0]).toMatchObject({ product: 'Serum' });
        expect(Number(year.items[0].qty)).toBeGreaterThan(0);
      }
      const september = (await top(superAdmin, 'month&date=2026-09-15')).body.data;
      expect(september).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
      expect(september.items[0]).toMatchObject({ product: 'Serum' });
      expect((await top(superAdmin, 'month&date=2026-08-15')).body.data).toMatchObject({
        to: '2026-08-31',
        items: [],
      });
      expect((await top(admin, 'today&date=2026-09-15')).body.data).toMatchObject({
        from: '2026-09-15',
        to: '2026-09-15',
      });
      expect((await top(admin, 'year&date=2025-02-01')).body.data).toMatchObject({
        from: '2025-01-01',
        to: '2025-12-31',
      });
      expect((await top(admin, 'today&date=2999-01-01')).body.data.to).toBe(day);
      const days = (await top(superAdmin, 'today&date=2026-09-01&to=2026-09-30')).body.data;
      expect(days).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
      expect(days.items[0]).toMatchObject({ product: 'Serum' });
      expect((await top(admin, 'today&date=2026-09-30&to=2026-09-01')).body.data).toMatchObject({
        from: '2026-09-01',
        to: '2026-09-30',
      });
      expect((await top(admin, 'week')).status).toBe(400);
      expect((await top(doctorUser, 'month')).status).toBe(403);
    });

    it('counts only approved payments of completed sales as revenue', async () => {
      const figures = async () => {
        const all = (
          await api('get', '/branch/dashboard?year=2026&from=2026-09-01&to=2026-09-30', superAdmin)
        ).body.data;
        const days = (await api('get', '/branch/dashboard/daily-revenue?month=2026-09', superAdmin)).body
          .data;
        const lahore = all.byBranch.find((b: { branch: string }) => b.branch === 'LHR');
        const doctor = all.doctorsByBranch[0].doctors[0];
        expect([doctor.officeSales, doctor.onlineSales]).toEqual([
          lahore.officeSalesMonth,
          lahore.onlineSalesMonth,
        ]);
        return [
          all.sales.month.revenue,
          all.charts.salesAmount[8],
          lahore.salesMonth,
          lahore.officeSalesMonth,
          lahore.onlineSalesMonth,
          days.salesAmount.reduce((sum: number, v: string) => sum + Number(v), 0),
        ].map(Number);
      };
      const office = [2000, 2000, 2000, 2000, 0, 2000];
      const online = [2000, 2000, 2000, 0, 2000, 2000];
      const none = [0, 0, 0, 0, 0, 0];
      const set = (sql: string) => AppDataSource.query(`UPDATE sales SET ${sql}`);
      expect(await figures()).toEqual(office);

      await set("payment_status = 'partial'");
      expect(await figures()).toEqual(office);
      await set("payment_status = 'unpaid'");
      expect(await figures()).toEqual(none);
      await set("payment_status = 'paid', sale_type = 'online', delivery_status = 'pending'");
      expect(await figures()).toEqual(none);
      await set("delivery_status = 'dispatched'");
      expect(await figures()).toEqual(online);
      await AppDataSource.query('UPDATE sale_payments SET approved_at = NULL');
      expect(await figures()).toEqual(none);

      await AppDataSource.query('UPDATE sale_payments SET approved_at = created_at');
      await set("sale_type = 'office', delivery_status = NULL");
      expect(await figures()).toEqual(office);
    });

    it('splits the bills of a doctor by branch and by whether they are completed', async () => {
      const bills = async () =>
        (await api('get', '/branch/dashboard?from=2026-09-01&to=2026-09-30', superAdmin)).body.data
          .doctorsByBranch[0].doctors[0].bills;
      await AppDataSource.query('UPDATE sale_payments SET approved_at = NULL');
      const unapproved = await bills();
      await AppDataSource.query('UPDATE sale_payments SET approved_at = created_at');
      expect(unapproved).toEqual([{ branch: null, amount: '2000.00' }]);

      const [islamabad] = await AppDataSource.query(`SELECT id FROM branches WHERE code = 'ISB'`);
      await AppDataSource.query('UPDATE sales SET branch_id = $1', [islamabad.id]);
      const elsewhere = await bills();
      await AppDataSource.query('UPDATE sales SET branch_id = $1', [lahoreId]);
      expect(elsewhere).toEqual([{ branch: 'ISB', amount: '2000.00' }]);
    });

    it('splits the revenue of every branch between its doctors', async () => {
      const overview = async () =>
        (await api('get', '/branch/dashboard?from=2026-09-01&to=2026-09-30', superAdmin)).body.data;
      const doctorPart = {
        doctorId,
        doctor: 'Dr. Shawana',
        amount: '7000.00',
        appointmentPay: '5000.00',
        officeSales: '2000.00',
        onlineSales: '0.00',
        appointments: expect.any(Number),
      };
      const own = await overview();
      expect(own.contribution.branches[0].parts[0].appointments).toBe(own.appointments.month.count);
      expect(own.appointments.month.count).toBeGreaterThan(0);
      expect(own.contribution).toEqual({
        total: '7000.00',
        branches: [{ branch: 'LHR', name: expect.any(String), amount: '7000.00', parts: [doctorPart] }],
      });
      expect(Number(own.contribution.total)).toBe(
        Number(own.sales.month.revenue) + Number(own.appointments.month.amount),
      );

      const [islamabad] = await AppDataSource.query(`SELECT id FROM branches WHERE code = 'ISB'`);
      await AppDataSource.query('UPDATE sale_payments SET branch_id = $1', [islamabad.id]);
      const office = await overview();
      await AppDataSource.query(
        `UPDATE sales SET branch_id = $1, sale_type = 'online', delivery_status = 'dispatched'`,
        [islamabad.id],
      );
      const online = await overview();
      await AppDataSource.query('UPDATE sales SET doctor_recorded = true, doctor_id = NULL');
      const unassigned = await overview();
      await AppDataSource.query(
        `UPDATE sales SET branch_id = $1, sale_type = 'office', delivery_status = NULL, doctor_recorded = false`,
        [lahoreId],
      );
      await AppDataSource.query('UPDATE sale_payments SET branch_id = $1', [lahoreId]);

      const amounts = (data: Awaited<ReturnType<typeof overview>>) =>
        data.contribution.branches.map(
          (b: { branch: string; amount: string; parts: { doctor: string | null }[] }) => [
            b.branch,
            b.amount,
            b.parts.map((p) => p.doctor),
          ],
        );
      expect(amounts(office)).toEqual([
        ['LHR', '5000.00', ['Dr. Shawana']],
        ['ISB', '2000.00', ['Dr. Shawana']],
      ]);
      expect(amounts(online)).toEqual([['LHR', '7000.00', ['Dr. Shawana']]]);
      expect(online.doctorsByBranch[0].doctors[0]).toMatchObject({
        officeSales: '0.00',
        onlineSales: '2000.00',
      });
      expect(amounts(unassigned)).toEqual([
        ['LHR', '5000.00', ['Dr. Shawana']],
        ['ISB', '2000.00', [null]],
      ]);
    });

    it('shows the office sales that belong to none of the listed doctors', async () => {
      const lahore = async () =>
        (await api('get', '/branch/dashboard?from=2026-09-01&to=2026-09-30', superAdmin)).body.data
          .doctorsByBranch[0];
      await AppDataSource.query('UPDATE sales SET doctor_recorded = true, doctor_id = NULL');
      const unassigned = await lahore();
      await AppDataSource.query('UPDATE sales SET doctor_recorded = false');
      expect(unassigned.doctors[0].officeSales).toBe('0.00');
      expect(unassigned.otherOfficeSales).toEqual({
        amount: '2000.00',
        sharedAmount: '0.00',
        parts: [{ doctor: null, amount: '2000.00' }],
      });
    });

    it('limits the KPIs to a chosen period', async () => {
      const september = await api('get', '/branch/dashboard?from=2026-09-01&to=2026-09-30', admin);
      expect(september.body.data.period).toEqual({ from: '2026-09-01', to: '2026-09-30' });
      expect(september.body.data.sales.month.revenue).toBe('2000.00');
      expect(september.body.data.appointments.month.amount).toBe('5000.00');
      const august = await api('get', '/branch/dashboard?from=2026-08-01&to=2026-08-31', admin);
      expect(august.body.data.sales.month.revenue).toBe('0.00');
      const all = await api('get', '/branch/dashboard?from=2026-09-01&to=2026-09-30', superAdmin);
      expect(all.body.data.byBranch.find((b: { branch: string }) => b.branch === 'LHR')).toMatchObject({
        salesMonth: '2000.00',
        officeSalesMonth: '2000.00',
        onlineSalesMonth: '0.00',
        appointmentsMonth: '5000.00',
      });
      expect(all.body.data.doctorsByBranch).toEqual([
        {
          branch: 'LHR',
          name: expect.any(String),
          doctors: [
            expect.objectContaining({
              doctorId,
              doctor: 'Dr. Shawana',
              commissionPercent: '4.00',
              revenue: '5000.00',
              patientSales: '2000.00',
              commission: '80.00',
              officeSales: '2000.00',
              onlineSales: '0.00',
              bills: [{ branch: 'LHR', amount: '2000.00' }],
            }),
          ],
          otherOfficeSales: { amount: '0.00', sharedAmount: '0.00', parts: [] },
        },
      ]);
      expect(september.body.data.doctorsByBranch).toBeUndefined();
      expect(september.body.data.contribution).toBeUndefined();
      expect((await api('get', '/branch/dashboard?from=2026-09-30&to=2026-09-01', admin)).status).toBe(400);
    });
  });
});
