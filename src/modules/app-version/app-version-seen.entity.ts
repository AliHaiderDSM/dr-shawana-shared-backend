import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';

@Index('UQ_app_version_seen', ['version', 'platform'], { unique: true })
@Entity('app_version_seen')
export class AppVersionSeen extends BaseEntity {
  @Column({ type: 'varchar', length: 20 })
  version: string;

  @Column({ type: 'varchar', length: 10, default: 'unknown' })
  platform: string;

  @Column({ type: 'int', default: 0 })
  hits: number;

  @Column({ name: 'last_seen_at', type: 'timestamptz', default: () => 'now()' })
  lastSeenAt: Date;
}
