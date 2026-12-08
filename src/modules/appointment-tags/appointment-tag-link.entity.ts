import { Column, Entity, Index, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';
import { Patient } from '../patients/patient.entity';
import { AppointmentTag } from './appointment-tag.entity';

@Entity('appointment_tag_links')
@Unique('UQ_appointment_tag_links_tag_patient', ['tagId', 'patientId'])
export class AppointmentTagLink extends BaseEntity {
  @Index('IDX_appointment_tag_links_tag')
  @Column({ name: 'tag_id', type: 'uuid' })
  tagId: string;

  @ManyToOne(() => AppointmentTag, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tag_id', foreignKeyConstraintName: 'FK_appointment_tag_links_tag' })
  tag?: AppointmentTag;

  @Index('IDX_appointment_tag_links_patient')
  @Column({ name: 'patient_id', type: 'uuid' })
  patientId: string;

  @ManyToOne(() => Patient, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'patient_id',
    foreignKeyConstraintName: 'FK_appointment_tag_links_patient',
  })
  patient?: Patient;
}
