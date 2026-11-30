# Kariv Merchant Center inventory

The shared commerce dashboard owns Google's product integration for Kariv, store `7efd71bc-0287-4f40-8a2f-1de330c49522`. The Next.js storefront reads and writes the same Supabase catalog. Deploying the storefront alone does not change what the dashboard submits.

## What the audit established

| Area | Evidence before the fix |
| --- | --- |
| Product submission | Dashboard `lib/google-merchant.ts` uses Merchant API v1 `productInputs:insert`. The dashboard also publishes RSS/XML with Google product fields in `app/api/feeds/[storeId]/google.xml/route.ts`. The storefront's `app/sitemap-products.xml/route.js` is a search sitemap. |
| Identity | The API uses `product.id` as `offerId`. The XML uses the same Supabase ID as `g:id`. The storefront's random suffix identifies a dealer listing's URL. It is generated only when creating the listing. Neither an edit nor a currency conversion generates a new UUID. |
| Languages and markets | Before the German-only change, dashboard `getMarketLocaleCombos` paired each opted-in language and the source language with a single configured market, or selected one language for each configured market when several existed. The reported error confirms attempted identities `en~DE~<uuid>` and `de~DE~<uuid>`. Two rejected attempts do not establish two accepted products. A currency is an attribute of an offer. |
| Lifecycle | The manual sync and XML emitter treated active status as in stock. The storefront changes stock and removes listings in `src/actions/orders.js` and `src/actions/products.js`. Dashboard product and family actions can also archive or delete directly. The old Google delete helper had no callers, covered only current settings, and swallowed authentication and server failures as well as 404s. |
| Seller accounting | The configured store Merchant account and primary API data source receive the offers. This integration does not create seller subaccounts. Inventory publication is the listing approval signal. Dealer submissions start as drafts. Watch authentication and dealer checkout eligibility are separate fields. |

The code cannot establish the account's assigned capacity, the number of accepted items, other subaccounts' utilization, or registrations made manually in Merchant Center. Google defines the product-limit rejection as reaching the account's available product capacity. Check the actual account quota and registered sources before attributing the error to one cause. [Google's product-limit article](https://support.google.com/merchants/answer/9727343)

## Identity and market

Keep the existing listing UUID. For both first-party and dealer inventory the intended identity is `de~DE~<existing products.id>` in Kariv's primary API data source. The same watch can be updated repeatedly under that identity. A different physical watch has its own listing UUID, even if the two watches share a model, SKU or reference. Keep German product text and its German landing page together. Additional delivery countries belong in Merchant Center's destination and shipping settings when the business actually serves them.

Google distinguishes product inputs by content language, feed label and offer ID. The processed product can take time to reflect a changed input. File-based sources must be managed separately from API inputs. [Google's product lifecycle guide](https://developers.google.com/merchant/api/guides/products/add-manage)

## Rollout in the shared dashboard

1. In the Kariv store settings, confirm the Merchant account, a primary API data source dedicated to Kariv, and the Germany market. In Merchant Center, record the current capacity, product usage and all primary sources, including any scheduled XML and automatically found products. The code cannot remove a source registered in the Merchant Center UI.
2. On the dashboard server, configure the existing Supabase and Google service credentials, `GMC_QUOTA_THRESHOLD` (default 10000), and a dedicated random `KARIV_GMC_WEBHOOK_SECRET`. In the matching Supabase project's Vault, set `dashboard_url` to the deployed **dashboard** HTTPS origin and `kariv_gmc_webhook_secret` to that same secret. Keep credentials out of the repository and command history.
3. Release the dashboard handler and install `scripts/setup-kariv-gmc-outbox.sql` in the shared database as the migration owner. It uses pg_net and pg_cron. Applying the SQL installs change capture. It does not enqueue or delete the entire existing catalog. If the hook is temporarily unreachable the queue retains the work.
4. Run bulk Google sync for **Kariv** once in the dashboard. It pages through all store rows, including inactive rows that may need removal. The UI reports queued listings. The worker reports completed Google writes separately. A normal product change wakes the worker after the database transaction commits, and a scheduled retry processes due work. Active offers are also scheduled for periodic refresh before expiration.
5. Run the read-only cleanup below. Compare the eligible Supabase count with the configured API source and the Merchant account total. Once the German API offers appear, retire any confirmed redundant **Kariv** scheduled XML source in Merchant Center. The Kariv XML endpoint returns HTTP 410. Stopping future fetches alone does not establish that previously accepted items have disappeared. Review other sources separately.

## One-time historical reconciliation

Run from the dashboard checkout with Node 24 or another supported Node runtime with native TypeScript type stripping, installed dashboard dependencies, and a server-only environment for the correct Supabase project and Google account.

```sh
node --env-file=.env.local scripts/sync-gmc-cleanup.ts
```

Review the reported account, sources, eligible watch count, skipped identities, and every proposed removal. For an approved cleanup, set an explicit ceiling appropriate to those candidates. For example, this invocation refuses to proceed if the plan exceeds 100 removals.

```sh
node --env-file=.env.local scripts/sync-gmc-cleanup.ts --apply --max-deletes=100
```

The cleanup compares every returned page of processed Google products with Kariv's inventory. It can delete confirmed orphans, unavailable watches and obsolete language/market variants from the verified Kariv API source. It leaves ambiguous ownership, other stores, local products, and external sources for review. It rechecks candidates when applying. Read failures, incomplete inventory and non-404 Google failures need investigation. Google lists processed products with their contributing primary source. Check the registrations and submitted item counts in Merchant Center as well, especially if an XML source and the API submitted the same identity. Rerun the dry-run after Google processes the changes. [Google's product list reference](https://developers.google.com/merchant/api/reference/rest/products_v1/accounts.products/list) · [Google's product deletion reference](https://developers.google.com/merchant/api/reference/rest/products_v1/accounts.productInputs/delete)

## Reading operations logs

Filter dashboard logs for `kariv_gmc_run` and `kariv_gmc_quota_exceeded`. A worker run reports successful submissions, skips, confirmed Google input deletions, inputs already absent, deferred upserts and failures. A deletion count measures distinct Google inputs, so one sold watch can produce two confirmed deletions if English and German variants existed. Manual and bulk run logs use `queued` for work accepted by the database. Configure log monitoring to notify the operator on quota alerts and recurring failures. Lower the threshold if the Merchant account's published capacity is lower than the default.
