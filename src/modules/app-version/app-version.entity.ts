import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';

@Entity('app_version_settings')
export class AppVersionSettings extends BaseEntity {
  @Column({ name: 'latest_version', type: 'varchar', length: 20 })
  latestVersion: string;

  @Column({ name: 'min_supported_version', type: 'varchar', length: 20 })
  minSupportedVersion: string;

  @Column({ name: 'android_url', type: 'text' })
  androidUrl: string;

  @Column({ name: 'ios_url', type: 'text', nullable: true })
  iosUrl: string | null;

  @Column({ type: 'text', nullable: true })
  message: string | null;
}
