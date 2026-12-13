import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('global_sequences')
export class GlobalSequence {
  @PrimaryColumn({ type: 'varchar', length: 30 })
  key: string;

  @Column({ name: 'last_value', type: 'integer', default: 0 })
  lastValue: number;
}
