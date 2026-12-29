import { AppDataSource } from '../../database/data-source';
import { Decimal, toMoney } from '../../database/transformers';
import {
  STORED_CONSULTATION_CATEGORIES,
  type StoredConsultationCategory,
} from '../consultations/consultation.entity';
import { patientsService } from '../patients/patients.service';

interface AppointmentRow {
  id: string;
  appointmentNo: number;
  repeatNo: number | null;
  date: string;
  timeFrom: string;
  status: string;
  visitType: string;
  mode: string;
  branchId: string;
  branchName: string;
  branchCode: string;
  doctor: string | null;
  received: string;
  consultationId: string | null;
  category: StoredConsultationCategory | null;
}

interface SaleRow {
  id: string;
  invoiceNo: string;
  saleType: string;
  date: string;
  total: string;
  paymentStatus: string;
  received: string;
  remaining: string;
  branchName: string;
  branchCode: string;
}

export interface ActivityScope {
  branchId: string;
  doctorId: string | null;
}

export const patientActivityService = {
  async search(term?: string) {
    const trimmed = term?.trim();
    if (!trimmed) return patientsService.options('', term);
    const like = `%${trimmed.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const digits = trimmed.replace(/\D/g, '');
    const patientNo = /^[A-Za-z]*-?(\d+)$/.exec(trimmed)?.[1];
    return AppDataSource.query(
      `SELECT p.id, p.patient_no AS "patientNo", p.name, p.phone, p.city
         FROM patients p
        WHERE p.deleted_at IS NULL
          AND (p.name ILIKE $1 OR p.phone ILIKE $1 OR p.city ILIKE $1
               OR ($2 <> '' AND p.phone_normalized LIKE $3)
               OR ($4::int IS NOT NULL AND p.patient_no = $4::int))
        ORDER BY p.name ASC
        LIMIT 50`,
      [like, digits, `%${digits}%`, patientNo ?? null],
    ) as Promise<{ id: string; patientNo: number; name: string; phone: string; city: string }[]>;
  },

  async activity(patientId: string, category?: StoredConsultationCategory, scope?: ActivityScope) {
    const patient = await patientsService.get(patientId);
    const branchId = scope?.branchId ?? null;
    const doctorId = scope?.doctorId ?? null;
    const [appointments, sales, counts] = await Promise.all([
      AppDataSource.query(
        `SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo",
                to_char(a.date, 'YYYY-MM-DD') AS date, a.time_from::text AS "timeFrom",
                a.status::text AS status, a.visit_type::text AS "visitType", a.mode::text AS mode,
                a.branch_id AS "branchId", b.name AS "branchName", b.code AS "branchCode", d.display_name AS doctor,
                (SELECT COALESCE(SUM(ap.amount), 0) FROM appointment_payments ap
                  WHERE ap.appointment_id = a.id AND ap.deleted_at IS NULL)::numeric(12,2)::text AS received,
                c.id AS "consultationId", c.category
           FROM appointments a
           JOIN branches b ON b.id = a.branch_id
           LEFT JOIN doctors d ON d.id = a.doctor_id
           LEFT JOIN consultations c ON c.appointment_id = a.id AND c.deleted_at IS NULL
          WHERE a.patient_id = $1 AND a.deleted_at IS NULL
            AND ($2::text IS NULL OR c.category = $2)
            AND ($3::uuid IS NULL OR a.branch_id = $3)
            AND ($4::uuid IS NULL OR a.doctor_id = $4)
          ORDER BY a.date DESC, a.time_from DESC`,
        [patientId, category ?? null, branchId, doctorId],
      ) as Promise<AppointmentRow[]>,
      AppDataSource.query(
        `SELECT s.id, s.invoice_no AS "invoiceNo", s.sale_type::text AS "saleType",
                to_char(s.date, 'YYYY-MM-DD') AS date, s.total::text AS total,
                s.payment_status::text AS "paymentStatus", s.received::text AS received,
                s.remaining::text AS remaining, b.name AS "branchName", b.code AS "branchCode"
           FROM sales s JOIN branches b ON b.id = s.branch_id
          WHERE s.patient_id = $1 AND s.deleted_at IS NULL
            AND ($2::uuid IS NULL OR s.branch_id = $2)
          ORDER BY s.date DESC, s.created_at DESC`,
        [patientId, branchId],
      ) as Promise<SaleRow[]>,
      AppDataSource.query(
        `SELECT c.category, COUNT(*)::int AS count
           FROM appointments a
           JOIN consultations c ON c.appointment_id = a.id AND c.deleted_at IS NULL
          WHERE a.patient_id = $1 AND a.deleted_at IS NULL AND c.category IS NOT NULL
            AND ($2::uuid IS NULL OR a.branch_id = $2)
            AND ($3::uuid IS NULL OR a.doctor_id = $3)
          GROUP BY c.category`,
        [patientId, branchId, doctorId],
      ) as Promise<{ category: string; count: number }[]>,
    ]);

    const categoryCounts = Object.fromEntries(STORED_CONSULTATION_CATEGORIES.map((k) => [k, 0]));
    for (const row of counts) {
      if (row.category in categoryCounts) categoryCounts[row.category] = row.count;
    }
    const salesTotal = sales.reduce((sum, s) => sum.plus(s.total), new Decimal(0));

    return {
      patient,
      appointments,
      sales,
      summary: {
        appointments: appointments.length,
        sales: sales.length,
        salesTotal: toMoney(salesTotal).toFixed(2),
        categoryCounts,
      },
    };
  },
};
