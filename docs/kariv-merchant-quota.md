# Kariv’s German Merchant Center feed

The ECOM dashboard generates a complete RSS/XML product file from Kariv’s Supabase inventory on each successful fetch. In ECOM, select **Kariv → Market → XML Feed URLs** and copy the Germany feed. The same address serves future updates.

```text
https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=de
```

## Connect the file in Merchant Center

1. In the account that owns `24kariv.com`, open **Settings → Data sources**. Check whether a scheduled Kariv Germany file already exists. If it does, update its URL and reuse it.
2. If you need a source, select **Add product source → Add products from a file** and choose the option to enter a file link. Paste the dashboard URL. Select **German**, **Germany**, and feed label **DE** where offered. Set a regular fetch schedule and save. The URL accepts an anonymous HTTPS request.
3. Request an update from the source and review its processing result. Check the fetch time, number of products read, rejected products and a sample watch’s ID, German landing page and EUR price. Google reports processing and product approval separately.
4. After Google successfully processes this file, review any former Kariv API source, duplicate scheduled files and automatically added products. Retire only confirmed redundant sources in the correct Merchant account. The dashboard cannot change sources registered separately in Google.

[Google Merchant Center Help – Add products from a file](https://support.google.com/merchants/answer/12158380)

## Which watches appear

Check **Market → XML Feed URLs → Check German feed readiness** to see the current selection. New offers require confirmed color, age group, gender and available Kariv escrow checkout. A recorded dial color is accepted. Invalid GTINs and suspected generated MPNs are omitted and flagged for review.

The shared `npm run build` does not call Kariv's database or feed audit. The 352 public offer IDs in `lib/kariv-published-offer-ids.mjs` identify the listings already in the German feed at cutover. For those IDs only, missing apparel data or an unconfigured escrow account does not withdraw the offer. Missing attributes are not fabricated. All other checks below still run on every fetch: price edits are live and sold, unpublished or unapproved inventory is withdrawn. This list grants no checkout or payment permission. Do not add new product IDs to it.

When another watch qualifies for consideration, the feed checks its dealer using `kariv_escrow_checkout_ready_dealers(uuid)`. A successful empty response excludes new offers but keeps qualifying existing ones. A failed required lookup returns retryable HTTP 503, not a partial replacement feed. When no new offer needs checking, escrow is not queried.

Before retiring the transition list, run `npm run check:kariv-escrow-rollout` with production credentials and demo mode disabled. This read-only check compares **each live offer ID** against escrow-only eligibility and fails if any would disappear. It neither changes publication nor blocks other tenants from deploying.

Kariv uses a **standard** Merchant Center account and combines watches sold by independent dealers in its scheduled German feed. Google’s marketplace rules require the receiving account structure to represent the sellers. This remains an account-level eligibility issue even for products that pass ECOM’s feed checks. [Google’s marketplace account guidance](https://support.google.com/merchants/answer/15108683)

The ECOM server defaults `KARIV_GMC_ACCOUNT_MODE` to `standard`. This continues the scheduled file with the existing dealer scope and omits `external_seller_id`. The older `unconfirmed` setting is an alias for `standard`. Offer IDs always use the original watch UUID.

Use `single-seller` **only if the receiving Merchant Center account has been confirmed to represent the specified dealer**. Set `KARIV_GMC_SINGLE_SELLER_ID` to that dealer's exact catalog assignment. Filtering by dealer leaves the dealer as the seller of record. Use `multi-seller` only for a Google-confirmed multi-seller account. That option emits a fixed public ID for each approved dealer. Confirm any preexisting dealer ID mapping with Google before enabling it.

| Field | Kariv rule |
| --- | --- |
| Identity | Each eligible watch contributes one offer. Its `g:id` is the original Supabase product UUID and survives title, SKU, slug and stock edits. |
| Publication | Only active watches belonging to a currently approved independent dealer on Kariv can appear. The latest dealer application controls approval. Unassigned watches, marketplace-owned watches and conflicting seller assignments are excluded. Offers also require positive stock and availability for sale. |
| Product data | The German landing page must have a meaningful title and description, an identified brand, a model or reference, a condition and a usable product photograph. A listing whose public URL collides with another eligible listing is excluded. Both Merchant links point directly to `https://24kariv.com/product/{slug}`. |
| Prices | The file uses the stored EUR amounts shown on the German product page. Watches priced in another currency are excluded. A qualifying sale price must be positive and lower than the regular price. |
| Missing translations | The feed uses recorded German listing copy, an explicitly German source listing, or a revision-matched reviewed German edition. A title or Merchant-specific override alone cannot qualify a product. |

Inventory changes appear in the file on its next request. Google reflects removals after its next successful fetch and processing. The dashboard’s Kariv product and bulk actions no longer push products to Google. Changing sources may leave old offers visible until their original source is retired and Google processes the change.

## Verify and troubleshoot

From the dashboard checkout, run the public feed check with dependencies installed. It checks the deployed URL without Google or Supabase credentials.

```sh
node scripts/audit-merchant-feed-languages.mjs --verify
```

With the dashboard’s Supabase credentials, add `--inventory` to compare the actual offer UUIDs, German copy, links, prices and AI attribution against the current eligible inventory. This check can verify an intentionally empty feed.

The `kariv_gmc_xml_generated` log reports the active rows scanned, offers generated and emitted, and skipped listings grouped by reason. Counts include active watches with zero stock so that canonical URL collisions are detected across the public catalog. The optional `GMC_QUOTA_THRESHOLD` defaults to 10,000 offers. A feed above capacity logs `kariv_gmc_quota_exceeded` and returns HTTP 503. A failed catalog, translation or approval lookup also returns HTTP 503. A complete snapshot with zero qualifying watches returns valid empty XML so Google can withdraw prior offers on its next successful fetch. If approved in-stock inventory exists in that snapshot, `kariv_gmc_xml_empty` records a warning.

This application threshold is independent of the capacity Google assigns to the Merchant Center account. Check capacity and other sources in Merchant Center if Google still rejects the successfully fetched offers. [Google’s product limit guidance](https://support.google.com/merchants/answer/9727343)

## Previous API installations

The file uses the dashboard's existing Supabase connection and the storefront dealer checkout migration described above. The old Kariv API worker is retired. If the former outbox was installed, its database owner can run `scripts/retire-kariv-gmc-outbox.sql` once to stop the old triggers and scheduled retries. It preserves job history and leaves other stores' integrations in place. The optional historical audit in `scripts/sync-gmc-cleanup.ts` is read-only.

## Kariv listing currency

Install `scripts/20261208120000_kariv_listing_currency.sql` in the shared Supabase project before releasing the dashboard changes. It guards direct writes and multirow updates for the Kariv store only. The migration does not rewrite existing products or orders.

New watches, new prices and newly activated listings must use EUR. Existing listings in another currency keep their stored amounts and can receive editorial updates or move to draft. To price one in EUR, enter a replacement regular price and replace or clear its old sale price. The import format accepts EUR when the currency column is omitted on a new Kariv watch. Historic watches retain their previous currency when this field is omitted.
