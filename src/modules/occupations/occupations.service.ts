import { type Actor } from '../../lib/actor';
import { repo } from '../../database/transaction';
import { Occupation } from './occupation.entity';

const keyOf = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const toDto = (o: Occupation) => ({ id: o.id, name: o.name });

export const occupationsService = {
  async list() {
    const rows = await repo(Occupation).find({ order: { name: 'ASC' } });
    return rows.map(toDto);
  },

  async create(actor: Actor, name: string) {
    const clean = name.trim().replace(/\s+/g, ' ');
    const nameKey = keyOf(clean);
    const existing = await repo(Occupation).findOneBy({ nameKey });
    if (existing) return toDto(existing);
    await repo(Occupation)
      .createQueryBuilder()
      .insert()
      .values({ name: clean, nameKey, createdBy: actor.userId, updatedBy: actor.userId })
      .orIgnore()
      .execute();
    return toDto(await repo(Occupation).findOneByOrFail({ nameKey }));
  },
};
