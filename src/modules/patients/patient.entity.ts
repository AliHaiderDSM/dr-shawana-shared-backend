import { Check, Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';
import { Branch } from '../branches/branch.entity';

export const BHRT_STATUSES = ['none', 'on', 'off', 'recommended'] as const;
export type BhrtStatus = (typeof BHRT_STATUSES)[number];

@Entity('patients')
@Index('UQ_patients_patient_no', ['patientNo'], { unique: true })
@Index('UQ_patients_phone_last9', ['phoneLast9'], { unique: true, where: `"deleted_at" IS NULL` })
@Check('CHK_patients_age', `"age" IS NULL OR ("age" >= 0 AND "age" <= 150)`)
@Check('CHK_patients_weight', `"weight_kg" IS NULL OR ("weight_kg" > 0 AND "weight_kg" <= 400)`)
@Check('CHK_patients_height', `"height_cm" IS NULL OR ("height_cm" > 0 AND "height_cm" <= 260)`)
export class Patient extends BaseEntity {
  @Column({
    name: 'patient_no',
    type: 'integer',
    default: () => "nextval('patients_patient_no_seq')",
  })
  patientNo: number;

  @Index()
  @Column({ type: 'varchar', length: 150 })
  name: string;

  @Column({ type: 'varchar', length: 30 })
  phone: string;

  @Index()
  @Column({ name: 'phone_normalized', type: 'varchar', length: 20 })
  phoneNormalized: string;

  @Column({ name: 'phone_last9', type: 'varchar', length: 9 })
  phoneLast9: string;

  @Index()
  @Column({ type: 'varchar', length: 100 })
  city: string;

  @Column({ type: 'smallint', nullable: true })
  age: number | null;

  @Column({ name: 'date_of_birth', type: 'date', nullable: true })
  dateOfBirth: string | null;

  @Column({ type: 'varchar', length: 100, nullable: true })
  country: string | null;

  @Column({ name: 'weight_kg', type: 'numeric', precision: 5, scale: 1, nullable: true })
  weightKg: string | null;

  @Column({ name: 'height_cm', type: 'numeric', precision: 5, scale: 1, nullable: true })
  heightCm: string | null;

  @Column({ type: 'text', nullable: true })
  address: string | null;

  @Column({ name: 'app_updated_at', type: 'timestamptz', nullable: true })
  appUpdatedAt: Date | null;

  @Index()
  @Column({
    name: 'bhrt_status',
    type: 'enum',
    enum: BHRT_STATUSES,
    enumName: 'bhrt_status',
    default: 'none',
  })
  bhrtStatus: BhrtStatus;

  @Index()
  @Column({ name: 'created_in_branch_id', type: 'uuid', nullable: true })
  createdInBranchId: string | null;

  @ManyToOne(() => Branch, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'created_in_branch_id' })
  createdInBranch?: Branch | null;
}
