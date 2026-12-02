import { branchFolder } from '../../lib/branch-folder';
import Decimal from 'decimal.js';
import { type EntityManager } from 'typeorm';
import { repo, withTransaction } from '../../database/transaction';
import { toMoney } from '../../database/transformers';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { withoutInternals } from '../../lib/http';
import { type ListQuery } from '../../lib/pagination';
import { BUCKETS, publicUrl, uploadFile } from '../../lib/storage';
import { auditService } from '../audit/audit.service';
import { Branch } from '../branches/branch.entity';
import { Product } from '../products/product.entity';
import { productsRepository } from '../products/products.repository';
import { type Bundle } from './bundle.entity';
import { bundlesRepository } from './bundles.repository';
import { type BundleItemInput, type CreateBundleInput, type UpdateBundleInput } from './bundles.schemas';

interface ShareRow {
  rootId: string;
  name: string;
  qty: Decimal;
  price: Decimal;
}

export function toBundleDto(bundle: Bundle) {
  const { items, ...rest } = withoutInternals(bundle);
  return {
    ...rest,
    imageUrl: publicUrl(BUCKETS.productImages, bundle.imagePath),
    items: (items ?? [])
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product?.name ?? null,
        qty: item.qty,
        price: item.price,
      })),
  };
}

async function getBundle(branchId: string, id: string, manager?: EntityManager) {
  const bundle = await bundlesRepository.findWithItems(branchId, id, manager);
  if (!bundle) throw AppError.notFound('Bundle');
  return bundle;
}

async function prepareItems(branchId: string, items: BundleItemInput[], manager: EntityManager) {
  const productIds = items.map((i) => i.productId);
  const products = await productsRepository.findByIds(branchId, productIds, manager);
  if (products.length !== productIds.length) {
    throw AppError.badRequest('One or more products do not exist in this branch');
  }
  const rows = items.map((i) => ({
    productId: i.productId,
    qty: new Decimal(i.qty ?? '1'),
    price: toMoney(i.price),
  }));
  const totalPrice = toMoney(rows.reduce((sum, r) => sum.plus(r.price.times(r.qty)), new Decimal(0)));
  return { rows, totalPrice };
}

export const bundlesService = {
  async list(branchId: string, query: ListQuery) {
    const { items, meta } = await bundlesRepository.list(branchId, query);
    return { items: items.map(toBundleDto), meta };
  },

  options: (branchId: string) => bundlesRepository.options(branchId),

  async get(branchId: string, id: string) {
    return toBundleDto(await getBundle(branchId, id));
  },

  async create(actor: Actor, branchId: string, input: CreateBundleInput) {
    return withTransaction(async (em) => {
      const { rows, totalPrice } = await prepareItems(branchId, input.items, em);
      const bundle = await bundlesRepository.create(
        branchId,
        actor.userId,
        { name: input.name, totalPrice },
        em,
      );
      await bundlesRepository.replaceItems(bundle.id, rows, em);
      const saved = await getBundle(branchId, bundle.id, em);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'create',
          entity: 'bundle',
          entityId: bundle.id,
          after: toBundleDto(saved),
        },
        em,
      );
      return toBundleDto(saved);
    });
  },

  async update(actor: Actor, branchId: string, id: string, input: UpdateBundleInput) {
    return withTransaction(async (em) => {
      const bundle = await getBundle(branchId, id, em);
      const before = toBundleDto(bundle);
      if (input.name) bundle.name = input.name;
      if (input.items) {
        const { rows, totalPrice } = await prepareItems(branchId, input.items, em);
        await bundlesRepository.replaceItems(id, rows, em);
        bundle.totalPrice = totalPrice;
      }
      bundle.updatedBy = actor.userId;
      delete bundle.items;
      await bundlesRepository.save(bundle, em);
      const saved = await getBundle(branchId, id, em);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'update',
          entity: 'bundle',
          entityId: id,
          before,
          after: toBundleDto(saved),
        },
        em,
      );
      return toBundleDto(saved);
    });
  },

  async uploadImage(actor: Actor, branchId: string, id: string, file: Express.Multer.File) {
    const bundle = await getBundle(branchId, id);
    const { path } = await uploadFile({
      bucket: BUCKETS.productImages,
      prefix: `${await branchFolder(branchId)}/bundles/${id}`,
      originalName: file.originalname,
      buffer: file.buffer,
      contentType: file.mimetype,
    });
    bundle.imagePath = path;
    bundle.updatedBy = actor.userId;
    delete bundle.items;
    await bundlesRepository.save(bundle);
    return toBundleDto(await getBundle(branchId, id));
  },

  async shareToBranches(actor: Actor, sourceBranchId: string, id: string, targetBranchIds?: string[]) {
    return withTransaction(async (em) => {
      const source = await getBundle(sourceBranchId, id, em);
      const items = source.items ?? [];
      if (items.length === 0) throw AppError.badRequest('The bundle has no products');
      const rows: ShareRow[] = items.map((item) => ({
        rootId: item.product?.originProductId ?? item.productId,
        name: item.product?.name ?? 'Product',
        qty: item.qty,
        price: item.price,
      }));
      const rootIds = [...new Set(rows.map((r) => r.rootId))];

      const branchQuery = repo(Branch, em)
        .createQueryBuilder('b')
        .where('b.status = :status', { status: 'active' })
        .andWhere("b.kind::text IN ('branch', 'dispatch')")
        .andWhere('b.id != :source', { source: sourceBranchId });
      if (targetBranchIds?.length) branchQuery.andWhere('b.id IN (:...ids)', { ids: targetBranchIds });
      const targets = await branchQuery.orderBy('b.name', 'ASC').getMany();

      const shared: { branchId: string; branchName: string; bundleId: string; action: 'created' | 'updated' }[] =
        [];
      const skipped: { branchId: string; branchName: string; missing: string[] }[] = [];

      for (const branch of targets) {
        const products = await repo(Product, em)
          .createQueryBuilder('p')
          .where('p.branchId = :branchId', { branchId: branch.id })
          .andWhere("p.status = 'active'")
          .andWhere('(p.originProductId IN (:...roots) OR p.id IN (:...roots))', { roots: rootIds })
          .getMany();
        const byRoot = new Map<string, string>();
        for (const product of products) {
          const key = product.originProductId ?? product.id;
          if (!byRoot.has(key)) byRoot.set(key, product.id);
        }
        const missing = [...new Set(rows.filter((r) => !byRoot.has(r.rootId)).map((r) => r.name))];
        if (missing.length > 0) {
          skipped.push({ branchId: branch.id, branchName: branch.name, missing });
          continue;
        }
        const itemRows = rows.map((r) => ({
          productId: byRoot.get(r.rootId) as string,
          qty: r.qty,
          price: r.price,
        }));
        const totalPrice = toMoney(
          itemRows.reduce((sum, r) => sum.plus(r.price.times(r.qty)), new Decimal(0)),
        );
        const existing = await bundlesRepository.findByNameInBranch(branch.id, source.name, em);
        if (existing) {
          const before = toBundleDto(existing);
          existing.totalPrice = totalPrice;
          existing.updatedBy = actor.userId;
          delete existing.items;
          await bundlesRepository.save(existing, em);
          await bundlesRepository.replaceItems(existing.id, itemRows, em);
          const saved = await getBundle(branch.id, existing.id, em);
          await auditService.record(
            {
              actor,
              branchId: branch.id,
              action: 'update',
              entity: 'bundle',
              entityId: existing.id,
              before,
              after: toBundleDto(saved),
            },
            em,
          );
          shared.push({ branchId: branch.id, branchName: branch.name, bundleId: existing.id, action: 'updated' });
        } else {
          const created = await bundlesRepository.create(
            branch.id,
            actor.userId,
            { name: source.name, totalPrice },
            em,
          );
          await bundlesRepository.replaceItems(created.id, itemRows, em);
          const saved = await getBundle(branch.id, created.id, em);
          await auditService.record(
            {
              actor,
              branchId: branch.id,
              action: 'create',
              entity: 'bundle',
              entityId: created.id,
              after: toBundleDto(saved),
            },
            em,
          );
          shared.push({ branchId: branch.id, branchName: branch.name, bundleId: created.id, action: 'created' });
        }
      }
      return { bundle: source.name, shared, skipped };
    });
  },

  async remove(actor: Actor, branchId: string, id: string) {
    await withTransaction(async (em) => {
      const bundle = await getBundle(branchId, id, em);
      await bundlesRepository.softDelete(bundle, actor.userId, em);
      await auditService.record(
        { actor, branchId, action: 'delete', entity: 'bundle', entityId: id, before: toBundleDto(bundle) },
        em,
      );
    });
  },
};
