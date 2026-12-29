import type { DataSource, EntityManager } from 'typeorm';
import type { PrescriptionCategory } from '../prescriptions/prescription-catalog-item.entity';
import { normalizePhone } from '../patients/phone';
import type { DumpRow, DumpTables } from './dump-reader';
import { byId, dateOf, deterministicId, insertMany, isActive, text, timestampOf } from './possoft-values';

export const POSSOFT_PREVIOUS_PRESCRIPTION_TABLES = ['prescriptions_previous', 'doctors', 'customers'];

type Field = readonly [column: string, name: string];

interface Section {
  category: PrescriptionCategory;
  groupName: string;
  withOptional?: boolean;
  fields: readonly Field[];
}

export const PREVIOUS_TEMPLATE: readonly Section[] = [
  {
    category: 'lab',
    groupName: 'Blood Work',
    withOptional: true,
    fields: [
      ['pres_fsh', 'FSH'],
      ['pres_lh', 'LH'],
      ['pres_progesterone', 'Progesterone'],
      ['pres_estradiol', 'Estradiol'],
      ['pres_testosterone', 'Testosterone (free + total)'],
      ['pres_shbg', 'SHBG'],
      ['pres_tsh', 'TSH'],
      ['pres_t3', 'T3, T4'],
      ['pres_dhea', 'DHEA- Sulfate'],
      ['pres_b12', 'Vit B12+Folate'],
      ['pres_ferritin', 'Ferritin TIBC, Iron'],
      ['pres_lipid', 'Lipid Panel'],
      ['pres_hba1c', 'HBA1C'],
      ['pres_insulin', 'Fasting Insulin'],
      ['pres_magnesiumrbc', 'Magnesium RBC'],
      ['pres_vitd', '25 Hydroxy Vit D3'],
      ['pres_copper', 'Copper'],
      ['pres_zinc', 'Zinc'],
      ['pres_selenium', 'Selenium'],
      ['pres_calcium', 'Calcium'],
      ['pres_amh', 'AMH'],
      ['pres_prolactin', 'Prolactin'],
      ['pres_cbc', 'CBC'],
      ['pres_chemistry', 'Basic Chemistry'],
      ['pres_esr', 'ESR'],
      ['pres_crp', 'CRP'],
    ],
  },
  {
    category: 'supplement',
    groupName: 'Supplements',
    fields: [
      ['pres_magnesium', 'Magnesium Glycinate 300-400 bedtime'],
      ['pres_vitd3k2', 'VitD3+K2 (5000+100mcg)'],
      ['pres_codliver', 'Cod liver Oil (Omega 3) 1000mg/day'],
      ['pres_collagen', 'Collagen peptide 10-15 gram daily'],
      ['pres_curcumin', 'Curcumin one tab. 500mg twice a day'],
      ['pres_creatine', 'Creatine Monohydrate 3-5 gram daily'],
      ['pres_coq', 'CO-Q 100-200 mg/day'],
      ['pres_melatonin', 'Melatonin 3-12 mg/day Bedtime'],
      ['pres_seedcycling', 'Seed Cycling'],
      ['pres_ashwagandha', 'Ashwagandha'],
      ['pres_shilajit', 'Shilajit'],
      ['pres_additional', 'Feel free to include additional Supplements Recommended by doctor'],
    ],
  },
  {
    category: 'bhrt',
    groupName: 'Treatments',
    fields: [
      ['pres_progest200', 'U-Progest 200mg one tab. bedtime x14 days every month'],
      ['pres_progest100', 'U-Progest 100mg one tab. bedtime every day'],
      ['pres_progest14days', 'Progesterone 100 mg for 14 days at bedtime every month'],
      ['pres_estradiolBHRT', 'Estradiol BHRT one Pump daily'],
      ['pres_dht', 'DHT'],
      [
        'pres_applyEstriol',
        'Apply Estriol cream to the vaginal area nightly for 14 days, then reduce to a maintenance dose for 2-3 time per week.',
      ],
      ['pres_testogel', 'Testogel'],
    ],
  },
  {
    category: 'imaging',
    groupName: 'Imaging',
    fields: [
      ['pres_dexa', 'DEXA'],
      ['pres_scrennMamm', 'Screening Mammogram'],
      ['pres_pelvicUltra', 'Pelvic Ultrasound'],
      ['pres_breastUltra', 'Breast Ultrasound'],
      ['pres_transVaginalUltra', 'Trans Vaginal Ultrasound'],
    ],
  },
  {
    category: 'symptom',
    groupName: 'Symptoms patient is Experiencing',
    fields: [
      ['pres_moodSwings', 'Mood Swings/ irritability/ rage'],
      ['pres_lackTolerance', 'Lack of tolerance'],
      ['pres_hotFlashes', 'Hot flashes'],
      ['pres_sweating', 'Sweating (night or day)'],
      ['pres_insomnia', 'Insomnia/ sleep issues'],
      ['pres_brainFog', 'Brain fog/ memory loss'],
      ['pres_dizziness', 'Dizziness'],
      ['pres_migraines', 'Frequent migraines'],
      ['pres_headaches', 'Headaches'],
      ['pres_bodyAches', 'Body aches/ joint aches'],
      ['pres_fatigue', 'Fatigue'],
      ['pres_frozenShoulder', 'Frozen shoulder'],
      ['pres_earRinging', 'Ear ringing'],
      ['pres_palpitations', 'Heart palpitations'],
      ['pres_weightGain', 'Weight gain'],
      ['pres_bellyFat', 'Belly fat'],
      ['pres_tasteChanges', 'Taste Changes/ sweet cravings'],
      ['pres_hairLoss', 'Hair loss'],
      ['pres_skinChanges', 'Skin changes/ dryness'],
      ['pres_anxiety', 'Recent onset anxiety/ depression'],
      ['pres_bpChanges', 'Recent changes in blood pressure'],
      ['pres_cholesterolChanges', 'Recent changes in cholesterol'],
      ['pres_lackEnergy', 'Lack of energy'],
      ['pres_lackMotivation', 'Lack of motivation'],
      ['pres_vaginalDryness', 'Vaginal dryness'],
      ['pres_vaginalItching', 'Vaginal itching'],
      ['pres_painfulIntercourse', 'Painful intercourse'],
      ['pres_increasedDesire', 'Increased sexual desire'],
      ['pres_decreasedDesire', 'Decreased sexual desire'],
      ['pres_uti', 'Recurrent urinary tract infections (UTIs)'],
    ],
  },
];

const EMPTY_NOTES = { blood: null, imaging: null, supplements: null, skinCare: null, hairCare: null };

export interface PreviousPrescriptionSummary {
  read: number;
  prescriptions: number;
  prescriptionItems: number;
  byDoctor: Record<string, number>;
  sameDayPrescriptionExists: number;
  skipped: {
    closed: number;
    alreadyImported: number;
    noDoctor: number;
    noPatient: number;
    noDate: number;
  };
  missingDoctors: string[];
  missingCustomers: string[];
}

class DryRunRollback extends Error {}

export const previousPrescriptionId = (presId: string) =>
  deterministicId(`possoft:prescriptions_previous:${presId}`);

interface DoctorMatch {
  id: string;
  branchId: string;
  name: string;
}

async function matchDoctors(em: EntityManager, doctors: DumpRow[]) {
  const matched = new Map<string, DoctorMatch>();
  for (const doc of doctors) {
    const username = text(doc.doc_username)
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '');
    const name = text(doc.doc_name).replace(/\s+/g, ' ');
    let found: DoctorMatch | undefined;
    if (username) {
      [found] = (await em.query(
        `SELECT d.id, d.branch_id AS "branchId", d.display_name AS name
           FROM doctors d JOIN staff_profiles s ON s.id = d.staff_id
          WHERE s.username = $1 AND d.deleted_at IS NULL LIMIT 1`,
        [username],
      )) as DoctorMatch[];
    }
    if (!found && name) {
      [found] = (await em.query(
        `SELECT id, branch_id AS "branchId", display_name AS name FROM doctors
          WHERE lower(regexp_replace(trim(display_name), '\\s+', ' ', 'g')) = lower($1) AND deleted_at IS NULL
          ORDER BY created_at LIMIT 1`,
        [name],
      )) as DoctorMatch[];
    }
    if (found) matched.set(text(doc.doc_id), found);
  }
  return matched;
}

async function patientFinder(em: EntityManager, customers: Map<string, DumpRow>) {
  const byLast9 = new Map<string, string>();
  const byNormalized = new Map<string, string>();
  for (const row of (await em.query(
    `SELECT id, phone_last9 AS last9, phone_normalized AS normalized FROM patients WHERE deleted_at IS NULL`,
  )) as { id: string; last9: string | null; normalized: string | null }[]) {
    if (row.last9) byLast9.set(row.last9, row.id);
    if (row.normalized) byNormalized.set(row.normalized, row.id);
  }
  return (custId: string): string | null => {
    const phone = normalizePhone(text(customers.get(custId)?.cust_phone));
    return (phone && byLast9.get(phone.last9)) ?? byNormalized.get(`possoft-${custId}`.slice(0, 20)) ?? null;
  };
}

export async function importPossoftPreviousPrescriptions(
  source: DataSource,
  dump: DumpTables,
  options: { dryRun?: boolean } = {},
): Promise<PreviousPrescriptionSummary> {
  const rows = (table: string) => dump.get(table) ?? [];
  const previous = rows('prescriptions_previous');
  const posDoctors = byId(rows('doctors'), 'doc_id');
  const summary: PreviousPrescriptionSummary = {
    read: previous.length,
    prescriptions: 0,
    prescriptionItems: 0,
    byDoctor: {},
    sameDayPrescriptionExists: 0,
    skipped: { closed: 0, alreadyImported: 0, noDoctor: 0, noPatient: 0, noDate: 0 },
    missingDoctors: [],
    missingCustomers: [],
  };
  const missingDoctors = new Set<string>();
  const missingCustomers = new Set<string>();

  try {
    await source.transaction(async (em) => {
      const doctors = await matchDoctors(em, rows('doctors'));
      const findPatient = await patientFinder(em, byId(rows('customers'), 'cust_id'));
      const imported = new Set(
        (
          (await em.query(`SELECT id FROM prescriptions WHERE template_version = 'previous'`)) as {
            id: string;
          }[]
        ).map((r) => r.id),
      );
      const sameDay = new Set(
        (
          (await em.query(
            `SELECT patient_id || '|' || doctor_id || '|' || to_char(date, 'YYYY-MM-DD') AS key
               FROM prescriptions WHERE deleted_at IS NULL`,
          )) as { key: string }[]
        ).map((r) => r.key),
      );

      const prescriptionRows: unknown[][] = [];
      const itemRows: unknown[][] = [];
      for (const pres of previous) {
        if (!isActive(pres) || text(pres.status) === '0') {
          summary.skipped.closed += 1;
          continue;
        }
        const presId = text(pres.pres_id);
        const id = previousPrescriptionId(presId);
        if (imported.has(id)) {
          summary.skipped.alreadyImported += 1;
          continue;
        }
        const posDoctorId = text(pres.pres_doc_id);
        const doctor = doctors.get(posDoctorId);
        if (!doctor) {
          summary.skipped.noDoctor += 1;
          missingDoctors.add(`${posDoctorId} ${text(posDoctors.get(posDoctorId)?.doc_name)}`.trim());
          continue;
        }
        const custId = text(pres.pres_cust_id);
        const patientId = findPatient(custId);
        if (!patientId) {
          summary.skipped.noPatient += 1;
          missingCustomers.add(custId);
          continue;
        }
        const date = dateOf(pres.pres_date, pres.crt_date);
        if (!date) {
          summary.skipped.noDate += 1;
          continue;
        }
        if (sameDay.has(`${patientId}|${doctor.id}|${date}`)) summary.sameDayPrescriptionExists += 1;
        imported.add(id);
        prescriptionRows.push([
          id,
          doctor.branchId,
          patientId,
          doctor.id,
          date,
          text(pres.pres_diaganosis) || '-',
          JSON.stringify(EMPTY_NOTES),
          text(pres.pres_plantreatment) || null,
          dateOf(pres.pres_followup_date),
          'previous',
          timestampOf(pres.crt_date) ?? `${date}T12:00:00+05:00`,
        ]);
        summary.prescriptions += 1;
        summary.byDoctor[doctor.name] = (summary.byDoctor[doctor.name] ?? 0) + 1;
        let sort = 0;
        for (const section of PREVIOUS_TEMPLATE) {
          for (const [column, name] of section.fields) {
            if (text(pres[column]) !== '1') continue;
            itemRows.push([
              deterministicId(`possoft:prescriptions_previous:${presId}:${column}`),
              doctor.branchId,
              id,
              null,
              section.category,
              section.groupName,
              name,
              Boolean(section.withOptional) && text(pres[`${column}_req`]) === '1',
              (sort += 1),
            ]);
          }
        }
      }

      await insertMany(
        em,
        'prescriptions',
        [
          'id',
          'branch_id',
          'patient_id',
          'doctor_id',
          'date',
          'diagnosis',
          'notes',
          'plan_treatment',
          'followup_date',
          'template_version',
          'created_at',
        ],
        prescriptionRows,
      );
      await insertMany(
        em,
        'prescription_items',
        [
          'id',
          'branch_id',
          'prescription_id',
          'catalog_item_id',
          'category',
          'group_name',
          'name',
          'optional',
          'sort_order',
        ],
        itemRows,
      );
      summary.prescriptionItems = itemRows.length;
      summary.missingDoctors = [...missingDoctors];
      summary.missingCustomers = [...missingCustomers];

      if (options.dryRun) throw new DryRunRollback();
    });
  } catch (error) {
    if (!(error instanceof DryRunRollback)) throw error;
  }
  return summary;
}
