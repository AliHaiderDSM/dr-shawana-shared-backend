import { AppDataSource } from '../../database/data-source';
import { repo } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { Patient } from '../patients/patient.entity';
import { AppointmentTag } from './appointment-tag.entity';
import {
  type AssignTagInput,
  type CreateTagInput,
  type UpdateTagInput,
} from './appointment-tags.schemas';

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
  patientCount: number;
  hasPatient: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

function toDto(row: TagCountRow, withHas: boolean) {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    patientCount: Number(row.patientCount),
    ...(withHas ? { hasPatient: row.hasPatient === true } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function tagDto(branchId: string, id: string, patientId?: string) {
  const [row] = (await AppDataSource.query(
    `SELECT t.id, t.name, t.color, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
            COUNT(l.id)::int AS "patientCount",
            ${patientId ? 'BOOL_OR(l.patient_id = $3)' : 'NULL'} AS "hasPatient"
       FROM appointment_tags t
       LEFT JOIN appointment_tag_links l ON l.tag_id = t.id
      WHERE t.id = $1 AND t.branch_id = $2 AND t.deleted_at IS NULL
      GROUP BY t.id`,
    patientId ? [id, branchId, patientId] : [id, branchId],
  )) as TagCountRow[];
  if (!row) throw AppError.notFound('Tag');
  return toDto(row, Boolean(patientId));
}

async function assertPatient(patientId: string) {
  const found = await repo(Patient).findOne({ where: { id: patientId } });
  if (!found) throw AppError.notFound('Patient');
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
  async list(branchId: string, patientId?: string) {
    const rows = (await AppDataSource.query(
      `SELECT t.id, t.name, t.color, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
              COUNT(l.id)::int AS "patientCount",
              ${patientId ? 'BOOL_OR(l.patient_id = $2)' : 'NULL'} AS "hasPatient"
         FROM appointment_tags t
         LEFT JOIN appointment_tag_links l ON l.tag_id = t.id
        WHERE t.branch_id = $1 AND t.deleted_at IS NULL
        GROUP BY t.id
        ORDER BY t.name ASC`,
      patientId ? [branchId, patientId] : [branchId],
    )) as TagCountRow[];
    return rows.map((row) => toDto(row, Boolean(patientId)));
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
    await assertPatient(input.patientId);
    const tag = await resolveTag(actor, branchId, input);
    await AppDataSource.query(
      `INSERT INTO appointment_tag_links (tag_id, patient_id, created_by, updated_by)
       VALUES ($1, $2, $3, $3)
       ON CONFLICT ("tag_id", "patient_id") DO NOTHING`,
      [tag.id, input.patientId, actor.userId],
    );
    return tagDto(branchId, tag.id, input.patientId);
  },

  async update(actor: Actor, branchId: string, id: string, input: UpdateTagInput) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    if (input.name !== undefined) {
      const nameKey = nameKeyOf(input.name);
      const clash = await repo(AppointmentTag).findOne({ where: { branchId, nameKey } });
      if (clash && clash.id !== id) throw AppError.conflict('A tag with this name already exists');
      tag.name = input.name.trim();
      tag.nameKey = nameKey;
    }
    if (input.color !== undefined) tag.color = input.color;
    tag.updatedBy = actor.userId;
    await repo(AppointmentTag).save(tag);
    return tagDto(branchId, id);
  },

  async detail(branchId: string, id: string) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    const patients = (await AppDataSource.query(
      `SELECT p.id, p.patient_no AS "patientNo", p.name, p.phone, p.city, p.age,
              COUNT(a.id)::int AS visits,
              MAX(a.date)::text AS "lastVisit"
         FROM appointment_tag_links l
         JOIN patients p ON p.id = l.patient_id
         LEFT JOIN appointments a ON a.patient_id = p.id AND a.branch_id = $2 AND a.deleted_at IS NULL
        WHERE l.tag_id = $1
        GROUP BY p.id
        ORDER BY p.name ASC`,
      [id, branchId],
    )) as {
      id: string;
      patientNo: number | null;
      name: string;
      phone: string;
      city: string;
      age: number | null;
      visits: number;
      lastVisit: string | null;
    }[];
    return {
      id: tag.id,
      name: tag.name,
      color: tag.color,
      patientCount: patients.length,
      patients: patients.map((p) => ({ ...p, visits: Number(p.visits) })),
    };
  },

  async unlink(branchId: string, id: string, patientId: string) {
    const tag = await repo(AppointmentTag).findOne({ where: { id, branchId } });
    if (!tag) throw AppError.notFound('Tag');
    await AppDataSource.query(
      `DELETE FROM appointment_tag_links WHERE tag_id = $1 AND patient_id = $2`,
      [id, patientId],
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
