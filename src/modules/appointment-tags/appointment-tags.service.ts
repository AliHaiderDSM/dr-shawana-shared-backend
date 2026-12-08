import { AppDataSource } from '../../database/data-source';
import { repo } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { Appointment } from '../appointments/appointment.entity';
import { AppointmentTag } from './appointment-tag.entity';
import { type AssignTagInput, type CreateTagInput } from './appointment-tags.schemas';

const nameKeyOf = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

const COLOR_PALETTE = [
  '#2563eb',
  '#16a34a',
  '#db2777',
  '#9333ea',
  '#ea580c',
  '#0d9488',
  '#ca8a04',
  '#dc2626',
  '#0891b2',
  '#4f46e5',
  '#65a30d',
  '#7c3aed',
];

function pickColor(name: string) {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return COLOR_PALETTE[hash % COLOR_PALETTE.length]!;
}

interface TagCountRow {
  id: string;
  name: string;
  color: string;
  appointmentCount: number;
  hasAppointment: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

function toDto(row: TagCountRow, withHas: boolean) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    appointmentCount: Number(row.appointmentCount),
    ...(withHas ? { hasAppointment: row.hasAppointment === true } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function tagDto(branchId: string, id: string, appointmentId?: string) {
  const [row] = (await AppDataSource.query(
    `SELECT t.id, t.name, t.color, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
            COUNT(l.id)::int AS "appointmentCount",
            ${appointmentId ? 'BOOL_OR(l.appointment_id = $3)' : 'NULL'} AS "hasAppointment"
       FROM appointment_tags t
       LEFT JOIN appointment_tag_links l ON l.tag_id = t.id
      WHERE t.id = $1 AND t.branch_id = $2 AND t.deleted_at IS NULL
      GROUP BY t.id`,
    appointmentId ? [id, branchId, appointmentId] : [id, branchId],
  )) as TagCountRow[];
  if (!row) throw AppError.notFound('Tag');
  return toDto(row, Boolean(appointmentId));
}

async function assertAppointment(branchId: string, appointmentId: string) {
  const found = await repo(Appointment).findOne({ where: { id: appointmentId, branchId } });
  if (!found) throw AppError.notFound('Appointment');
  return found;
}

async function resolveTag(actor: Actor, branchId: string, input: AssignTagInput) {
  if (input.tagId) {
    const existing = await repo(AppointmentTag).findOne({ where: { id: input.tagId, branchId } });
    if (!existing) throw AppError.notFound('Tag');
    return existing;
  }
  const nameKey = nameKeyOf(input.name!);
  const found = await repo(AppointmentTag).findOne({ where: { branchId, nameKey } });
  if (found) return found;
  return repo(AppointmentTag).save(
    repo(AppointmentTag).create({
      branchId,
      name: input.name!.trim(),
      nameKey,
      color: input.color ?? pickColor(input.name!),
      createdBy: actor.userId,
      updatedBy: actor.userId,
    }),
  );
}

export const appointmentTagsService = {
  async list(branchId: string, appointmentId?: string) {
    const rows = (await AppDataSource.query(
      `SELECT t.id, t.name, t.color, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
              COUNT(l.id)::int AS "appointmentCount",
              ${appointmentId ? 'BOOL_OR(l.appointment_id = $2)' : 'NULL'} AS "hasAppointment"
         FROM appointment_tags t
         LEFT JOIN appointment_tag_links l ON l.tag_id = t.id
        WHERE t.branch_id = $1 AND t.deleted_at IS NULL
        GROUP BY t.id
        ORDER BY t.name ASC`,
      appointmentId ? [branchId, appointmentId] : [branchId],
    )) as TagCountRow[];
    return rows.map((row) => toDto(row, Boolean(appointmentId)));
  },

  async create(actor: Actor, branchId: string, input: CreateTagInput) {
    const nameKey = nameKeyOf(input.name);
    const existing = await repo(AppointmentTag).findOne({ where: { branchId, nameKey } });
    if (existing) throw AppError.conflict('A tag with this name already exists');
    const row = await repo(AppointmentTag).save(
      repo(AppointmentTag).create({
        branchId,
        name: input.name.trim(),
        nameKey,
        color: input.color ?? pickColor(input.name),
        createdBy: actor.userId,
        updatedBy: actor.userId,
      }),
    );
    return tagDto(branchId, row.id);
  },

  async assign(actor: Actor, branchId: string, input: AssignTagInput) {
    await assertAppointment(branchId, input.appointmentId);
    const tag = await resolveTag(actor, branchId, input);
    await AppDataSource.query(
      `INSERT INTO appointment_tag_links (tag_id, appointment_id, created_by, updated_by)
       VALUES ($1, $2, $3, $3)
       ON CONFLICT ("tag_id", "appointment_id") DO NOTHING`,
      [tag.id, input.appointmentId, actor.userId],
    );
    return tagDto(branchId, tag.id, input.appointmentId);
  },

  async detail(branchId: string, id: string) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    const appointments = (await AppDataSource.query(
      `SELECT a.id, a.appointment_no AS "appointmentNo", a.repeat_no AS "repeatNo", a.date::text AS date,
              a.status, a.visit_type AS "visitType", a.mode,
              p.id AS "patientId", p.name AS "patientName", p.patient_no AS "patientNo",
              d.display_name AS "doctorName"
         FROM appointment_tag_links l
         JOIN appointments a ON a.id = l.appointment_id AND a.deleted_at IS NULL
         JOIN patients p ON p.id = a.patient_id
         LEFT JOIN doctors d ON d.id = a.doctor_id
        WHERE l.tag_id = $1
        ORDER BY a.date DESC, a.appointment_no DESC`,
      [id],
    )) as {
      id: string;
      appointmentNo: number;
      repeatNo: number | null;
      date: string;
      status: string;
      visitType: string;
      mode: string;
      patientId: string;
      patientName: string;
      patientNo: number | null;
      doctorName: string | null;
    }[];
    return {
      id: tag.id,
      name: tag.name,
      color: tag.color,
      appointmentCount: appointments.length,
      appointments,
    };
  },

  async unlink(branchId: string, id: string, appointmentId: string) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    await AppDataSource.query(
      `DELETE FROM appointment_tag_links WHERE tag_id = $1 AND appointment_id = $2`,
      [id, appointmentId],
    );
  },

  async remove(actor: Actor, branchId: string, id: string) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    await AppDataSource.query(`DELETE FROM appointment_tag_links WHERE tag_id = $1`, [id]);
    tag.deletedBy = actor.userId;
    await repo(AppointmentTag).save(tag);
    await repo(AppointmentTag).softDelete(id);
  },
};
