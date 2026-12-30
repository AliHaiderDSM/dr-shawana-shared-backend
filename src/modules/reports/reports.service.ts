import { region } from '../../config/region';
import Decimal from 'decimal.js';
import { AppDataSource } from '../../database/data-source';
import { repo } from '../../database/transaction';
import { breakdown, SqlFilter, sumBy, type Report, type ReportColumn } from '../../lib/report';
import { today } from '../../lib/validation';
import { BloodWorkResult } from '../clinical-records/blood-work-result.entity';
import { Consultation } from '../consultations/consultation.entity';
import { mrsScores } from '../consultations/section-schemas';
import { PrescriptionItem } from '../prescriptions/prescription-item.entity';
import {
  NO_DOCTOR,
  type AccountsBalanceQuery,
  type AppointmentPaymentsReportQuery,
  type AppointmentsReportQuery,
  type DoctorSalesQuery,
  type ExpensesReportQuery,
  type FinanceQuery,
  type PatientHistoryQuery,
  type PurchasesQuery,
  type SaleProductsQuery,
  type StockReportQuery,
  type BranchStockQuery,
} from './reports.schemas';
import { accountSheetsRepository } from '../accounts/accounts.repository';
import { ENTRY_KEY_SQL, ENTRY_NAME_SQL, entryKey } from '../appointments/entry-names';
import { lastVisitDoctorId, soldByDoctor } from '../doctors/doctor-visits';
import { phoneLike } from '../patients/phone';
import { productFamily } from '../products/product-family';
import { saleReplacements, saleSummaries } from '../returns/sale-links';

export interface ReportScope {
  branchId: string | null;
  doctorId: string | null;
}

type Row = Record<string, unknown>;

const query = (sql: string, params: unknown[]) => AppDataSource.query(sql, params) as Promise<Row[]>;

function build(
  scope: ReportScope,
  title: string,
  columns: ReportColumn[],
  rows: Row[],
  totalKeys: string[] = [],
  scale = 2,
): Report {
  const all = scope.branchId === null;
  return {
    title,
    columns: all ? [{ key: 'branch', label: 'Branch' }, ...columns] : columns,
    rows,
    ...(totalKeys.length > 0 ? { totals: sumBy(rows, totalKeys, scale) } : {}),
    ...(all && totalKeys.length > 0 ? { byBranch: breakdown(rows, totalKeys, scale) } : {}),
  };
}

const hasDeliveryCharge = (row: Row) => Number(row.deliveryCharge ?? 0) > 0;

const deliveryColumns = (rows: Row[]) =>
  rows.some(hasDeliveryCharge) ? [{ key: 'deliveryCharge', label: 'Delivery Charge' }] : [];

async function addProductFigures(rows: Row[], productId: string): Promise<string | null> {
  const [product] = await query('SELECT trim(name) AS name FROM products WHERE id = $1', [productId]);
  if (!product) return null;
  const figures = await query(
    `SELECT si.sale_id AS "saleId", SUM(si.qty)::text AS qty, SUM(si.line_total)::text AS amount
       FROM sale_items si
      WHERE si.sale_id = ANY($1::uuid[]) AND si.deleted_at IS NULL
        AND si.product_id IN (${productFamily('$2')})
      GROUP BY si.sale_id`,
    [rows.map((r) => r.id), productId],
  );
  const bySale = new Map(figures.map((f) => [f.saleId, f]));
  for (const row of rows) {
    row.productQty = bySale.get(row.id)?.qty ?? null;
    row.productAmount = bySale.get(row.id)?.amount ?? null;
  }
  return String(product.name);
}

async function saleProductsSummary(rows: Row[], productId: string | undefined): Promise<Report> {
  const lines = rows.length
    ? await query(
        `SELECT mode() WITHIN GROUP (ORDER BY trim(pr.name)) AS product, COUNT(DISTINCT si.sale_id)::int AS sales,
                trim_scale(SUM(si.qty))::text AS units, SUM(si.line_total)::text AS amount
           FROM sale_items si JOIN products pr ON pr.id = si.product_id
          WHERE si.sale_id = ANY($1::uuid[]) AND si.deleted_at IS NULL
            AND ($2::uuid IS NULL OR si.product_id IN (${productFamily('$2::uuid')}))
          GROUP BY lower(trim(pr.name))
          ORDER BY SUM(si.qty) DESC, lower(trim(pr.name))`,
        [rows.map((r) => r.id), productId ?? null],
      )
    : [];
  const units = lines.reduce((sum, line) => sum.plus(String(line.units)), new Decimal(0));
  return {
    title: 'Sale Products Report (product-wise)',
    columns: [
      { key: 'product', label: 'Product' },
      { key: 'sales', label: 'Sales' },
      { key: 'units', label: 'Units Sold' },
      { key: 'amount', label: 'Amount' },
    ],
    rows: lines,
    totals: {
      sales: String(rows.length),
      units: units.toString(),
      ...sumBy(lines, ['amount']),
    },
  };
}

async function saleProductsByProduct(scope: ReportScope, rows: Row[]): Promise<Report> {
  const lines = rows.length
    ? await query(
        `SELECT si.sale_id AS "saleId", pr.name, SUM(si.qty)::text AS qty, SUM(si.line_total)::text AS price
           FROM sale_items si JOIN products pr ON pr.id = si.product_id
          WHERE si.sale_id = ANY($1::uuid[]) AND si.deleted_at IS NULL
          GROUP BY si.sale_id, pr.name`,
        [rows.map((r) => r.id)],
      )
    : [];
  const pieces = rows.length
    ? await query(
        `SELECT ii.sale_id AS "saleId", pr.name, string_agg(ii.serial, ', ' ORDER BY ii.serial_no) AS serials
           FROM inventory_items ii JOIN products pr ON pr.id = ii.product_id
          WHERE ii.sale_id = ANY($1::uuid[]) AND ii.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM inventory_item_events re
                    WHERE re.item_id = ii.id AND re.reference_type = 'sale_replacement' AND re.type = 'sold'
                      AND re.reference_id IN (SELECT rp.id FROM sale_replacements rp WHERE rp.sale_id = ii.sale_id))
          GROUP BY ii.sale_id, pr.name`,
        [rows.map((r) => r.id)],
      )
    : [];
  const labelsOf = new Map(
    pieces.map((p) => [`${String(p.saleId)}|${String(p.name).trim().toLowerCase()}`, p.serials]),
  );
  const replaced = rows.length
    ? await query(
        `SELECT rp.sale_id AS "saleId", rp.id, rp.replacement_no AS "replacementNo", to_char(rp.date, 'YYYY-MM-DD') AS date,
                rp.status::text AS status, p.name, SUM(ri.qty)::text AS qty,
                (SELECT string_agg(y.serial, ', ' ORDER BY y.serial_no)
                   FROM (SELECT DISTINCT i.serial, i.serial_no FROM inventory_item_events e
                           JOIN inventory_items i ON i.id = e.item_id
                          WHERE e.reference_type = 'sale_replacement' AND e.reference_id = rp.id
                            AND e.type = 'sold' AND i.product_id = p.id) y) AS serials
           FROM sale_replacements rp
           JOIN sale_replacement_items ri ON ri.sale_replacement_id = rp.id AND ri.deleted_at IS NULL
           JOIN products p ON p.id = ri.product_id
          WHERE rp.sale_id = ANY($1::uuid[]) AND rp.deleted_at IS NULL AND rp.status <> 'rejected'
          GROUP BY rp.id, p.id
          ORDER BY rp.date, rp.replacement_seq`,
        [rows.map((r) => r.id)],
      )
    : [];
  const names = [...new Set([...lines, ...replaced].map((l) => String(l.name)))].sort((a, b) =>
    a.localeCompare(b),
  );
  const keyOf = new Map(names.map((name, i) => [name, `p${i}`]));
  const productColumns = names.flatMap((name) => {
    const key = keyOf.get(name)!;
    return [
      { key: `${key}Name`, label: name },
      { key: `${key}Qty`, label: 'Qty' },
      { key: `${key}Price`, label: 'Price' },
      ...(region.clinic ? [{ key: `${key}Labels`, label: 'Labels' }] : []),
    ];
  });
  const bySale = new Map<string, Row[]>();
  for (const line of lines)
    bySale.set(String(line.saleId), [...(bySale.get(String(line.saleId)) ?? []), line]);
  const totals: Record<string, Decimal> = {};
  const emptyProducts = () => {
    const cells: Row = {};
    for (const name of names) {
      const key = keyOf.get(name)!;
      cells[`${key}Name`] = '-';
      cells[`${key}Qty`] = '-';
      cells[`${key}Price`] = '-';
      cells[`${key}Labels`] = '-';
    }
    return cells;
  };
  const replacementRows = (row: Row) => {
    const mine = replaced.filter((r) => r.saleId === row.id);
    const firsts = mine.filter((r, index) => mine.findIndex((x) => x.id === r.id) === index);
    return firsts.map((first) => {
      const parts = mine.filter((r) => r.id === first.id);
      const cells: Row = {
        id: row.id,
        branchId: row.branchId,
        branch: row.branch,
        invoiceNo: first.replacementNo,
        date: first.date,
        customer: row.customer,
        phone: row.phone,
        totalQty: trimNumber(parts.reduce((sum, p) => sum.plus(String(p.qty)), new Decimal(0)).toString()),
        payment: replacementState(String(first.status)),
        ...emptyProducts(),
      };
      for (const part of parts) {
        const key = keyOf.get(String(part.name))!;
        cells[`${key}Name`] = part.name;
        cells[`${key}Qty`] = trimNumber(part.qty);
        cells[`${key}Labels`] = part.serials ?? '-';
      }
      return cells;
    });
  };
  const out = rows.flatMap((row) => {
    const cells: Row = {
      id: row.id,
      branchId: row.branchId,
      sr: row.sr,
      branch: row.branch,
      invoiceNo: row.invoiceNo,
      date: row.date,
      customer: row.customer,
      phone: row.phone,
      totalQty: row.totalQty,
      subAmount: row.subAmount,
      discount: row.discount,
      deliveryCharge: row.deliveryCharge,
      received: row.received,
      remaining: row.remaining,
      payment: row.payment,
      ...emptyProducts(),
    };
    for (const line of bySale.get(String(row.id)) ?? []) {
      const key = keyOf.get(String(line.name))!;
      cells[`${key}Name`] = line.name;
      cells[`${key}Qty`] = trimNumber(line.qty);
      cells[`${key}Price`] = trimNumber(line.price);
      cells[`${key}Labels`] =
        labelsOf.get(`${String(row.id)}|${String(line.name).trim().toLowerCase()}`) ?? '-';
      for (const [field, value] of [
        [`${key}Qty`, line.qty],
        [`${key}Price`, line.price],
      ] as const)
        totals[field] = (totals[field] ?? new Decimal(0)).plus(String(value ?? 0));
    }
    return [cells, ...replacementRows(row)];
  });
  const sums = sumBy(
    rows,
    ['totalQty', 'subAmount', 'discount', 'deliveryCharge', 'received', 'remaining'],
    2,
  );
  const report = build(
    scope,
    'Sale Products Report',
    [
      { key: 'sr', label: 'Sr.' },
      { key: 'invoiceNo', label: 'Sale ID' },
      { key: 'date', label: 'Date' },
      { key: 'customer', label: 'Customer' },
      { key: 'phone', label: 'Phone' },
      ...productColumns,
      { key: 'totalQty', label: 'Total Qty' },
      { key: 'subAmount', label: 'Total Amount' },
      { key: 'discount', label: 'Discount' },
      ...deliveryColumns(rows),
      { key: 'received', label: 'Received' },
      { key: 'remaining', label: 'Remaining' },
      { key: 'payment', label: 'Payment' },
    ],
    out,
  );
  return {
    ...report,
    columns: srFirst(report.columns),
    totals: {
      ...sums,
      totalQty: trimNumber(sums.totalQty),
      ...Object.fromEntries(
        Object.entries(totals).map(([key, value]) => [key, trimNumber(value.toString())]),
      ),
    },
  };
}

const REPLACEMENT_STATES: Record<string, string> = {
  pending_approval: 'Replacement · waiting for approval',
  approved: 'Replacement · approved, not sent',
  sent: 'Replacement · sent',
};

const replacementState = (status: string) => REPLACEMENT_STATES[status] ?? `Replacement · ${status}`;

const PAYMENT_STATES: Record<string, string> = {
  unpaid: 'Unpaid',
  partial: 'Partly paid',
  paid: 'Paid',
  awaiting_approval: 'Awaiting approval',
};

const REASONS: Record<string, string> = {
  damaged: 'Damaged on arrival',
  expired: 'Expired on arrival',
  wrong_item: 'Wrong item',
  customer_refused: 'Customer refused',
  not_delivered: 'Not delivered',
  other: 'Other',
};

const SALE_TYPES: Record<string, string> = { office: 'Office sale', online: 'Online sale' };

function splitAmount(total: string, weights: Decimal[]): string[] {
  const whole = weights.reduce((sum, w) => sum.plus(w), new Decimal(0));
  let weighed = new Decimal(0);
  let given = new Decimal(0);
  return weights.map((weight, i) => {
    weighed = weighed.plus(weight);
    const upTo =
      i === weights.length - 1
        ? new Decimal(total)
        : whole.isZero()
          ? new Decimal(0)
          : new Decimal(total).times(weighed).div(whole).toDecimalPlaces(2);
    const share = upTo.minus(given);
    given = upTo;
    return share.toFixed(2);
  });
}

async function saleProductsByLine(scope: ReportScope, rows: Row[]): Promise<Report> {
  const saleIds = rows.map((r) => String(r.id));
  const [summaries, replacements] = await Promise.all([saleSummaries(saleIds), saleReplacements(saleIds)]);
  const out: Row[] = [];
  const saleTotals: Row[] = [];
  for (const row of rows) {
    const summary = summaries.get(String(row.id));
    const head: Row = {
      sr: row.sr,
      branch: row.branch,
      entry: 'Sale',
      no: row.invoiceNo,
      date: row.date,
      invoice: row.invoiceNo,
      customer: row.customer,
      phone: row.phone,
      city: row.customerCity,
      saleType: SALE_TYPES[String(row.saleType)] ?? row.saleType,
    };
    const shared: Row = {
      ...head,
      payment: row.payment,
      account: row.account,
      status: summary ? (PAYMENT_STATES[summary.paymentStatus] ?? summary.paymentStatus) : null,
    };
    const products = summary?.lines ?? [];
    const discounts = splitAmount(
      summary?.saleDiscount ?? '0',
      products.map((l) => new Decimal(l.lineTotal)),
    );
    const lines: Row[] = products.map((l, i) => ({
      product: l.name,
      labels: l.labels.join(', ') || null,
      qty: trimNumber(l.qty),
      unitPrice: l.unitPrice,
      gross: l.grossAmount,
      discount: new Decimal(l.discount).plus(discounts[i]!).toFixed(2),
      net: new Decimal(l.lineTotal).minus(discounts[i]!).toFixed(2),
    }));
    if (lines.length === 0) {
      const discount = String(row.discount ?? 0);
      lines.push({
        gross: row.subAmount,
        discount,
        net: new Decimal(String(row.subAmount ?? 0)).minus(discount).toFixed(2),
      });
    }
    if (hasDeliveryCharge(row)) {
      lines.push({
        product: 'Delivery charge',
        gross: row.deliveryCharge,
        discount: '0.00',
        net: row.deliveryCharge,
      });
    }
    const nets = lines.map((l) => new Decimal(String(l.net)));
    const received = splitAmount(String(row.received ?? 0), nets);
    const remaining = splitAmount(String(row.remaining ?? 0), nets);
    const saleTotal: Row = {
      product: 'Sale total',
      qty: trimNumber(row.totalQty),
      ...sumBy(lines, ['gross', 'discount']),
      net: row.total,
      received: row.received,
      remaining: row.remaining,
    };
    saleTotals.push(saleTotal);
    out.push(
      ...lines.map((line, i) => ({ ...shared, ...line, received: received[i], remaining: remaining[i] })),
      saleTotal,
    );
    const unitOf = (productId: string, name: string) => {
      const line =
        summary?.lines.find((l) => l.productId === productId) ?? summary?.lines.find((l) => l.name === name);
      return line && Number(line.qty) ? new Decimal(line.lineTotal).div(line.qty) : null;
    };
    for (const replacement of replacements.get(String(row.id)) ?? []) {
      const replacementHead: Row = {
        ...head,
        entry: 'Replacement',
        no: replacement.replacementNo,
        date: replacement.date,
        reason: REASONS[replacement.reason] ?? replacement.reason,
        status: `${replacementState(replacement.status)}${replacement.sentOn ? ` on ${replacement.sentOn}` : ''}`,
      };
      const replacementLines: Row[] = replacement.lines.map((l) => {
        const unit = unitOf(l.productId, l.name);
        return {
          product: l.name,
          labels: l.labels.join(', ') || null,
          qty: trimNumber(l.qty),
          unitPrice: unit ? unit.toFixed(2) : null,
          gross: unit ? unit.times(l.qty).toFixed(2) : null,
          net: unit ? unit.times(l.qty).toFixed(2) : null,
        };
      });
      out.push(
        ...(replacementLines.length ? replacementLines : [{}]).map((line) => ({
          ...replacementHead,
          ...line,
        })),
        {
          product: 'Replacement total',
          qty: replacement.totalQty,
          ...sumBy(replacementLines, ['gross', 'net']),
        },
      );
    }
    out.push({});
  }
  const report = build(
    scope,
    'Sale Products Report',
    [
      { key: 'sr', label: 'Sr No.' },
      { key: 'entry', label: 'Entry' },
      { key: 'no', label: 'No.' },
      { key: 'date', label: 'Date' },
      { key: 'invoice', label: 'Invoice' },
      { key: 'customer', label: 'Customer' },
      { key: 'phone', label: 'Phone' },
      { key: 'city', label: 'City' },
      { key: 'saleType', label: 'Sale type' },
      { key: 'reason', label: 'Reason' },
      { key: 'product', label: 'Product' },
      ...(region.clinic ? [{ key: 'labels', label: 'Labels' }] : []),
      { key: 'qty', label: 'Qty' },
      { key: 'unitPrice', label: 'Unit price' },
      { key: 'gross', label: 'Gross amount' },
      { key: 'discount', label: 'Discount' },
      { key: 'net', label: 'Net amount' },
      { key: 'received', label: 'Received' },
      { key: 'remaining', label: 'Remaining' },
      { key: 'payment', label: 'Payment' },
      { key: 'account', label: 'Account' },
      { key: 'status', label: 'Status' },
    ],
    out,
  );
  return {
    ...report,
    columns: srFirst(report.columns),
    totals: {
      qty: trimNumber(sumBy(saleTotals, ['qty'], 3).qty),
      ...sumBy(saleTotals, ['gross', 'discount', 'net', 'received', 'remaining']),
    },
  };
}

const trimNumber = (value: unknown) => (value === null || value === undefined ? null : String(Number(value)));

const srFirst = (columns: ReportColumn[]) => [
  ...columns.filter((c) => c.key === 'sr'),
  ...columns.filter((c) => c.key !== 'sr'),
];

function scoped(scope: ReportScope, column: string) {
  return new SqlFilter().when(scope.branchId, `${column} = ?`, scope.branchId);
}

function currentMonth() {
  return today().slice(0, 7);
}

const HISTORY_SYMPTOMS: [key: string, label: string][] = [
  ['difficulty_concentrating', 'Difficulty in Concentrating'],
  ['brain_fog', 'Memory Problems'],
  ['word_finding_difficulty', 'Word-finding difficulty'],
  ['reduced_multitasking', 'Reduced Ability to multitask'],
  ['mood_swings', 'Mood swings'],
  ['irritability', 'Irritability'],
  ['lack_of_tolerance', 'Lack of tolerance / Rage'],
  ['feeling_anxious', 'Feeling anxious'],
  ['panic_attacks', 'Panic attacks'],
  ['feeling_tense', 'Feeling tense / nervous'],
  ['crying_spells', 'Crying spells'],
  ['feeling_depressed', 'Feeling unhappy or depressed'],
  ['flat_mood', 'Flat mood'],
  ['low_motivation', 'Low motivation'],
  ['low_self_worth', 'Low self-worth'],
  ['feeling_hopeless', 'Feeling hopeless'],
  ['feeling_bad_about_yourself', 'Feeling bad about yourself'],
  ['not_feeling_yourself', 'Not feeling yourself / not recognising yourself'],
  ['loss_of_interest', 'Loss of interest in most things'],
  ['self_harm_thoughts', 'Thoughts of self-harm including suicidal thoughts'],
  ['unhealthy_food_behaviour', 'Unhealthy food-related thoughts or behaviours'],
  ['addictive_behaviour', 'Addictive thoughts/behaviour'],
  ['fatigue', 'Fatigue / low energy'],
  ['difficulty_sleeping', 'Difficulty sleeping'],
  ['low_libido', 'Loss of interest in sex'],
  ['headaches', 'Headaches'],
  ['migraines', 'Migraines'],
  ['tinnitus', 'Tinnitus'],
  ['pins_and_needles', 'Pins or needles in any part of the body'],
  ['hot_flushes', 'Hot flushes'],
  ['night_sweats', 'Night sweats'],
  ['crawling_sensation', 'Formication'],
  ['dizziness_vertigo', 'Feeling dizzy or faint'],
  ['internal_tremors', 'Internal tremors'],
  ['restless_legs', 'Restless legs'],
  ['dry_skin', 'Dry skin'],
  ['skin_itching', 'Itchy skin'],
  ['dry_hair', 'Dry hair'],
  ['hair_loss', 'Hair loss'],
  ['skin_issues', 'Skin issues'],
  ['nail_changes', 'Brittle nails'],
  ['weight_gain', 'Weight gain'],
  ['weight_loss', 'Weight loss'],
  ['belly_fat', 'Belly fat'],
  ['bloating', 'Bloating'],
  ['constipation', 'Constipation'],
  ['gas', 'Wind/flatulence'],
  ['abdominal_pain', 'Abdominal pain'],
  ['heartburn', 'Heartburn'],
  ['diarrhea', 'Diarrhoea'],
  ['heavier_periods', 'Heavier periods than before'],
  ['lighter_periods', 'Lighter periods than before'],
  ['longer_periods', 'Longer periods than before'],
  ['shorter_periods', 'Shorter periods than before'],
  ['longer_cycle', 'Longer cycle length than before'],
  ['shorter_cycle', 'Shorter cycle length than before'],
  ['irregular_periods', 'Erratic/irregular periods'],
  ['vaginal_dryness', 'Vaginal dryness'],
  ['vaginal_itching', 'Itching of skin around the vulva'],
  ['painful_sex', 'Painful sex'],
  ['frequent_urination', 'Frequent urination'],
  ['stress_incontinence', 'Urinary incontinence'],
  ['nocturia', 'Nocturia'],
  ['recurrent_utis', 'Urinary tract infections'],
  ['painful_urination', 'Pain passing urine'],
  ['joint_pains', 'Joint pains'],
  ['muscle_pains', 'Muscle pains'],
  ['joint_stiffness', 'Joint / muscle stiffness'],
  ['frozen_shoulder', 'Frozen shoulder'],
  ['foot_pain', 'Foot pain'],
  ['breast_pain', 'Breast pain/sensitivity'],
  ['palpitations', 'Palpitations'],
  ['difficulty_breathing', 'Difficulty breathing'],
  ['chest_pain', 'Chest pain'],
  ['hay_fever', 'New / worsening hay fever'],
  ['food_intolerances', 'New / worsening food intolerances'],
  ['reduced_alcohol_tolerance', 'Reduced alcohol tolerance'],
  ['dry_eyes', 'Dry eyes'],
  ['dry_mouth', 'Dry mouth'],
  ['burning_mouth', 'Burning mouth'],
  ['increased_smell', 'Altered sense of smell'],
  ['worsening_mental_condition', 'Worsening of mental health condition'],
  ['worsening_physical_condition', 'Worsening of physical health condition'],
  ['vision_changes', 'Eyesight / Vision changes'],
  ['voice_changes', 'Voice changes'],
  ['impact_work', 'Impact on your ability to work'],
  ['marital_conflicts', 'Impact on spouse/partner'],
  ['impact_family', 'Impact on family relatives'],
  ['impact_social', 'Impact on social life'],
  ['impact_activity', 'Impact on ability to remain active'],
];

const DOCTOR_COMMISSION = '(CASE WHEN d.visiting THEN 0 ELSE d.commission_percent END)::numeric(5,2)';

export const reportsService = {
  async saleProductFilters(branchId: string | null) {
    const [products, accounts, staff] = await Promise.all([
      query(
        `SELECT p.id, p.name FROM products p JOIN branches b ON b.id = p.branch_id
          WHERE p.deleted_at IS NULL AND p.status::text = 'active'
            AND CASE WHEN $1::uuid IS NULL THEN b.kind::text = 'warehouse' AND b.deleted_at IS NULL
                     ELSE p.branch_id = $1::uuid END
          ORDER BY p.name`,
        [branchId],
      ),
      accountSheetsRepository.options(branchId ?? ''),
      query(
        `SELECT s.id, trim(concat_ws(' ', s.first_name, s.last_name)) AS name FROM staff_profiles s
          WHERE s.deleted_at IS NULL AND s.branch_id IS NOT NULL AND ($1::uuid IS NULL OR s.branch_id = $1::uuid)
          ORDER BY 2`,
        [branchId],
      ),
    ]);
    return { products, accounts: accounts.map((a) => ({ id: a.id, name: a.accountName })), staff };
  },

  async doctorSaleFilters(branchId: string | null) {
    const staff = await query(
      `SELECT sp.id, trim(concat_ws(' ', sp.first_name, sp.last_name)) AS name FROM staff_profiles sp
        WHERE EXISTS (SELECT 1 FROM sales s WHERE s.created_by = sp.id AND s.deleted_at IS NULL
                        AND ($1::uuid IS NULL OR s.branch_id = $1::uuid))
        ORDER BY 2`,
      [branchId],
    );
    return { staff };
  },

  async appointmentPaymentFilters(branchId: string | null) {
    const [doctors, accounts] = await Promise.all([
      query(
        `SELECT d.id, CASE WHEN $1::uuid IS NULL AND NOT d.visiting THEN d.display_name || ' · ' || b.code ELSE d.display_name END AS name
           FROM doctors d JOIN branches b ON b.id = d.branch_id
          WHERE d.deleted_at IS NULL AND d.status::text = 'active' AND b.deleted_at IS NULL
            AND ($1::uuid IS NULL OR d.branch_id = $1::uuid OR d.visiting)
          ORDER BY d.display_name, b.code`,
        [branchId],
      ),
      accountSheetsRepository.options(branchId ?? ''),
    ]);
    return { doctors, accounts: accounts.map((a) => ({ id: a.id, name: a.accountName })) };
  },

  async saleProducts(scope: ReportScope, q: SaleProductsQuery) {
    const f = scoped(scope, 's.branch_id')
      .add('s.deleted_at IS NULL')
      .add("s.payment_status IN ('paid', 'partial')")
      .add("(s.sale_type = 'office' OR s.delivery_status IN ('dispatched', 'delivered'))")
      .period('s.date', q)
      .when(q.patientId, 's.patient_id = ?', q.patientId)
      .when(
        q.customer,
        '(p.name ILIKE ? OR p.phone ILIKE ? OR p.phone_normalized LIKE ?)',
        `%${q.customer}%`,
        `%${q.customer}%`,
        phoneLike(q.customer ?? ''),
      )
      .when(
        q.productId,
        `EXISTS (SELECT 1 FROM sale_items x WHERE x.sale_id = s.id AND x.deleted_at IS NULL
           AND x.product_id IN (${productFamily('?')}))`,
        q.productId,
        q.productId,
      )
      .when(q.saleType, 's.sale_type = ?', q.saleType)
      .when(q.city, 's.city ILIKE ?', q.city)
      .when(q.patientCity, 'COALESCE(s.patient_city, p.city) ILIKE ?', q.patientCity)
      .when(q.createdBy, 's.created_by = ?', q.createdBy)
      .when(q.createdFrom, 's.created_at::date >= ?', q.createdFrom)
      .when(q.createdTo, 's.created_at::date <= ?', q.createdTo)
      .when(
        q.method,
        'EXISTS (SELECT 1 FROM sale_payments y WHERE y.sale_id = s.id AND y.deleted_at IS NULL AND y.method = ?)',
        q.method,
      )
      .when(
        q.accountSheetId,
        'EXISTS (SELECT 1 FROM sale_payments y WHERE y.sale_id = s.id AND y.deleted_at IS NULL AND y.account_sheet_id = ?)',
        q.accountSheetId,
      );
    const rows = await query(
      `SELECT s.id, s.branch_id AS "branchId", b.code AS branch, s.invoice_no AS "invoiceNo", to_char(s.date, 'YYYY-MM-DD') AS date,
              to_char(s.created_at, 'YYYY-MM-DD') AS "entryDate",
              p.name AS customer, p.phone, COALESCE(s.patient_city, p.city) AS "customerCity",
              s.sale_type AS "saleType", s.city,
              (SELECT string_agg(x.name || ' x ' || trim_scale(x.qty)::text, ', ' ORDER BY x.name)
                 FROM (SELECT pr.name, SUM(si.qty) AS qty FROM sale_items si JOIN products pr ON pr.id = si.product_id
                        WHERE si.sale_id = s.id AND si.deleted_at IS NULL GROUP BY pr.name) x) AS products,
              s.total_qty::text AS "totalQty", s.subtotal::text AS "subAmount",
              s.discount_amount::text AS discount, s.delivery_charge::text AS "deliveryCharge", s.total::text AS total,
              s.received::text AS received, s.remaining::text AS remaining,
              (SELECT string_agg(DISTINCT initcap(y.method::text), ', ') FROM sale_payments y
                WHERE y.sale_id = s.id AND y.deleted_at IS NULL) AS payment,
              (SELECT string_agg(DISTINCT a.account_name, ', ') FROM sale_payments y JOIN account_sheets a ON a.id = y.account_sheet_id
                WHERE y.sale_id = s.id AND y.deleted_at IS NULL) AS account
         FROM sales s
         JOIN patients p ON p.id = s.patient_id
         JOIN branches b ON b.id = s.branch_id
        ${f.where}
        ORDER BY s.date DESC, s.invoice_seq DESC`,
      f.params,
    );
    rows.forEach((row, index) => {
      row.sr = rows.length - index;
    });
    if (q.layout === 'summary') return saleProductsSummary(rows, q.productId);
    if (q.layout === 'products') return saleProductsByProduct(scope, rows);
    if (q.layout === 'lines') return saleProductsByLine(scope, rows);
    const chosen = q.productId ? await addProductFigures(rows, q.productId) : null;
    const report = build(
      scope,
      'Sale Products Report',
      [
        { key: 'sr', label: 'Sr.' },
        { key: 'invoiceNo', label: 'Invoice' },
        { key: 'date', label: 'Date' },
        { key: 'entryDate', label: 'Entry Date' },
        { key: 'customer', label: 'Customer' },
        { key: 'phone', label: 'Phone' },
        { key: 'customerCity', label: 'City' },
        { key: 'saleType', label: 'Sale Type' },
        { key: 'city', label: 'Sale City' },
        { key: 'products', label: 'Products' },
        ...(chosen
          ? [
              { key: 'productQty', label: `${chosen} Qty` },
              { key: 'productAmount', label: `${chosen} Amount` },
            ]
          : []),
        { key: 'totalQty', label: 'Total Qty' },
        { key: 'subAmount', label: 'Total Amount' },
        { key: 'discount', label: 'Discount' },
        ...deliveryColumns(rows),
        { key: 'total', label: rows.some(hasDeliveryCharge) ? 'Net Amount' : 'After Discount' },
        { key: 'received', label: 'Received' },
        { key: 'remaining', label: 'Remaining' },
        { key: 'payment', label: 'Payment' },
        { key: 'account', label: 'Account' },
      ],
      rows,
      ['subAmount', 'discount', 'deliveryCharge', 'total', 'received', 'remaining'],
    );
    const replacements = await saleReplacements(rows.map((r) => String(r.id)));
    return {
      ...report,
      columns: srFirst(report.columns),
      rows: rows.flatMap((row) => [
        row,
        ...(replacements.get(String(row.id)) ?? []).map((r) => ({
          id: row.id,
          branchId: row.branchId,
          branch: row.branch,
          invoiceNo: r.replacementNo,
          date: r.date,
          customer: row.customer,
          phone: row.phone,
          customerCity: row.customerCity,
          saleType: 'Replacement',
          products: r.products,
          totalQty: r.totalQty,
          payment: replacementState(r.status),
        })),
      ]),
      totals: {
        ...report.totals,
        ...sumBy(rows, ['totalQty'], 3),
        ...(chosen ? { ...sumBy(rows, ['productQty'], 3), ...sumBy(rows, ['productAmount']) } : {}),
      },
    };
  },

  async purchases(scope: ReportScope, q: PurchasesQuery) {
    const f = scoped(scope, 'pr.branch_id')
      .add('pe.deleted_at IS NULL')
      .add('pr.deleted_at IS NULL')
      .period('pe.date', q)
      .when(q.supplierId, 'pe.supplier_id = ?', q.supplierId)
      .when(q.categoryId, 'pr.category_id = ?', q.categoryId)
      .when(
        q.productId,
        'pe.product_id IN (SELECT id FROM products WHERE id = ? OR origin_product_id = ?)',
        q.productId,
        q.productId,
      );
    const rows = await query(
      `SELECT b.code AS branch, to_char(pe.date, 'YYYY-MM-DD') AS date, sup.name AS supplier, sup.phone AS "supplierPhone",
              pr.batch_no AS batch, pr.name AS product, c.name AS category, pe.quantity::text AS qty,
              pe.unit_price::text AS "unitPrice", (pe.quantity * pe.unit_price)::numeric(12,2)::text AS amount
         FROM product_purchase_entries pe
         JOIN products pr ON pr.id = pe.product_id
         JOIN categories c ON c.id = pr.category_id
         LEFT JOIN suppliers sup ON sup.id = pe.supplier_id
         JOIN branches b ON b.id = pr.branch_id
        ${f.where}
        ORDER BY pe.date DESC, pe.created_at DESC`,
      f.params,
    );
    const report = build(
      scope,
      'Buy Products Report',
      [
        { key: 'date', label: 'Date' },
        { key: 'supplier', label: 'Supplier' },
        { key: 'batch', label: 'Batch' },
        { key: 'product', label: 'Name' },
        { key: 'category', label: 'Category' },
        { key: 'qty', label: 'Qty' },
        { key: 'unitPrice', label: 'Price' },
        { key: 'amount', label: 'Amount' },
      ],
      rows,
      ['amount'],
    );
    return { ...report, totals: { ...report.totals, ...sumBy(rows, ['qty'], 3) } };
  },

  async stock(scope: ReportScope, q: StockReportQuery) {
    const f = scoped(scope, 'm.branch_id')
      .period('m.date', q)
      .when(q.categoryId, 'pr.category_id = ?', q.categoryId)
      .when(
        q.productId,
        'm.product_id IN (SELECT id FROM products WHERE id = ? OR origin_product_id = ?)',
        q.productId,
        q.productId,
      );
    const rows = await query(
      `SELECT b.code AS branch, pb.batch_no AS batch, pr.name AS product, c.name AS category,
              to_char(m.date, 'YYYY-MM-DD') AS date,
              COALESCE(SUM(m.qty) FILTER (WHERE m.type = 'purchase_in'), 0)::numeric(12,3)::text AS bought,
              COALESCE(SUM(m.qty) FILTER (WHERE m.type = 'stock_in'), 0)::numeric(12,3)::text AS "stockIn",
              COALESCE(-SUM(m.qty) FILTER (WHERE m.type = 'stock_out'), 0)::numeric(12,3)::text AS "stockOut",
              COALESCE(-SUM(m.qty) FILTER (WHERE m.type IN ('sale', 'sale_edit_adjust')), 0)::numeric(12,3)::text AS sold,
              COALESCE(SUM(m.qty) FILTER (WHERE m.type = 'sale_return'), 0)::numeric(12,3)::text AS returned
         FROM stock_movements m
         JOIN products pr ON pr.id = m.product_id
         JOIN categories c ON c.id = pr.category_id
         JOIN branches b ON b.id = m.branch_id
         LEFT JOIN product_batches pb ON pb.id = m.batch_id
        ${f.where}
        GROUP BY b.code, pr.id, c.name, m.date, pb.batch_no
        ORDER BY m.date DESC, pr.name, pb.batch_no`,
      f.params,
    );
    return build(
      scope,
      'Stock Report',
      [
        { key: 'batch', label: 'Batch' },
        { key: 'product', label: 'Name' },
        { key: 'category', label: 'Category' },
        { key: 'date', label: 'Date' },
        { key: 'bought', label: 'Buy Qty' },
        { key: 'stockIn', label: 'Stock In' },
        { key: 'stockOut', label: 'Stock Out' },
        { key: 'sold', label: 'Sale Qty' },
        ...(region.clinic ? [{ key: 'returned', label: 'Returned' }] : []),
      ],
      rows,
      ['bought', 'stockIn', 'stockOut', 'sold', ...(region.clinic ? ['returned'] : [])],
      3,
    );
  },

  async branchStock(scope: ReportScope, q: BranchStockQuery) {
    const month = q.month ?? (q.from || q.to ? null : currentMonth());
    const from = q.from ?? (month ? `${month}-01` : '2000-01-01');
    const to =
      q.to ??
      (month
        ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))
            .toISOString()
            .slice(0, 10)
        : today());
    const f = new SqlFilter()
      .add("b.kind = 'branch'")
      .add('b.deleted_at IS NULL')
      .add('pr.deleted_at IS NULL')
      .when(scope.branchId, 'pr.branch_id = ?', scope.branchId)
      .when(q.productId, '(pr.id = ? OR pr.origin_product_id = ?)', q.productId, q.productId);
    const params = [...f.params, from, to];
    const p = params.length;
    const range = `m.date BETWEEN $${p - 1} AND $${p}`;
    const rows = await query(
      `SELECT * FROM (
         SELECT b.code AS branch, pr.name AS product,
                COALESCE((SELECT SUM(si.qty) FROM stock_ins si
                           WHERE si.product_id = pr.id AND si.deleted_at IS NULL AND si.transfer_out_id IS NOT NULL
                             AND si.date BETWEEN $${p - 1} AND $${p}), 0)::numeric(12,3)::text AS transferred,
                COALESCE((SELECT -SUM(m.qty) FROM stock_movements m
                           WHERE m.product_id = pr.id AND m.type IN ('sale', 'sale_edit_adjust') AND ${range}), 0)::numeric(12,3)::text AS sold,
                COALESCE((SELECT SUM(m.qty) FROM stock_movements m
                           WHERE m.product_id = pr.id AND m.type = 'sale_return' AND ${range}), 0)::numeric(12,3)::text AS returned,
                COALESCE((SELECT SUM(m.qty) FROM stock_movements m
                           WHERE m.product_id = pr.id AND m.date <= $${p}), 0)::numeric(12,3)::text AS "inBranch"
           FROM products pr
           JOIN branches b ON b.id = pr.branch_id
          ${f.where}) t
        WHERE t.transferred::numeric <> 0 OR t.sold::numeric <> 0 OR t.returned::numeric <> 0 OR t."inBranch"::numeric <> 0
        ORDER BY t.branch, t.product`,
      params,
    );
    return build(
      scope,
      'Branch Stock Report',
      [
        { key: 'product', label: 'Product Name' },
        { key: 'transferred', label: 'Stock Out (received)' },
        { key: 'sold', label: 'Sale Qty' },
        { key: 'returned', label: 'Returned' },
        { key: 'inBranch', label: 'In Branch' },
      ],
      rows,
      ['transferred', 'sold', 'returned', 'inBranch'],
      3,
    );
  },

  async appointments(scope: ReportScope, q: AppointmentsReportQuery) {
    const f = scoped(scope, 'a.branch_id')
      .add('a.deleted_at IS NULL')
      .period('a.date', q)
      .when(scope.doctorId, 'a.doctor_id = ?', scope.doctorId)
      .when(q.doctorId, 'a.doctor_id = ?', q.doctorId)
      .when(q.status, 'a.status = ?', q.status)
      .when(q.patientId, 'a.patient_id = ?', q.patientId)
      .when(q.city, 'a.patient_city ILIKE ?', q.city)
      .when(q.mode, 'a.mode = ?', q.mode)
      .when(q.visitType, 'a.visit_type = ?', q.visitType)
      .when(q.bhrtStatus, 'p.bhrt_status = ?', q.bhrtStatus)
      .when(q.appointmentType === 'main', 'a.repeat_no IS NULL')
      .when(q.appointmentType === 'repeat', 'a.repeat_no IS NOT NULL')
      .when(q.enteredBy, `${ENTRY_KEY_SQL} = ?`, entryKey(q.enteredBy ?? ''))
      .when(
        q.method,
        'EXISTS (SELECT 1 FROM appointment_payments y WHERE y.appointment_id = a.id AND y.deleted_at IS NULL AND y.method = ?)',
        q.method,
      );
    const methodParam = f.params.length + 1;
    const rows = await query(
      `SELECT a.id, a.branch_id AS "branchId", b.code AS branch, 'APP#' || a.appointment_no || COALESCE('.' || a.repeat_no, '') AS "appointmentNo", to_char(a.date, 'YYYY-MM-DD') AS date,
              to_char(a.time_from, 'HH24:MI') AS "timeFrom", to_char(a.time_to, 'HH24:MI') AS "timeTo",
              p.name AS patient, p.phone, d.display_name AS doctor, a.mode, a.visit_type AS "visitType", a.status,
              a.patient_city AS city, p.bhrt_status AS "bhrtStatus", a.issues,
              COALESCE((SELECT string_agg(DISTINCT y.method::text, ', ') FROM appointment_payments y
                         WHERE y.appointment_id = a.id AND y.deleted_at IS NULL), '') AS methods,
              COALESCE((SELECT SUM(y.amount) FROM appointment_payments y
                         WHERE y.appointment_id = a.id AND y.deleted_at IS NULL
                           AND ($${methodParam}::text IS NULL OR y.method::text = $${methodParam})), 0)::numeric(12,2)::text AS amount,
              COALESCE((SELECT string_agg(DISTINCT s.account_name, ', ') FROM appointment_payments y
                         JOIN account_sheets s ON s.id = y.account_sheet_id
                        WHERE y.appointment_id = a.id AND y.deleted_at IS NULL), '') AS account,
              ${ENTRY_NAME_SQL} AS "enteredBy"
         FROM appointments a
         JOIN patients p ON p.id = a.patient_id
         JOIN doctors d ON d.id = a.doctor_id
         JOIN branches b ON b.id = a.branch_id
        ${f.where}
        ORDER BY a.date DESC, a.appointment_no DESC`,
      [...f.params, q.method ?? null],
    );
    return build(
      scope,
      'Appointment Report',
      [
        { key: 'appointmentNo', label: 'App. #' },
        { key: 'patient', label: 'Patient Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'doctor', label: 'Doctor Name' },
        { key: 'date', label: 'Date' },
        { key: 'timeFrom', label: 'Time From' },
        { key: 'timeTo', label: 'Time To' },
        { key: 'mode', label: 'Online / Physical' },
        { key: 'visitType', label: 'New / Followup' },
        { key: 'methods', label: 'Payment' },
        { key: 'amount', label: 'Amount' },
        { key: 'account', label: 'Account' },
        { key: 'issues', label: 'Issues' },
        { key: 'status', label: 'Status' },
        { key: 'enteredBy', label: 'Entered By' },
      ],
      rows,
      ['amount'],
    );
  },

  async appointmentPayments(scope: ReportScope, q: AppointmentPaymentsReportQuery) {
    const f = scoped(scope, 'a.branch_id')
      .add('a.deleted_at IS NULL')
      .add('y.deleted_at IS NULL')
      .period('y.date', q)
      .when(scope.doctorId, 'a.doctor_id = ?', scope.doctorId)
      .when(q.doctorId, 'a.doctor_id = ?', q.doctorId)
      .when(q.status, 'a.status = ?', q.status)
      .when(q.patientId, 'a.patient_id = ?', q.patientId)
      .when(q.city, 'a.patient_city ILIKE ?', q.city)
      .when(q.mode, 'a.mode = ?', q.mode)
      .when(q.visitType, 'a.visit_type = ?', q.visitType)
      .when(q.bhrtStatus, 'p.bhrt_status = ?', q.bhrtStatus)
      .when(q.appointmentType === 'main', 'a.repeat_no IS NULL')
      .when(q.appointmentType === 'repeat', 'a.repeat_no IS NOT NULL')
      .when(q.method, 'y.method = ?', q.method)
      .when(q.accountSheetId, 'y.account_sheet_id = ?', q.accountSheetId);
    const rows = await query(
      `SELECT a.id, a.branch_id AS "branchId", b.code AS branch, 'APP#' || a.appointment_no || COALESCE('.' || a.repeat_no, '') AS "appointmentNo", to_char(a.date, 'YYYY-MM-DD') AS date,
              p.name AS patient, p.phone, d.display_name AS doctor, a.mode, a.status, a.patient_city AS city,
              string_agg(DISTINCT y.method::text, ', ') AS methods,
              COALESCE(string_agg(DISTINCT s.account_name, ', '), '') AS account,
              to_char(MAX(y.date), 'YYYY-MM-DD') AS "lastPaymentDate", SUM(y.amount)::numeric(12,2)::text AS amount
         FROM appointment_payments y
         JOIN appointments a ON a.id = y.appointment_id
         JOIN patients p ON p.id = a.patient_id
         JOIN doctors d ON d.id = a.doctor_id
         JOIN branches b ON b.id = a.branch_id
         LEFT JOIN account_sheets s ON s.id = y.account_sheet_id
        ${f.where}
        GROUP BY b.code, a.id, p.id, d.id
        ORDER BY a.date DESC, a.appointment_no DESC`,
      f.params,
    );
    return build(
      scope,
      'Appointment Payment Report',
      [
        { key: 'appointmentNo', label: 'App. #' },
        { key: 'patient', label: 'Patient Name' },
        { key: 'phone', label: 'Phone' },
        { key: 'doctor', label: 'Doctor Name' },
        { key: 'date', label: 'Date' },
        { key: 'mode', label: 'Online / Physical' },
        { key: 'status', label: 'Status' },
        { key: 'methods', label: 'Payment' },
        { key: 'account', label: 'Account' },
        { key: 'lastPaymentDate', label: 'Paid On' },
        { key: 'amount', label: 'Amount' },
      ],
      rows,
      ['amount'],
    );
  },

  async doctorSales(scope: ReportScope, q: DoctorSalesQuery) {
    const none = q.doctorId === NO_DOCTOR;
    const f = scoped(scope, 's.branch_id')
      .add('s.deleted_at IS NULL')
      .period('s.date', q)
      .when(scope.doctorId, 'd.id = ?', scope.doctorId)
      .when(!none && q.doctorId, 'd.id = ?', q.doctorId)
      .when(q.saleType, 's.sale_type = ?', q.saleType)
      .when(q.createdBy, 's.created_by = ?', q.createdBy);
    if (none) f.add('d.id IS NULL');
    const productParam = f.params.length + 1;
    const rows = await query(
      `SELECT s.id, s.branch_id AS "branchId", b.code AS branch, COALESCE(d.display_name, 'No doctor') AS doctor,
              COALESCE(${DOCTOR_COMMISSION}, 0)::text AS "commissionPercent",
              (SELECT v.display_name FROM doctors v WHERE v.id = ${lastVisitDoctorId('s')}) AS "lastVisitDoctor",
              s.invoice_no AS "invoiceNo", to_char(s.date, 'YYYY-MM-DD') AS date, p.name AS patient, p.phone,
              s.sale_type::text AS "saleType",
              SUM(si.qty)::numeric(12,3)::text AS qty, s.discount_amount::text AS discount, s.total::text AS total,
              COALESCE(ROUND((s.total - s.delivery_charge) * ${DOCTOR_COMMISSION} / 100, 2), 0)::numeric(12,2)::text AS commission,
              NULLIF(trim(concat_ws(' ', sp.first_name, sp.last_name)), '') AS "enteredBy"
         FROM sales s
         ${none ? 'LEFT JOIN' : 'JOIN'} doctors d
           ON d.deleted_at IS NULL AND ${soldByDoctor('s', 'd')}
         JOIN patients p ON p.id = s.patient_id
         JOIN sale_items si ON si.sale_id = s.id AND si.deleted_at IS NULL
          AND ($${productParam}::uuid IS NULL OR si.product_id IN (${productFamily(`$${productParam}`)}))
         JOIN branches b ON b.id = s.branch_id
         LEFT JOIN staff_profiles sp ON sp.id = s.created_by
        ${f.where}
        GROUP BY b.code, d.id, s.id, p.id, sp.id
        ORDER BY s.date DESC, s.invoice_seq DESC, d.display_name`,
      [...f.params, q.productId ?? null],
    );
    for (const row of rows) row.saleType = SALE_TYPES[String(row.saleType)] ?? row.saleType;
    return build(
      scope,
      'Doctor Sale Report',
      [
        { key: 'doctor', label: 'Doctor' },
        { key: 'date', label: 'Date' },
        { key: 'invoiceNo', label: 'Invoice' },
        { key: 'saleType', label: 'Sale Type' },
        { key: 'patient', label: 'Customer' },
        { key: 'phone', label: 'Phone' },
        ...(none ? [{ key: 'lastVisitDoctor', label: 'Last Visit Doctor' }] : []),
        { key: 'qty', label: 'Qty' },
        { key: 'discount', label: 'Discount' },
        { key: 'total', label: 'Total' },
        { key: 'commissionPercent', label: 'Commission %' },
        { key: 'commission', label: 'Commission' },
        { key: 'enteredBy', label: 'Entered By' },
      ],
      rows,
      ['total', 'commission'],
    );
  },

  async patientHistory(scope: ReportScope, q: PatientHistoryQuery) {
    const qb = repo(Consultation)
      .createQueryBuilder('c')
      .innerJoinAndSelect('c.patient', 'patient')
      .innerJoinAndSelect('c.appointment', 'appointment')
      .innerJoinAndSelect('c.doctor', 'doctor')
      .innerJoinAndSelect('c.branch', 'branch')
      .leftJoinAndSelect('c.sections', 'section');
    if (scope.branchId) qb.andWhere('c.branchId = :branchId', { branchId: scope.branchId });
    if (scope.doctorId) qb.andWhere('c.doctorId = :viewerDoctor', { viewerDoctor: scope.doctorId });
    if (q.doctorId) qb.andWhere('c.doctorId = :doctorId', { doctorId: q.doctorId });
    if (q.patientId) qb.andWhere('c.patientId = :patientId', { patientId: q.patientId });
    if (q.month) qb.andWhere(`to_char(appointment.date, 'YYYY-MM') = :month`, { month: q.month });
    if (q.from) qb.andWhere('appointment.date >= :from', { from: q.from });
    if (q.to) qb.andWhere('appointment.date <= :to', { to: q.to });
    const consultations = await qb.orderBy('appointment.date', 'DESC').getMany();

    const ids = consultations.map((c) => c.id);
    const patientIds = [...new Set(consultations.map((c) => c.patientId))];
    const items = ids.length
      ? await repo(PrescriptionItem)
          .createQueryBuilder('item')
          .innerJoinAndSelect('item.prescription', 'rx')
          .leftJoinAndSelect('item.catalogItem', 'catalog')
          .where('rx.consultationId IN (:...ids)', { ids })
          .andWhere('rx.deletedAt IS NULL')
          .getMany()
      : [];
    const blood = patientIds.length
      ? await repo(BloodWorkResult)
          .createQueryBuilder('bw')
          .where('bw.patientId IN (:...patientIds)', { patientIds })
          .andWhere("bw.test IN ('fsh', 'estradiol', 'testosterone_total')")
          .orderBy('bw.testDate', 'DESC')
          .getMany()
      : [];

    const treatment = (consultationId: string, codes: RegExp) =>
      items
        .filter(
          (i) => i.prescription?.consultationId === consultationId && codes.test(i.catalogItem?.code ?? ''),
        )
        .map((i) => i.dose ?? i.name)
        .join('; ');
    const latest = (patientId: string, test: string, date: string) => {
      const found = blood.find((b) => b.patientId === patientId && b.test === test && b.testDate <= date);
      return found ? `${found.qualifier ?? ''}${found.value.toString()}` : '';
    };

    const numbers = patientIds.length
      ? ((await query(
          `SELECT id, n::int AS n FROM (
             SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id) AS n FROM patients
           ) ranked WHERE id = ANY($1)`,
          [patientIds],
        )) as { id: string; n: number }[])
      : [];
    const patientNo = new Map(numbers.map((p) => [p.id, p.n]));
    const zero = (value: unknown) => (value === null || value === undefined || value === '' ? 0 : value);

    const rows = consultations.map((c, index) => {
      const section = (key: string) => (c.sections ?? []).find((s) => s.sectionKey === key)?.data ?? {};
      const mrs = section('mrs_scale');
      const scores = mrsScores(mrs);
      const hasMrs = Object.keys(mrs).length > 0;
      const additional = section('additional_symptoms');
      const symptomSeverity = (additional.severity ?? {}) as Record<string, number>;
      const date = c.appointment?.date ?? '';
      return {
        branch: c.branch?.code,
        sr: index + 1,
        patientCode: `PatID-${patientNo.get(c.patientId) ?? '?'}`,
        namePhone: [c.patient?.name, c.patient?.phone].filter(Boolean).join('\n'),
        age: zero(c.patient?.age),
        city: c.patient?.city,
        country: c.patient?.country,
        date,
        bmi: zero(section('basic_info').bmi),
        menopauseStage: ((section('clinical_assessment').menopauseStage as string[] | undefined) ?? []).join(
          ', ',
        ),
        menopauseAge: section('medical_history').menopauseDiagnosedAge ?? '',
        ...Object.fromEntries(
          [
            'hotFlushes',
            'heartDiscomfort',
            'sleepProblems',
            'jointMuscleDiscomfort',
            'depressiveMood',
            'irritability',
            'anxiety',
            'exhaustion',
            'sexualProblems',
            'bladderProblems',
            'vaginalDryness',
          ].map((k) => [k, zero(mrs[k])]),
        ),
        somaticMrs: hasMrs ? scores.somatic : 0,
        psychologicalMrs: hasMrs ? scores.psychological : 0,
        urogenitalMrs: hasMrs ? scores.urogenital : 0,
        totalMrs: hasMrs ? scores.total : 0,
        ...Object.fromEntries(HISTORY_SYMPTOMS.map(([k]) => [`s_${k}`, zero(symptomSeverity[k])])),
        fsh: zero(latest(c.patientId, 'fsh', date)),
        estradiol: zero(latest(c.patientId, 'estradiol', date)),
        totalTestosterone: zero(latest(c.patientId, 'testosterone_total', date)),
        progesteroneTreatment: treatment(c.id, /^pres_progest/),
        estradiolTreatment: treatment(c.id, /^pres_estradiol[12]$/),
        vaginalTreatment: treatment(c.id, /^pres_(estradiolVaginal|dheaVaginal|mixVaginal)$/),
        testosteroneTreatment: treatment(c.id, /^pres_testostest$/),
        stillOnTreatment: section('follow_up').usingHormoneTherapy ?? '',
      };
    });
    return build(
      scope,
      'Patient History Report',
      [
        { key: 'sr', label: 'Sr No.' },
        { key: 'patientCode', label: 'ID' },
        { key: 'namePhone', label: 'Name / Phone' },
        { key: 'age', label: 'Age' },
        { key: 'city', label: 'City' },
        { key: 'country', label: 'Country' },
        { key: 'date', label: 'Date' },
        { key: 'bmi', label: 'BMI' },
        { key: 'menopauseStage', label: 'Menopause Status' },
        { key: 'menopauseAge', label: 'Age at Menopause' },
        { key: 'hotFlushes', label: 'Hot flushes' },
        { key: 'heartDiscomfort', label: 'Heart discomfort' },
        { key: 'sleepProblems', label: 'Sleep problems' },
        { key: 'jointMuscleDiscomfort', label: 'Joint and muscle discomfort' },
        { key: 'somaticMrs', label: 'Somatic MRS' },
        { key: 'depressiveMood', label: 'Depressive mood' },
        { key: 'irritability', label: 'Irritability' },
        { key: 'anxiety', label: 'Anxiety' },
        { key: 'exhaustion', label: 'Physical and mental exhaustion' },
        { key: 'psychologicalMrs', label: 'Psychological MRS' },
        { key: 'sexualProblems', label: 'Sexual problems' },
        { key: 'bladderProblems', label: 'Bladder problems' },
        { key: 'vaginalDryness', label: 'Vaginal dryness' },
        { key: 'urogenitalMrs', label: 'Urogenital MRS' },
        { key: 'totalMrs', label: 'Total MRS' },
        { key: 'progesteroneTreatment', label: 'Progesterone Treatment' },
        { key: 'estradiolTreatment', label: 'Estradiol Treatment' },
        { key: 'vaginalTreatment', label: 'Vaginal Treatment' },
        { key: 'testosteroneTreatment', label: 'Testosterone Treatment' },
        ...HISTORY_SYMPTOMS.map(([k, label]) => ({ key: `s_${k}`, label })),
        { key: 'fsh', label: 'FSH' },
        { key: 'estradiol', label: 'Estradiol' },
        { key: 'totalTestosterone', label: 'Total Testosterone' },
        { key: 'stillOnTreatment', label: 'Still on Treatment' },
      ],
      rows,
    );
  },

  async finance(scope: ReportScope, q: FinanceQuery) {
    const period = q.month || q.from || q.to ? q : { month: currentMonth() };
    const f = scoped(scope, 'je.branch_id')
      .add('je.deleted_at IS NULL')
      .add('jl.deleted_at IS NULL')
      .period('je.date', period)
      .when(q.accountSheetId, 'jl.account_sheet_id = ?', q.accountSheetId)
      .when(q.source, 'je.source = ?', q.source);
    const rows = await query(
      `SELECT b.code AS branch, je.entry_no AS "entryNo", to_char(je.date, 'YYYY-MM-DD') AS date,
              COALESCE(sh.account_name || ' / ' || sh.account_code, 'Expense: ' || ec.name) AS account,
              je.narration, jl.description, jl.debit::text AS debit, jl.credit::text AS credit
         FROM journal_lines jl
         JOIN journal_entries je ON je.id = jl.journal_entry_id
         LEFT JOIN account_sheets sh ON sh.id = jl.account_sheet_id
         LEFT JOIN expense_categories ec ON ec.id = jl.expense_category_id
         JOIN branches b ON b.id = je.branch_id
        ${f.where}
        ORDER BY je.date DESC, je.entry_seq DESC, jl.created_at`,
      f.params,
    );
    return {
      ...build(
        scope,
        'Finance Report',
        [
          { key: 'entryNo', label: 'Entry' },
          { key: 'date', label: 'Date' },
          { key: 'account', label: 'Account' },
          { key: 'narration', label: 'Narration' },
          { key: 'description', label: 'Description' },
          { key: 'debit', label: 'Debit' },
          { key: 'credit', label: 'Credit' },
        ],
        rows,
        ['debit', 'credit'],
      ),
      summary: { period },
    };
  },

  async accountsBalance(scope: ReportScope, q: AccountsBalanceQuery) {
    const start = q.month ? `${q.month}-01` : q.from;
    const end = q.month
      ? new Date(Date.UTC(Number(q.month.slice(0, 4)), Number(q.month.slice(5, 7)), 0))
          .toISOString()
          .slice(0, 10)
      : q.to;
    const f = new SqlFilter()
      .add('sh.deleted_at IS NULL')
      .when(q.accountSheetId, 'sh.id = ?', q.accountSheetId);
    const startParam = f.params.length + 1;
    const endParam = f.params.length + 2;
    const branchParam = f.params.length + 3;
    const params = [...f.params, start ?? null, end ?? null, scope.branchId ?? null];
    const inBranch = (column: string, index: number) =>
      `($${index}::uuid IS NULL OR ${column} = $${index}::uuid)`;

    if (q.accountSheetId) {
      const [sheet] = await query(
        `SELECT sh.account_name AS "accountName", sh.account_code AS "accountCode",
                (COALESCE((SELECT SUM(m.debit - m.credit) FROM account_movements m
                  WHERE m.account_sheet_id = sh.id AND $${startParam}::date IS NOT NULL AND m.date < $${startParam}::date
                    AND ${inBranch('m.branch_id', startParam + 1)}), 0))::numeric(12,2)::text AS opening
           FROM account_sheets sh ${f.where}`,
        [...f.params, start ?? null, scope.branchId ?? null],
      );
      if (!sheet) return build(scope, 'Account Ledger', [], []);
      const movements = await query(
        `SELECT to_char(m.date, 'YYYY-MM-DD') AS date, m.source, m.reference, m.narration,
                m.debit::text AS debit, m.credit::text AS credit
           FROM account_movements m
          WHERE m.account_sheet_id = $1
            AND ($2::date IS NULL OR m.date >= $2::date) AND ($3::date IS NULL OR m.date <= $3::date)
            AND ${inBranch('m.branch_id', 4)}
          ORDER BY m.date, m.source, m.reference`,
        [q.accountSheetId, start ?? null, end ?? null, scope.branchId ?? null],
      );
      let balance = new Decimal(String(sheet.opening));
      const rows = movements.map((m) => {
        balance = balance.plus(String(m.debit)).minus(String(m.credit));
        return { ...m, balance: balance.toFixed(2) };
      });
      const report = build(
        { ...scope, branchId: scope.branchId ?? 'one' },
        `Account Ledger: ${String(sheet.accountName)} / ${String(sheet.accountCode)}`,
        [
          { key: 'date', label: 'Date' },
          { key: 'source', label: 'Source' },
          { key: 'reference', label: 'Reference' },
          { key: 'narration', label: 'Narration' },
          { key: 'debit', label: 'Debit' },
          { key: 'credit', label: 'Credit' },
          { key: 'balance', label: 'Balance' },
        ],
        rows,
        ['debit', 'credit'],
      );
      return { ...report, summary: { opening: sheet.opening, closing: balance.toFixed(2) } };
    }

    const rows = await query(
      `SELECT 'Shared' AS branch, sh.account_name AS "accountName", sh.account_code AS "accountCode", sh.type,
              COALESCE(SUM(m.debit) FILTER (WHERE ($${startParam}::date IS NULL OR m.date >= $${startParam}::date) AND ($${endParam}::date IS NULL OR m.date <= $${endParam}::date)), 0)::numeric(12,2)::text AS debit,
              COALESCE(SUM(m.credit) FILTER (WHERE ($${startParam}::date IS NULL OR m.date >= $${startParam}::date) AND ($${endParam}::date IS NULL OR m.date <= $${endParam}::date)), 0)::numeric(12,2)::text AS credit,
              (COALESCE(SUM(m.debit - m.credit) FILTER (WHERE $${endParam}::date IS NULL OR m.date <= $${endParam}::date), 0))::numeric(12,2)::text AS closing
         FROM account_sheets sh
         LEFT JOIN account_movements m ON m.account_sheet_id = sh.id AND ${inBranch('m.branch_id', branchParam)}
        ${f.where}
        GROUP BY sh.account_name, sh.account_code, sh.type
        ORDER BY MAX(sh.date) DESC NULLS LAST, MAX(sh.created_at) DESC, sh.account_name`,
      params,
    );
    return build(
      scope,
      'Accounts Balance',
      [
        { key: 'accountName', label: 'Account' },
        { key: 'accountCode', label: 'Code' },
        { key: 'type', label: 'Type' },
        { key: 'debit', label: 'Debit' },
        { key: 'credit', label: 'Credit' },
        { key: 'closing', label: 'Balance' },
      ],
      rows,
      ['debit', 'credit', 'closing'],
    );
  },

  async expenses(scope: ReportScope, q: ExpensesReportQuery) {
    const f = scoped(scope, 'ex.branch_id')
      .add('ex.deleted_at IS NULL')
      .period('ex.date', q)
      .when(q.categoryId, 'ex.category_id = ?', q.categoryId)
      .when(q.accountSheetId, 'ex.account_sheet_id = ?', q.accountSheetId);
    const rows = await query(
      `SELECT b.code AS branch, to_char(ex.date, 'YYYY-MM-DD') AS date, ec.name AS category,
              sh.account_name || ' / ' || sh.account_code AS account, ex.note, ex.amount::text AS amount
         FROM expenses ex
         JOIN expense_categories ec ON ec.id = ex.category_id
         JOIN account_sheets sh ON sh.id = ex.account_sheet_id
         JOIN branches b ON b.id = ex.branch_id
        ${f.where}
        ORDER BY ex.date DESC, ex.created_at DESC`,
      f.params,
    );
    const categories = [...new Set(rows.map((r) => String(r.category)))];
    return {
      ...build(
        scope,
        'Expenses Report',
        [
          { key: 'date', label: 'Date' },
          { key: 'category', label: 'Category' },
          { key: 'account', label: 'Paid From' },
          { key: 'note', label: 'Note' },
          { key: 'amount', label: 'Amount' },
        ],
        rows,
        ['amount'],
      ),
      summary: {
        byCategory: categories.map((category) => ({
          category,
          ...sumBy(
            rows.filter((r) => r.category === category),
            ['amount'],
          ),
        })),
      },
    };
  },
};
