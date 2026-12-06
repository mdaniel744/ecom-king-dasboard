-- Preview by running as supplied. To apply, change false to true below.
-- TUDOR's specification: https://www.tudorwatch.com/en/watches/1926/m91350-0005
-- The original listing already specifies 28 mm in its structured facts.
WITH settings AS (
  SELECT false AS apply_changes,
         'Der Durchmesser beträgt 29 mm'::text AS before_text,
         'Der Durchmesser beträgt 28 mm'::text AS after_text
), watch AS MATERIALIZED (
  SELECT id, store_id, description, google_description
  FROM public.products
  WHERE store_id = '7efd71bc-0287-4f40-8a2f-1de330c49522'::uuid
    AND id = 'd9ffd91f-f2f6-47af-829b-e750238ced26'::uuid
    AND upper(btrim(reference_number)) IN ('91350-0005', 'M91350-0005')
  FOR UPDATE
), german AS MATERIALIZED (
  SELECT t.id, t.value, t.field_name
  FROM public.translations t
  JOIN watch w ON t.store_id = w.store_id AND t.entity_id::text = w.id::text
  CROSS JOIN settings s
  WHERE t.entity_type = 'product'
    AND split_part(replace(lower(t.locale), '_', '-'), '-', 1) = 'de'
    AND t.field_name IN ('description', 'productDescription', 'google_description')
    AND strpos(t.value, s.before_text) > 0
  FOR UPDATE OF t
), updated_watch AS (
  UPDATE public.products p
  SET description = replace(w.description, s.before_text, s.after_text),
      google_description = replace(w.google_description, s.before_text, s.after_text),
      updated_at = now()
  FROM watch w, settings s
  WHERE s.apply_changes AND p.id = w.id AND p.store_id = w.store_id
    AND (strpos(w.description, s.before_text) > 0 OR strpos(w.google_description, s.before_text) > 0)
  RETURNING p.id
), updated_translations AS (
  UPDATE public.translations t
  SET value = replace(g.value, s.before_text, s.after_text), updated_at = now()
  FROM german g, settings s
  WHERE s.apply_changes AND t.id = g.id
  RETURNING t.id
)
SELECT CASE WHEN s.apply_changes THEN 'apply' ELSE 'preview' END AS mode,
       EXISTS (SELECT 1 FROM watch) AS found_exact_watch,
       EXISTS (SELECT 1 FROM watch WHERE strpos(description, s.before_text) > 0) AS description_needs_update,
       EXISTS (SELECT 1 FROM watch WHERE strpos(google_description, s.before_text) > 0) AS google_description_needs_update,
       (SELECT count(*) FROM german) AS german_translation_rows_matched,
       (SELECT count(*) FROM updated_watch) AS product_rows_updated,
       (SELECT count(*) FROM updated_translations) AS translation_rows_updated
FROM settings s;
