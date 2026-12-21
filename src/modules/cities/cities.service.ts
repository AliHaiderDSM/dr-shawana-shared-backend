import { type Actor } from '../../lib/actor';
import { repo } from '../../database/transaction';
import { City } from './city.entity';

const tidy = (value: string) => value.trim().replace(/\s+/g, ' ');
const keyOf = (value: string) => tidy(value).toLowerCase();
const toDto = (c: City) => ({ id: c.id, country: c.country, name: c.name });

export const citiesService = {
  async list(country: string, search?: string) {
    const qb = repo(City)
      .createQueryBuilder('c')
      .where('c.country_key = :country', { country: keyOf(country) })
      .orderBy('c.name', 'ASC');
    if (search)
      qb.andWhere('c.name_key LIKE :search', { search: `%${keyOf(search).replace(/[%_\\]/g, '\\$&')}%` });
    return (await qb.getMany()).map(toDto);
  },

  async create(actor: Actor, country: string, name: string) {
    const countryKey = keyOf(country);
    const nameKey = keyOf(name);
    const existing = await repo(City).findOneBy({ countryKey, nameKey });
    if (existing) return toDto(existing);
    await repo(City)
      .createQueryBuilder()
      .insert()
      .values({
        country: tidy(country),
        countryKey,
        name: tidy(name),
        nameKey,
        createdBy: actor.userId,
        updatedBy: actor.userId,
      })
      .orIgnore()
      .execute();
    return toDto(await repo(City).findOneByOrFail({ countryKey, nameKey }));
  },
};
