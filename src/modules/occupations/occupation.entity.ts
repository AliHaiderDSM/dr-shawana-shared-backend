import { Column, Entity, Index } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';

@Entity('occupations')
@Index('UQ_occupations_name_key', ['nameKey'], { unique: true, where: '"deleted_at" IS NULL' })
export class Occupation extends BaseEntity {
  @Column({ name: 'name', type: 'varchar', length: 150 })
  name: string;

  @Column({ name: 'name_key', type: 'varchar', length: 150 })
  nameKey: string;
}
