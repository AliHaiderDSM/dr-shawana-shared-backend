import { Column, Entity, Index, JoinColumn, ManyToOne, Unique } from 'typeorm';
import { BaseEntity } from '../../database/base.entity';
import { Appointment } from '../appointments/appointment.entity';
import { AppointmentTag } from './appointment-tag.entity';

@Entity('appointment_tag_links')
@Unique('UQ_appointment_tag_links_tag_appointment', ['tagId', 'appointmentId'])
export class AppointmentTagLink extends BaseEntity {
  @Index('IDX_appointment_tag_links_tag')
  @Column({ name: 'tag_id', type: 'uuid' })
  tagId: string;

  @ManyToOne(() => AppointmentTag, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'tag_id', foreignKeyConstraintName: 'FK_appointment_tag_links_tag' })
  tag?: AppointmentTag;

  @Index('IDX_appointment_tag_links_appointment')
  @Column({ name: 'appointment_id', type: 'uuid' })
  appointmentId: string;

  @ManyToOne(() => Appointment, { onDelete: 'CASCADE' })
  @JoinColumn({
    name: 'appointment_id',
    foreignKeyConstraintName: 'FK_appointment_tag_links_appointment',
  })
  appointment?: Appointment;
}
