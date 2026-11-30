-- Stop Kariv's superseded Merchant API pipeline. Run as the same database
-- owner that installed it. Existing job history and Merchant products are retained.
begin;

do $retire$
declare
  retry_job bigint;
  rpc regprocedure;
begin
  if to_regclass('public.products') is not null then
    drop trigger if exists kariv_gmc_product_changed on public.products;
  end if;
  if to_regclass('public.translations') is not null then
    drop trigger if exists kariv_gmc_translation_changed on public.translations;
  end if;

  if to_regclass('cron.job') is not null then
    for retry_job in
      select jobid from cron.job
      where jobname = 'kariv-gmc-outbox-retry' and database = current_database()
    loop
      perform cron.unschedule(retry_job);
    end loop;
  end if;

  -- Block previously deployed clients from claiming or adding work. Leave
  -- finish accessible so an in-flight worker can release an existing lease.
  foreach rpc in array array[
    to_regprocedure('public.claim_kariv_gmc_job()'),
    to_regprocedure('public.enqueue_kariv_gmc_products(uuid[])'),
    to_regprocedure('public.enqueue_kariv_gmc_page(uuid,integer)')
  ] loop
    if rpc is not null then
      execute format('revoke execute on function %s from service_role', rpc);
    end if;
  end loop;
end
$retire$;

commit;
