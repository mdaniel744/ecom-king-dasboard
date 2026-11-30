// Runs entirely in an isolated Postgres instance with no Google or Supabase credentials.
// node tests/kariv-gmc-outbox.integration.mjs /path/to/pglite/dist/index.cjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const entry = process.argv[2] || "@electric-sql/pglite";
const moduleName = isAbsolute(entry) || entry.startsWith(".") ? pathToFileURL(resolve(entry)).href : entry;
const { PGlite } = await import(moduleName);
const db = new PGlite();
const retirement = await readFile(new URL("../scripts/retire-kariv-gmc-outbox.sql", import.meta.url), "utf8");
const oldSetup = await readFile(new URL("../scripts/setup-kariv-gmc-outbox.sql", import.meta.url), "utf8");
const rows = async sql => (await db.query(sql)).rows;

try {
  // No tables, service roles or extensions are required on a fresh database.
  await db.exec(retirement);
  await db.exec(oldSetup);
  assert.deepEqual(await rows("select to_regclass('kariv_gmc_private.jobs') as jobs"), [{ jobs: null }]);

  // Simulate only the previously installed objects used by the retirement.
  await db.exec(`
    create role service_role;
    create table products(id integer);
    create table translations(id integer);
    create schema kariv_gmc_private;
    create table kariv_gmc_private.jobs(id integer);
    insert into kariv_gmc_private.jobs values (42);
    create function kariv_gmc_private.changed() returns trigger language plpgsql as $$
      begin insert into kariv_gmc_private.jobs values (new.id); return new; end $$;
    create trigger kariv_gmc_product_changed after insert on products
      for each row execute function kariv_gmc_private.changed();
    create trigger kariv_gmc_translation_changed after insert on translations
      for each row execute function kariv_gmc_private.changed();
    create function unrelated_update() returns trigger language plpgsql as $$ begin return new; end $$;
    create trigger unrelated_update after insert on products for each row execute function unrelated_update();

    create schema cron;
    create table cron.job(jobid bigint primary key, jobname text, database text);
    insert into cron.job values (1,'kariv-gmc-outbox-retry',current_database()),
      (2,'other-scheduler',current_database()),(3,'kariv-gmc-outbox-retry','another_database');
    create function cron.unschedule(bigint) returns boolean language sql as $$
      delete from cron.job where jobid=$1 returning true $$;
    create function claim_kariv_gmc_job() returns int language sql as $$select 1$$;
    create function enqueue_kariv_gmc_products(uuid[]) returns int language sql as $$select 1$$;
    create function enqueue_kariv_gmc_page(uuid,integer) returns int language sql as $$select 1$$;
    revoke all on function claim_kariv_gmc_job(),enqueue_kariv_gmc_products(uuid[]),
      enqueue_kariv_gmc_page(uuid,integer) from public;
    grant execute on function claim_kariv_gmc_job(),enqueue_kariv_gmc_products(uuid[]),
      enqueue_kariv_gmc_page(uuid,integer) to service_role;
  `);
  await db.exec(retirement);
  await db.exec(retirement);
  await db.exec(oldSetup);
  await db.exec("insert into products values (1); insert into translations values (2)");
  assert.deepEqual(await rows("select id from kariv_gmc_private.jobs"), [{ id: 42 }]);
  assert.deepEqual(await rows("select jobid::int from cron.job order by jobid"), [{ jobid: 2 }, { jobid: 3 }]);
  assert.deepEqual(await rows("select tgname from pg_trigger where not tgisinternal"), [{ tgname: "unrelated_update" }]);
  for (const signature of ["claim_kariv_gmc_job()", "enqueue_kariv_gmc_products(uuid[])", "enqueue_kariv_gmc_page(uuid,integer)"]) {
    const { rows: permissions } = await db.query("select has_function_privilege('service_role',$1,'execute') as allowed", [signature]);
    assert.deepEqual(permissions, [{ allowed: false }]);
  }
  console.log("Kariv API retirement verified for fresh and existing installations.");
} finally {
  await db.close();
}
