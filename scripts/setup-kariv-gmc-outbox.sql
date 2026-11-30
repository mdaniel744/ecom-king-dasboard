-- Install in the shared Supabase project as the migration owner. Configure
-- dashboard_url and kariv_gmc_webhook_secret in Vault, and the matching
-- KARIV_GMC_WEBHOOK_SECRET on the dashboard. This installs ongoing capture;
-- use the dashboard's paginated bulk sync to bootstrap existing inventory.
begin;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create schema if not exists kariv_gmc_private;
revoke all on schema kariv_gmc_private from public, anon, authenticated, service_role;

-- No product FK: hard deletes must retain the UUID and historic Google name.
create table if not exists kariv_gmc_private.jobs (
  product_id uuid primary key,
  revision bigint not null default 1,
  stored_input_name text,
  removal_first boolean not null,
  next_attempt_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  attempts int not null default 0,
  last_error text,
  refresh_pending boolean not null default false
);
create index if not exists kariv_gmc_jobs_due on kariv_gmc_private.jobs(next_attempt_at);

-- Equivalent to isKarivEligible() in lib/kariv-gmc-policy.ts. Active is
-- the publication/moderation state; authentication describes the watch.
create or replace function kariv_gmc_private.eligible(p_status text, p_stock numeric, p_attributes jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_status = 'active' and p_stock between 1 and 9007199254740991
    and p_stock = trunc(p_stock) and
    lower(regexp_replace(coalesce(p_attributes->>'Availability', ''), '^[[:space:]]+|[[:space:]]+$', '', 'g'))
      in ('', 'in stock', 'in_stock', 'in-stock'), false);
$$;

create or replace function public.kariv_gmc_eligible_count()
returns bigint language sql stable security definer set search_path = '' as $$
  select count(*) from public.products p
  where p.store_id = '7efd71bc-0287-4f40-8a2f-1de330c49522'
    and kariv_gmc_private.eligible(p.status::text, p.stock_quantity, p.attributes::jsonb);
$$;

-- The queue row is written in the inventory transaction. A failed HTTP wake
-- must never roll back a sale. pg_net sends only after commit; cron wakes a
-- due job again if HTTP, the dashboard, or the worker was unavailable.
create or replace function kariv_gmc_private.wake()
returns void language plpgsql security definer set search_path = '' as $$
declare
  base_url text;
  shared_secret text;
begin
  if current_setting('kariv.gmc_woke', true) = 'yes' then return; end if;
  if not exists (select 1 from kariv_gmc_private.jobs where next_attempt_at <= now()
    and (lease_until is null or lease_until <= now())) then return; end if;
  perform set_config('kariv.gmc_woke', 'yes', true);
  begin
    select decrypted_secret into base_url from vault.decrypted_secrets where name = 'dashboard_url' limit 1;
    select decrypted_secret into shared_secret from vault.decrypted_secrets where name = 'kariv_gmc_webhook_secret' limit 1;
    if nullif(shared_secret, '') is null or base_url is null or base_url !~ '^https://[^/[:space:]]+' then
      raise warning 'Kariv GMC worker URL or Vault secret is not configured; pending work will retry';
      return;
    end if;
    perform net.http_post(url := rtrim(base_url, '/') || '/api/internal/kariv-gmc',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-kariv-gmc-secret', shared_secret),
      body := '{}'::jsonb, timeout_milliseconds := 300000);
  exception when others then
    raise warning 'Kariv GMC worker wake failed (%); pending work will retry', sqlstate;
  end;
end;
$$;

create or replace function kariv_gmc_private.record_change(p_id uuid, p_name text, p_removal boolean)
returns void language sql set search_path = '' as $$
  insert into kariv_gmc_private.jobs as j (product_id, stored_input_name, removal_first)
  values (p_id, p_name, p_removal)
  on conflict (product_id) do update set
    revision = j.revision + 1, stored_input_name = coalesce(excluded.stored_input_name, j.stored_input_name),
    removal_first = excluded.removal_first, next_attempt_at = now(), attempts = 0, last_error = null, refresh_pending = false;
  -- Deliberately keep an existing lease until the in-flight write settles.
$$;

create or replace function kariv_gmc_private.product_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  tenant constant uuid := '7efd71bc-0287-4f40-8a2f-1de330c49522';
  ignored constant text[] := array['google_sync_status','google_product_id','google_sync_error','updated_at'];
begin
  if tg_op <> 'INSERT' and old.store_id = tenant then
    if tg_op = 'DELETE' or new.store_id is distinct from tenant or new.id is distinct from old.id then
      perform kariv_gmc_private.record_change(old.id, old.google_product_id, true);
      perform kariv_gmc_private.wake();
    end if;
  end if;
  if tg_op <> 'DELETE' and new.store_id = tenant then
    if tg_op = 'UPDATE' and (to_jsonb(new) - ignored) = (to_jsonb(old) - ignored) then return null; end if;
    perform kariv_gmc_private.record_change(new.id, coalesce(new.google_product_id, case when tg_op = 'UPDATE' and old.id = new.id then old.google_product_id end),
      not kariv_gmc_private.eligible(new.status::text, new.stock_quantity, new.attributes::jsonb));
    perform kariv_gmc_private.wake();
  end if;
  return null;
end;
$$;
drop trigger if exists kariv_gmc_product_changed on public.products;
create trigger kariv_gmc_product_changed after insert or update or delete on public.products
  for each row execute function kariv_gmc_private.product_changed();

-- A German translation can arrive after the product, be edited or removed.
-- Resolve through products to verify store ownership and tolerate cascaded
-- translation deletes (the product trigger itself already owns the tombstone).
create or replace function kariv_gmc_private.translation_changed()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  item record;
  affected uuid[] := '{}';
  tenant constant uuid := '7efd71bc-0287-4f40-8a2f-1de330c49522';
  fields constant text[] := array['name','description','short_description','google_title','google_description','slug'];
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if tg_op = 'UPDATE' and (new.store_id,new.entity_type,new.entity_id,new.locale,new.field_name,new.value)
    is not distinct from (old.store_id,old.entity_type,old.entity_id,old.locale,old.field_name,old.value) then return null; end if;
  if tg_op <> 'INSERT' and old.store_id = tenant and old.entity_type = 'product' and old.locale = 'de'
    and old.field_name = any(fields) and old.entity_id::text ~* uuid_pattern then
    affected := array_append(affected, old.entity_id::uuid);
  end if;
  if tg_op <> 'DELETE' and new.store_id = tenant and new.entity_type = 'product' and new.locale = 'de'
    and new.field_name = any(fields) and new.entity_id::text ~* uuid_pattern then
    affected := array_append(affected, new.entity_id::uuid);
  end if;
  for item in select p.* from public.products p where p.store_id = tenant and p.id = any(affected) order by p.id loop
    perform kariv_gmc_private.record_change(item.id, item.google_product_id, not kariv_gmc_private.eligible(item.status::text, item.stock_quantity, item.attributes::jsonb));
    perform kariv_gmc_private.wake();
  end loop;
  return null;
end;
$$;
drop trigger if exists kariv_gmc_translation_changed on public.translations;
create trigger kariv_gmc_translation_changed after insert or update or delete on public.translations
  for each row execute function kariv_gmc_private.translation_changed();

create or replace function public.claim_kariv_gmc_job()
returns table(product_id uuid, revision bigint, lease_token uuid, stored_input_name text)
language sql security definer set search_path = '' as $$
  with chosen as (
    select j.product_id from kariv_gmc_private.jobs j where j.next_attempt_at <= now()
      and (j.lease_until is null or j.lease_until <= now())
    order by j.removal_first desc, j.next_attempt_at, j.product_id limit 1 for update skip locked
  )
  update kariv_gmc_private.jobs as j set lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes', refresh_pending = false
  from chosen where j.product_id = chosen.product_id
  returning j.product_id, j.revision, j.lease_token, j.stored_input_name;
$$;

create or replace function public.finish_kariv_gmc_job(p_product_id uuid, p_revision bigint, p_lease_token uuid, p_error text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  job kariv_gmc_private.jobs%rowtype;
begin
  select * into job from kariv_gmc_private.jobs where product_id=p_product_id for update;
  if not found or job.lease_token is null or job.lease_token is distinct from p_lease_token or job.lease_until <= now() then return false; end if;
  if job.revision <> p_revision then
    update kariv_gmc_private.jobs set lease_token=null, lease_until=null, next_attempt_at=now() where product_id=p_product_id;
    perform kariv_gmc_private.wake();
  elsif p_error is not null then
    update kariv_gmc_private.jobs set lease_token=null, lease_until=null, attempts=attempts+1, last_error=left(p_error, 1000),
      next_attempt_at=now() + make_interval(secs => least(21600, 30 * (1 << least(attempts, 10)))) where product_id=p_product_id;
  elsif exists (select 1 from public.products p where p.store_id='7efd71bc-0287-4f40-8a2f-1de330c49522' and p.id=p_product_id
    and kariv_gmc_private.eligible(p.status::text, p.stock_quantity, p.attributes::jsonb)) then
    -- Renew unchanged inputs before Google's 30-day expiration. Spread a
    -- bulk import over several days; pending retries keep their own backoff.
    update kariv_gmc_private.jobs set lease_token=null, lease_until=null, attempts=0, last_error=null, refresh_pending=true,
      next_attempt_at=now() + interval '19 days' + random() * interval '4 days' where product_id=p_product_id;
  else
    delete from kariv_gmc_private.jobs where product_id=p_product_id;
  end if;
  return true;
end;
$$;

-- Queue only existing Kariv rows. Only the private product trigger can
-- create a tombstone for a missing UUID. SQL callers cannot nominate a
-- different store/account. A manual retry never steals a live lease.
create or replace function public.enqueue_kariv_gmc_products(p_product_ids uuid[])
returns integer language plpgsql security definer set search_path = '' as $$
declare
  item record;
  accepted integer := 0;
begin
  if p_product_ids is null or cardinality(p_product_ids)>500 or array_position(p_product_ids,null::uuid) is not null then
    raise exception 'Expected at most 500 product IDs' using errcode='22023'; end if;
  for item in select p.* from public.products p where p.store_id='7efd71bc-0287-4f40-8a2f-1de330c49522'
    and p.id=any(p_product_ids) order by p.id for key share loop
    insert into kariv_gmc_private.jobs as j(product_id, stored_input_name, removal_first)
    values(item.id,item.google_product_id,not kariv_gmc_private.eligible(item.status::text,item.stock_quantity,item.attributes::jsonb))
    on conflict(product_id) do update set next_attempt_at=now(), refresh_pending=false
      where j.refresh_pending and j.lease_token is null;
    accepted := accepted + 1;
  end loop;
  if accepted <> (select count(distinct id) from unnest(p_product_ids) as t(id)) then
    raise exception 'One or more Kariv products were not found' using errcode='P0002'; end if;
  if accepted>0 then perform kariv_gmc_private.wake(); end if;
  return accepted;
end;
$$;

create or replace function public.enqueue_kariv_gmc_page(p_after uuid default null, p_limit integer default 250)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ids uuid[];
  accepted integer;
begin
  if p_limit is null or p_limit<1 or p_limit>500 then raise exception 'Expected a page size of 1 to 500' using errcode='22023'; end if;
  select coalesce(array_agg(page.id order by page.id),'{}'::uuid[]) into ids from (
    select p.id from public.products p where p.store_id='7efd71bc-0287-4f40-8a2f-1de330c49522' and (p_after is null or p.id>p_after)
    order by p.id limit p_limit for key share
  ) page;
  accepted := public.enqueue_kariv_gmc_products(ids);
  return jsonb_build_object('queued_count',accepted,'last_id',case when accepted=p_limit then ids[accepted] end);
end;
$$;

revoke all on all functions in schema kariv_gmc_private from public, anon, authenticated, service_role;
revoke all on all tables in schema kariv_gmc_private from public, anon, authenticated, service_role;
revoke all on function public.kariv_gmc_eligible_count(),public.claim_kariv_gmc_job(),
  public.finish_kariv_gmc_job(uuid,bigint,uuid,text),public.enqueue_kariv_gmc_products(uuid[]),public.enqueue_kariv_gmc_page(uuid,integer)
  from public, anon, authenticated;
grant execute on function public.kariv_gmc_eligible_count(),public.claim_kariv_gmc_job(),
  public.finish_kariv_gmc_job(uuid,bigint,uuid,text),public.enqueue_kariv_gmc_products(uuid[]),public.enqueue_kariv_gmc_page(uuid,integer)
  to service_role;

select cron.schedule('kariv-gmc-outbox-retry','* * * * *','select kariv_gmc_private.wake()');
commit;
