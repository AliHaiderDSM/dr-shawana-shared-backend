import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { BUCKETS, publicUrl, uploadFile } from '../../lib/storage';
import { repo } from '../../database/transaction';
import { Announcement, type AnnouncementAudience } from './announcement.entity';
import { type CreateAnnouncementInput, type UpdateAnnouncementInput } from './announcements.schemas';

function toDto(a: Announcement) {
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    imageUrl: publicUrl(BUCKETS.productImages, a.imagePath),
    audience: a.audience,
    ctaLabel: a.ctaLabel,
    ctaUrl: a.ctaUrl,
    startsAt: a.startsAt ? a.startsAt.toISOString() : null,
    endsAt: a.endsAt ? a.endsAt.toISOString() : null,
    isActive: a.isActive,
    sortOrder: a.sortOrder,
    showCount: a.showCount,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

function toAppDto(a: Announcement) {
  return {
    id: a.id,
    title: a.title,
    body: a.body,
    imageUrl: publicUrl(BUCKETS.productImages, a.imagePath),
    ctaLabel: a.ctaLabel,
    ctaUrl: a.ctaUrl,
    showCount: a.showCount,
    updatedAt: a.updatedAt.toISOString(),
  };
}

async function getAnnouncement(id: string) {
  const found = await repo(Announcement).findOne({ where: { id } });
  if (!found) throw AppError.notFound('Announcement');
  return found;
}

export const announcementsService = {
  async adminList() {
    const rows = await repo(Announcement)
      .createQueryBuilder('a')
      .orderBy('a.sortOrder', 'ASC')
      .addOrderBy('a.createdAt', 'DESC')
      .getMany();
    return rows.map(toDto);
  },

  async listForAudience(audience: Exclude<AnnouncementAudience, 'both'>) {
    const rows = await repo(Announcement)
      .createQueryBuilder('a')
      .where('a.isActive = true')
      .andWhere('a.audience IN (:...aud)', { aud: [audience, 'both'] })
      .andWhere('(a.startsAt IS NULL OR a.startsAt <= now())')
      .andWhere('(a.endsAt IS NULL OR a.endsAt >= now())')
      .orderBy('a.sortOrder', 'ASC')
      .addOrderBy('a.createdAt', 'DESC')
      .getMany();
    return rows.map(toAppDto);
  },

  async create(actor: Actor, input: CreateAnnouncementInput) {
    const row = repo(Announcement).create({
      title: input.title,
      body: input.body,
      audience: input.audience,
      ctaLabel: input.ctaLabel ?? null,
      ctaUrl: input.ctaUrl ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      isActive: input.isActive ?? true,
      sortOrder: input.sortOrder ?? 0,
      showCount: input.showCount ?? 1,
      createdBy: actor.userId,
      updatedBy: actor.userId,
    });
    return toDto(await repo(Announcement).save(row));
  },

  async update(actor: Actor, id: string, input: UpdateAnnouncementInput) {
    const row = await getAnnouncement(id);
    if (input.title !== undefined) row.title = input.title;
    if (input.body !== undefined) row.body = input.body;
    if (input.audience !== undefined) row.audience = input.audience;
    if (input.ctaLabel !== undefined) row.ctaLabel = input.ctaLabel;
    if (input.ctaUrl !== undefined) row.ctaUrl = input.ctaUrl;
    if (input.startsAt !== undefined) row.startsAt = input.startsAt;
    if (input.endsAt !== undefined) row.endsAt = input.endsAt;
    if (input.isActive !== undefined) row.isActive = input.isActive;
    if (input.sortOrder !== undefined) row.sortOrder = input.sortOrder;
    if (input.showCount !== undefined) row.showCount = input.showCount;
    row.updatedBy = actor.userId;
    return toDto(await repo(Announcement).save(row));
  },

  async uploadImage(actor: Actor, id: string, file: Express.Multer.File) {
    const row = await getAnnouncement(id);
    const { path } = await uploadFile({
      bucket: BUCKETS.productImages,
      prefix: `announcements/${id}`,
      originalName: file.originalname,
      buffer: file.buffer,
      contentType: file.mimetype,
    });
    row.imagePath = path;
    row.updatedBy = actor.userId;
    return toDto(await repo(Announcement).save(row));
  },

  async remove(actor: Actor, id: string) {
    const row = await getAnnouncement(id);
    row.deletedBy = actor.userId;
    await repo(Announcement).save(row);
    await repo(Announcement).softDelete(id);
  },
};
