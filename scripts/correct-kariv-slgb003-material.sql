-- Preview by running as supplied. Change false to true to apply the correction.
-- https://www.grand-seiko.com/de-de/collections/slgb003g
-- The dealer's description and the manufacturer's specification both identify titanium.
WITH settings AS (
  SELECT false AS apply_changes
), watch AS MATERIALIZED (
  SELECT id, store_id, attributes
  FROM public.products
  WHERE store_id = '7efd71bc-0287-4f40-8a2f-1de330c49522'::uuid
    AND id = '002c9afd-a71f-482f-a160-5c9e91a9d2e8'::uuid
    AND upper(btrim(reference_number)) IN ('SLGB003', 'SLGB003G')
  FOR UPDATE
), corrected AS (
  SELECT w.id, w.store_id, jsonb_object_agg(k.key, 'Titan'::text) AS replacements
  FROM watch w
  CROSS JOIN LATERAL jsonb_each_text(w.attributes::jsonb) k
  WHERE lower(btrim(k.key)) IN ('material', 'case material', 'bracelet material')
    AND lower(btrim(k.value)) IN ('steel', 'stainless steel', 'stahl', 'edelstahl')
  GROUP BY w.id, w.store_id
), changed AS (
  UPDATE public.products p
  SET attributes = p.attributes::jsonb || c.replacements, updated_at = now()
  FROM corrected c, settings s
  WHERE s.apply_changes AND p.id = c.id AND p.store_id = c.store_id
  RETURNING p.id
)
SELECT CASE WHEN s.apply_changes THEN 'apply' ELSE 'preview' END AS mode,
       EXISTS (SELECT 1 FROM watch) AS found_exact_watch,
       (SELECT replacements FROM corrected) AS material_corrections,
       (SELECT count(*) FROM changed) AS products_updated
FROM settings s;
