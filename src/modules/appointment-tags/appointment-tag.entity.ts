import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';
import { Branch } from '../branches/branch.entity';

@Entity('appointment_tags')
@Index('UQ_appointment_tags_branch_owner_name', ['branchId', 'createdBy', 'nameKey'], {
  unique: true,
  where: '"deleted_at" IS NULL',
})
export class AppointmentTag extends BaseEntity {
  @Index('IDX_appointment_tags_branch')
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @ManyToOne(() => Branch, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'branch_id', foreignKeyConstraintName: 'FK_appointment_tags_branch' })
  branch?: Branch;

  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'name_key', type: 'varchar', length: 100 })
  nameKey: string;

  @Column({ name: 'color', type: 'varchar', length: 20, default: '#64748b' })
  color: string;
}
