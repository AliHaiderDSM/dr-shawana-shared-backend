import { Check, Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from 'typeorm';
import { BranchScopedEntity } from '../../database/branch-scoped.entity';
import { Appointment } from '../appointments/appointment.entity';
import { Doctor } from '../doctors/doctor.entity';
import { Patient } from '../patients/patient.entity';
import { ConsultationSection } from './consultation-section.entity';

export const CONSULTATION_STATUSES = ['open', 'completed'] as const;
export type ConsultationStatus = (typeof CONSULTATION_STATUSES)[number];

export const CONSULTATION_CATEGORIES = [
  'celebrity',
  'male_patient',
  'transgender',
  'cancer_survivor',
  'medical_professional',
  'vip',
  'complex_case',
  'challenging',
  'bitter',
  'overseas',
] as const;
export const OLD_CONSULTATION_CATEGORIES = ['serious', 'moderate', 'mild', 'follow_up'] as const;
export const STORED_CONSULTATION_CATEGORIES = [
  ...CONSULTATION_CATEGORIES,
  ...OLD_CONSULTATION_CATEGORIES,
] as const;
export type ConsultationCategory = (typeof CONSULTATION_CATEGORIES)[number];
export const AFFORDABILITY_LEVELS = ['no_budget_constraints', 'limited_budget', 'unable_to_afford'] as const;
export const UNAFFORDABLE_ITEMS = ['medication', 'follow_up_appointment', 'skincare', 'supplements'] as const;
export const FINANCIAL_ASSISTANCE_LEVELS = ['off_25', 'off_50', 'complimentary'] as const;
export type Affordability = (typeof AFFORDABILITY_LEVELS)[number];
export type UnaffordableItem = (typeof UNAFFORDABLE_ITEMS)[number];
export type FinancialAssistance = (typeof FINANCIAL_ASSISTANCE_LEVELS)[number];
export type StoredConsultationCategory = (typeof STORED_CONSULTATION_CATEGORIES)[number];

@Entity('consultations')
@Index('UQ_consultations_appointment', ['appointmentId'], { unique: true, where: `"deleted_at" IS NULL` })
@Check(
  'CHK_consultations_category',
  `"category" IS NULL OR "category" IN ('celebrity', 'male_patient', 'transgender', 'cancer_survivor', 'medical_professional', 'vip', 'complex_case', 'challenging', 'serious', 'moderate', 'mild', 'follow_up', 'bitter', 'overseas')`,
)
@Check(
  'CHK_consultations_affordability',
  `"affordability" IS NULL OR "affordability" IN ('no_budget_constraints', 'limited_budget', 'unable_to_afford')`,
)
@Check(
  'CHK_consultations_unaffordable_item',
  `"unaffordable_item" IS NULL OR ("affordability" = 'unable_to_afford' AND "unaffordable_item" IN ('medication', 'follow_up_appointment', 'skincare', 'supplements'))`,
)
@Check(
  'CHK_consultations_financial_assistance',
  `"financial_assistance" IS NULL OR "financial_assistance" IN ('off_25', 'off_50', 'complimentary')`,
)
export class Consultation extends BranchScopedEntity {
  @Index()
  @Column({ name: 'patient_id', type: 'uuid' })
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'patient_id' })
  patient?: Patient;

  @Index()
  @Column({ name: 'doctor_id', type: 'uuid' })
  doctorId: string;

  @ManyToOne(() => Doctor, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'doctor_id' })
  doctor?: Doctor;

  @Column({ name: 'appointment_id', type: 'uuid' })
  appointmentId: string;

  @ManyToOne(() => Appointment, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'appointment_id' })
  appointment?: Appointment;

  @Index()
  @Column({ type: 'enum', enum: CONSULTATION_STATUSES, enumName: 'consultation_status', default: 'open' })
  status: ConsultationStatus;

  @Index('IDX_consultations_category')
  @Column({ name: 'category', type: 'varchar', length: 20, nullable: true })
  category: string | null;

  @Column({ name: 'loyal_patient', type: 'boolean', default: false })
  loyalPatient: boolean;

  @Column({ name: 'affordability', type: 'varchar', length: 30, nullable: true })
  affordability: Affordability | null;

  @Column({ name: 'unaffordable_item', type: 'varchar', length: 30, nullable: true })
  unaffordableItem: UnaffordableItem | null;

  @Column({ name: 'financial_assistance', type: 'varchar', length: 20, nullable: true })
  financialAssistance: FinancialAssistance | null;

  @Column({ name: 'discuss_topics', type: 'text', nullable: true })
  discussTopics: string | null;

  @Column({ name: 'major_complaint', type: 'text', nullable: true })
  majorComplaint: string | null;

  @Column({ name: 'current_medications', type: 'text', nullable: true })
  currentMedications: string | null;

  @OneToMany(() => ConsultationSection, (section) => section.consultation)
  sections?: ConsultationSection[];
}
