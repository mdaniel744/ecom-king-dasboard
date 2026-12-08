// Uses an in-memory PostgreSQL engine. Set KARIV_TEST_PGLITE_MODULE to a local
// @electric-sql/pglite module if it is installed outside this checkout.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const { PGlite } = await import(process.env.KARIV_TEST_PGLITE_MODULE || "@electric-sql/pglite");
const migration = await readFile(new URL("../scripts/20261208120000_kariv_listing_currency.sql", import.meta.url), "utf8");
const kariv = "7efd71bc-0287-4f40-8a2f-1de330c49522";
const other = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

test("Kariv currency trigger preserves historical products and atomically enforces new EUR pricing", async () => {
  const db = new PGlite();
  const reject = (statement, args = []) => assert.rejects(db.query(statement, args), { code: "23514" });
  const row = async id => (await db.query("select * from products where id = $1", [id])).rows[0];
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create table products (
        id integer primary key, store_id uuid not null, currency text, price integer,
        sale_price integer, status text, description text
      );
    `);
    await db.query("insert into products values (1,$1,'CZK',23500,22000,'active','original'), (2,$1,'USD',900,null,'draft','draft')", [kariv]);
    const before = await row(1);
    await db.exec(migration);
    await db.exec(migration);
    assert.deepEqual(await row(1), before);
    await db.query("insert into products values (3,$1,'EUR',800,null,'draft','euro')", [kariv]);
    await reject("insert into products values (4,$1,'CHF',120,null,'draft','foreign')", [kariv]);
    await reject("insert into products values (4,$1,null,120,null,'draft','unknown')", [kariv]);
    await db.query("insert into products values (4,$1,'CHF',120,null,'draft','another shop')", [other]);
    await reject("update products set store_id=$1 where id=4", [kariv]);
    await db.exec("update products set status='active',price=130 where id=4");
    await db.exec("update products set description='updated' where id=1");
    await db.query("insert into products values (1,$1,'CZK',23500,22000,'active','edited') on conflict(id) do update set currency=excluded.currency, price=excluded.price, sale_price=excluded.sale_price, status=excluded.status, description=excluded.description", [kariv]);
    assert.equal((await row(1)).description, "edited");
    await reject("update products set status='active' where id in (2,3)");
    assert.equal((await row(3)).status, "draft");
    await reject("update products set price=999 where id=1");
    await reject("update products set currency='EUR' where id=1");
    await reject("update products set price=950,currency='EUR' where id=1");
    await db.exec("update products set currency='EUR',price=950,sale_price=null where id=1");
    assert.equal((await row(1)).price, 950);
  } finally {
    await db.close();
  }
});
