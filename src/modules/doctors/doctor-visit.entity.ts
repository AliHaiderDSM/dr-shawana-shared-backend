import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';
import { Branch } from '../branches/branch.entity';
import { Doctor } from './doctor.entity';

@Entity('doctor_visits')
@Check('CHK_doctor_visits_dates', `"to_date" IS NULL OR "to_date" >= "from_date"`)
@Index('IDX_doctor_visits_doctor_from', ['doctorId', 'fromDate'])
export class DoctorVisit extends BaseEntity {
  @Index('IDX_doctor_visits_branch')
  @Column({ name: 'branch_id', type: 'uuid' })
  branchId: string;

  @ManyToOne(() => Branch, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'branch_id', foreignKeyConstraintName: 'FK_doctor_visits_branch' })
  branch?: Branch;

  @Column({ name: 'doctor_id', type: 'uuid' })
  doctorId: string;

  @ManyToOne(() => Doctor, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'doctor_id', foreignKeyConstraintName: 'FK_doctor_visits_doctor' })
  doctor?: Doctor;

  @Column({ name: 'from_date', type: 'date' })
  fromDate: string;

  @Column({ name: 'to_date', type: 'date', nullable: true })
  toDate: string | null;
}
