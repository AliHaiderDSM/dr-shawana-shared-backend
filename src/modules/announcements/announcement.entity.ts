import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';

export const ANNOUNCEMENT_AUDIENCES = ['patient', 'doctor', 'both'] as const;
export type AnnouncementAudience = (typeof ANNOUNCEMENT_AUDIENCES)[number];

@Entity('announcements')
@Index('IDX_announcements_active_audience', ['isActive', 'audience'])
export class Announcement extends BaseEntity {
  @Column({ type: 'varchar', length: 200 })
  title: string;

  @Column({ type: 'text' })
  body: string;

  @Column({ name: 'image_path', type: 'varchar', length: 255, nullable: true })
  imagePath: string | null;

  @Column({
    type: 'enum',
    enum: ANNOUNCEMENT_AUDIENCES,
    enumName: 'announcement_audience',
    default: 'both',
  })
  audience: AnnouncementAudience;

  @Column({ name: 'cta_label', type: 'varchar', length: 100, nullable: true })
  ctaLabel: string | null;

  @Column({ name: 'cta_url', type: 'text', nullable: true })
  ctaUrl: string | null;

  @Column({ name: 'starts_at', type: 'timestamptz', nullable: true })
  startsAt: Date | null;

  @Column({ name: 'ends_at', type: 'timestamptz', nullable: true })
  endsAt: Date | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  @Column({ name: 'sort_order', type: 'integer', default: 0 })
  sortOrder: number;

  @Column({ name: 'show_count', type: 'integer', default: 1 })
  showCount: number;
}
