import { createBranch } from '../../../tests/helpers/fixtures';
import { AppDataSource } from '../../database/data-source';
import { catalogService } from '../prescriptions/prescriptions.service';
import { planHowToUse } from './treatment-plans.service';

describe('plan How to use', () => {
  it('gives the catalog instructions of BHRT medicines only', async () => {
    const branch = await createBranch({ code: 'HTU' });
    await catalogService.seedBranch(branch.id);
    const [bhrt, supplement] = (await AppDataSource.query(
      `(SELECT id FROM prescription_items_catalog WHERE branch_id = $1 AND category = 'bhrt' LIMIT 1)
       UNION ALL
       (SELECT id FROM prescription_items_catalog WHERE branch_id = $1 AND category = 'supplement' LIMIT 1)`,
      [branch.id],
    )) as { id: string }[];
    await AppDataSource.query(
      `UPDATE prescription_items_catalog SET default_instructions = $2 WHERE id = ANY($1::uuid[])`,
      [[bhrt!.id, supplement!.id], ' Apply on the inner arm at night '],
    );

    const howToUse = await planHowToUse([
      { catalogItemId: bhrt!.id, category: 'bhrt' },
      { catalogItemId: supplement!.id, category: 'supplement' },
    ]);

    expect([...howToUse]).toEqual([[bhrt!.id, 'Apply on the inner arm at night']]);
  });
});
