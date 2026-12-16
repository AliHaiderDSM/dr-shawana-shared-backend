export const productFamily = (param: string) => `
  WITH RECURSIVE up AS (
    SELECT id, origin_product_id FROM products WHERE id = ${param}
    UNION
    SELECT p.id, p.origin_product_id FROM products p JOIN up ON p.id = up.origin_product_id
  ), family AS (
    SELECT id FROM up
    UNION
    SELECT p.id FROM products p JOIN family f ON p.origin_product_id = f.id
  )
  SELECT id FROM family
  UNION
  SELECT n.id FROM products n JOIN products chosen ON chosen.id = ${param}
   WHERE lower(trim(n.name)) = lower(trim(chosen.name))`;
