-- Install in the shared storefront/ECOM Supabase database before either application release.
-- Existing product and order rows are intentionally never rewritten.
begin;
set local lock_timeout = '5s';

create or replace function public.enforce_kariv_listing_currency()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  new_currency text := upper(btrim(coalesce(new.currency, '')));
  old_currency text;
begin
  if tg_op = 'UPDATE' then
    if old.store_id = new.store_id then
      old_currency := upper(btrim(coalesce(old.currency, '')));
      if new_currency <> 'EUR'
         and new_currency = old_currency
         and new.price is not distinct from old.price
         and new.sale_price is not distinct from old.sale_price
         and (new.status is distinct from 'active' or old.status = 'active') then
        return new;
      end if;
      if new_currency = 'EUR' and old_currency <> 'EUR' then
        if old.price is not null and (new.price is null or new.price = old.price) then
          raise exception using errcode = '23514', message = 'Enter a replacement regular price in EUR before changing the listing currency.';
        end if;
        if old.sale_price is not null and new.sale_price is not distinct from old.sale_price then
          raise exception using errcode = '23514', message = 'Enter a replacement EUR sale price or clear the sale price.';
        end if;
      end if;
    end if;
  end if;
  if new_currency <> 'EUR' then
    raise exception using errcode = '23514', message = 'New Kariv watches, price changes and newly published listings must use EUR.';
  end if;
  return new;
end;
$$;

-- AFTER checks the final INSERT/UPDATE operation in INSERT ... ON CONFLICT DO UPDATE.
-- Exceptions roll back the entire statement, including every row of a bulk update.
drop trigger if exists enforce_kariv_listing_currency on public.products;
create trigger enforce_kariv_listing_currency
  after insert or update of store_id, currency, price, sale_price, status on public.products
  for each row when (new.store_id = '7efd71bc-0287-4f40-8a2f-1de330c49522'::uuid)
  execute function public.enforce_kariv_listing_currency();

revoke all on function public.enforce_kariv_listing_currency() from public, anon, authenticated;
commit;
