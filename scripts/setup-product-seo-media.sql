-- One-time setup: run this in the Supabase SQL Editor before saving the new
-- product SEO and image metadata fields against a live database.

alter table public.products
  add column if not exists gtin text,
  add column if not exists meta_title text,
  add column if not exists meta_description text,
  add column if not exists image_titles text[] not null default '{}',
  add column if not exists image_descriptions text[] not null default '{}';

comment on column public.products.meta_title is
  'Product-specific HTML meta title used by storefront product pages.';

comment on column public.products.meta_description is
  'Product-specific HTML meta description used by storefront product pages.';

comment on column public.products.image_titles is
  'Image titles aligned by array position with products.images.';

comment on column public.products.image_descriptions is
  'Image descriptions aligned by array position with products.images.';

-- Editorial labels and search intent must not leak via public products.select('*').
-- A product can only have settings belonging to the same store.
create unique index if not exists products_store_id_id_seo_key on public.products(store_id, id);

create table if not exists public.product_seo (
  store_id uuid not null,
  product_id uuid not null,
  settings jsonb not null check (jsonb_typeof(settings) = 'object'),
  primary key (store_id, product_id),
  foreign key (store_id, product_id) references public.products(store_id, id) on delete cascade
);

alter table public.product_seo enable row level security;
revoke all on public.product_seo from public, anon, authenticated;
grant select, insert, update, delete on public.product_seo to service_role;
