import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';

@Entity('cities')
@Index('UQ_cities_country_name', ['countryKey', 'nameKey'], { unique: true, where: '"deleted_at" IS NULL' })
export class City extends BaseEntity {
  @Column({ name: 'country', type: 'varchar', length: 100 })
  country: string;

  @Column({ name: 'country_key', type: 'varchar', length: 100 })
  countryKey: string;

  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'name_key', type: 'varchar', length: 100 })
  nameKey: string;
}
