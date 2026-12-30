import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';
import { BranchScopedEntity } from '../../database/branch-scoped.entity';
import { Doctor } from '../doctors/doctor.entity';
import { Patient } from '../patients/patient.entity';

export const PLAN_MEDICINE_CATEGORIES = ['supplement', 'medicine', 'glp', 'bhrt'] as const;
export const PLAN_BLOOD_WORK_CATEGORIES = ['lab'] as const;
export const PLAN_IMAGING_CATEGORIES = ['imaging'] as const;
export const PLAN_CATEGORIES = [
  ...PLAN_MEDICINE_CATEGORIES,
  ...PLAN_BLOOD_WORK_CATEGORIES,
  ...PLAN_IMAGING_CATEGORIES,
] as const;

export type PlanItemKind = 'medicine' | 'blood_work' | 'imaging';

export function planKindOf(category: string): PlanItemKind {
  if ((PLAN_BLOOD_WORK_CATEGORIES as readonly string[]).includes(category)) return 'blood_work';
  if ((PLAN_IMAGING_CATEGORIES as readonly string[]).includes(category)) return 'imaging';
  return 'medicine';
}

export interface TreatmentPlanItem {
  catalogItemId: string;
  kind: PlanItemKind;
  category: string;
  groupName: string;
  name: string;
  dose: string | null;
}

@Entity('treatment_plans')
export class TreatmentPlan extends BranchScopedEntity {
  @Index()
  @Column({ name: 'patient_id', type: 'uuid' })
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'patient_id', foreignKeyConstraintName: 'FK_treatment_plans_patient' })
  patient?: Patient;

  @Index()
  @Column({ name: 'doctor_id', type: 'uuid' })
  doctorId: string;

  @ManyToOne(() => Doctor, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'doctor_id', foreignKeyConstraintName: 'FK_treatment_plans_doctor' })
  doctor?: Doctor;

  @Column({ type: 'date' })
  date: string;

  @Column({ type: 'text', nullable: true })
  plan: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" })
  items: TreatmentPlanItem[];
}
