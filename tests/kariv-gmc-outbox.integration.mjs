// Run with Node 24 and @electric-sql/pglite@0.5.8 installed for development.
// An optional argument can point to dist/index.cjs in an isolated installation:
// node tests/kariv-gmc-outbox.integration.mjs /path/to/pglite/dist/index.cjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modulePath = process.argv[2];
const moduleName = modulePath && (isAbsolute(modulePath) || modulePath.startsWith("."))
  ? pathToFileURL(resolve(modulePath)).href : modulePath || "@electric-sql/pglite";
const { PGlite } = await import(moduleName);
const db = new PGlite();

const store = "7efd71bc-0287-4f40-8a2f-1de330c49522";
const otherStore = "20000000-0000-4000-8000-000000000001";
const activeId = "10000000-0000-4000-8000-000000000001";
const soldId = "10000000-0000-4000-8000-000000000002";
const reservedId = "10000000-0000-4000-8000-000000000003";
const foreignId = "10000000-0000-4000-8000-000000000099";

const query = async (sql, params = []) => (await db.query(sql, params)).rows;
const first = async (sql, params = []) => (await query(sql, params))[0];
const scalar = async (sql, params = []) => Object.values(await first(sql, params))[0];
const job = (id) => first("select * from kariv_gmc_private.jobs where product_id=$1", [id]);
const claim = () => first("select * from public.claim_kariv_gmc_job()");
const finish = (record, error = null) => scalar("select public.finish_kariv_gmc_job($1,$2,$3,$4)",
  [record.product_id, record.revision, record.lease_token, error]);
const insert = (id, tenant = store, stock = 1, attributes = {}) => query(
  "insert into products(id,store_id,status,stock_quantity,attributes) values ($1,$2,'active',$3,$4)",
  [id, tenant, stock, JSON.stringify(attributes)]
);
const eligibleCount = () => scalar("select public.kariv_gmc_eligible_count()");
const page = (after) => scalar("select public.enqueue_kariv_gmc_page($1,1)", [after]);

try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema vault; create schema net; create schema cron;
    create table products(id uuid primary key,store_id uuid,status text,stock_quantity numeric,
      attributes jsonb,google_product_id text,google_sync_status text,google_sync_error text,updated_at timestamptz,name text);
    create table translations(id integer primary key, entity_id text,store_id uuid,entity_type text,
      locale text,field_name text,value text);
    create table vault.decrypted_secrets(name text,decrypted_secret text);
    insert into vault.decrypted_secrets values
      ('dashboard_url','https://example.test'),('kariv_gmc_webhook_secret','fixture-secret');
    create table net.calls(id bigserial primary key,url text,headers jsonb,body jsonb);
    create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer)
      returns bigint language sql as $$ insert into net.calls(url,headers,body) values ($1,$2,$3) returning id $$;
    create table cron.job(name text primary key,schedule text,statement text);
    create function cron.schedule(text,text,text) returns integer language sql as $$
      insert into cron.job values ($1,$2,$3) on conflict(name) do update set statement=excluded.statement; select 1 $$;
  `);
  // Test the migration unchanged except native extension loading. Network,
  // Vault and the scheduler are explicit SQL fixtures. No credentials or I/O.
  const source = await readFile(new URL("../scripts/setup-kariv-gmc-outbox.sql", import.meta.url), "utf8");
  const setup = source.replace(/^create extension if not exists pg_(?:net|cron)[^;]*;/gmi, "");
  await db.exec(setup);
  await db.exec(setup);
  assert.equal(await scalar("select count(*)::int from cron.job"), 1);
  for (const [quantity, eligible] of [["1", true], ["0", false], ["-1", false], ["0.5", false],
    ["NaN", false], ["9007199254740991", true], ["9007199254740992", false]]) {
    assert.equal(await scalar("select kariv_gmc_private.eligible('active', $1::numeric, '{}'::jsonb)", [quantity]), eligible);
  }

  await insert(foreignId, otherStore);
  assert.equal(await job(foreignId), undefined);
  await db.exec("begin");
  await insert(activeId);
  await insert(soldId, store, 0);
  await db.exec("commit");
  assert.equal(await eligibleCount(), 1);
  assert.equal(await scalar("select count(*)::int from net.calls"), 1, "one wake per transaction");
  const removal = await claim();
  const active = await claim();
  assert.equal(removal.product_id, soldId, "removals have priority");
  assert.equal(active.product_id, activeId);
  assert.equal(await claim(), undefined, "leased jobs are unavailable");

  const storedName = `accounts/123/productInputs/de~DE~${soldId}`;
  await query("update products set google_sync_status='synced',google_product_id=$2 where id=$1", [soldId, storedName]);
  assert.equal((await job(soldId)).revision, removal.revision, "bookkeeping cannot re-enqueue itself");
  await query("update products set stock_quantity=3 where id=$1", [soldId]);
  assert.equal((await job(soldId)).lease_token, removal.lease_token, "edit cannot steal live lease");
  assert.equal(await finish(removal), true);
  const changed = await claim();
  assert.equal(changed.product_id, soldId);
  assert.equal(Number(changed.revision), Number(removal.revision) + 1);
  assert.equal(await finish(removal), false);
  assert.equal(await finish(changed, "fixture 503"), true);
  assert.equal((await job(soldId)).attempts, 1);
  assert.equal(await scalar("select next_attempt_at > now()+interval '25 seconds' from kariv_gmc_private.jobs where product_id=$1", [soldId]), true);
  assert.equal(await finish(active), true);
  assert.equal((await job(activeId)).refresh_pending, true);
  assert.equal(await scalar("select next_attempt_at between now()+interval '18 days' and now()+interval '24 days' from kariv_gmc_private.jobs where product_id=$1", [activeId]), true);

  await query("select public.enqueue_kariv_gmc_products($1::uuid[])", [[activeId]]);
  const oldLease = await claim();
  await query("update kariv_gmc_private.jobs set lease_until=now()-interval '1 second' where product_id=$1", [activeId]);
  const replacement = await claim();
  assert.equal(replacement.product_id, activeId);
  assert.equal(await finish(oldLease), false, "a late worker cannot remove the replacement's job");
  assert.equal(await finish(replacement), true);

  await query("delete from products where id=$1", [soldId]);
  const tombstone = await claim();
  assert.equal(tombstone.product_id, soldId, "hard delete bypasses previous retry delay");
  assert.equal(tombstone.stored_input_name, storedName);
  assert.equal(await finish(tombstone), true);
  assert.equal(await job(soldId), undefined);

  const rev = Number((await job(activeId)).revision);
  await query("insert into translations values(1,$1,$2,'product','en','name','one')", [activeId,store]);
  assert.equal(Number((await job(activeId)).revision), rev);
  await query("update translations set locale='de' where id=1");
  assert.equal(Number((await job(activeId)).revision), rev + 1);
  await query("update translations set value='one' where id=1");
  assert.equal(Number((await job(activeId)).revision), rev + 1);
  await query("delete from translations where id=1");
  assert.equal(Number((await job(activeId)).revision), rev + 2);
  await query("insert into translations values(2,'not-a-product-uuid',$1,'product','de','name','one')", [store]);

  await db.exec("begin");
  await insert(reservedId);
  await db.exec("rollback");
  assert.equal(await job(reservedId), undefined, "rollback cannot leave a phantom event");
  await insert(reservedId, store, 1, { Availability: "Reserved" });
  assert.equal(await eligibleCount(), 1);
  await assert.rejects(() => query("select public.enqueue_kariv_gmc_products($1::uuid[])", [[activeId, foreignId]]),
    { code: "P0002" });
  assert.deepEqual(await page(null), { queued_count: 1, last_id: activeId });
  assert.deepEqual(await page(activeId), { queued_count: 1, last_id: reservedId });
  assert.deepEqual(await page(reservedId), { queued_count: 0, last_id: null });
  await query("update products set store_id=$2 where id=$1", [activeId, otherStore]);
  assert.equal((await job(activeId)).removal_first, true, "store reassignment must clear the old input");
  await db.exec("set role authenticated");
  await assert.rejects(() => claim(), { code: "42501" });
  await assert.rejects(() => job(foreignId), { code: "42501" });
  await db.exec("reset role; set role service_role");
  assert.equal(await eligibleCount(), 0);
  await db.exec("reset role");

  await db.exec(`create or replace function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
    returns bigint language plpgsql as $$begin raise exception 'fixture network outage';end;$$`);
  await query("update products set stock_quantity=4 where id=$1", [reservedId]);
  assert.equal(await scalar("select stock_quantity::int from products where id=$1", [reservedId]), 4);
  assert.ok(await job(reservedId), "network failure preserves both the inventory edit and the pending job");
  console.log("Passed Kariv Merchant outbox PostgreSQL integration checks.");
} finally {
  await db.close();
}
