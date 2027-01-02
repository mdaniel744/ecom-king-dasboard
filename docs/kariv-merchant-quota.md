# Kariv Merchant Center feeds

In ECOM, select **Kariv → Market → XML Feed URLs**. Each address serves a current XML snapshot of the eligible inventory. Choose the content language that matches the file. Delivery remains **Germany (DE)** and prices are in **EUR** for every language. Selecting French, for example, links shoppers to the French storefront and does not enable delivery to France.

| Language | XML source | Storefront |
| --- | --- | --- |
| German (de) | [German XML](https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=de) | `24kariv.com/` |
| English (en) | [English XML](https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=en) | `24kariv.com/en` |
| Czech (cs) | [Czech XML](https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=cs) | `24kariv.com/cs` |
| French (fr) | [French XML](https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=fr) | `24kariv.com/fr` |
| Spanish (es) | [Spanish XML](https://mycontainergmbh.com/api/feeds/7efd71bc-0287-4f40-8a2f-1de330c49522/google.xml?market=DE&locale=es) | `24kariv.com/es` |

**Check the offer count and the receiving account before scheduling.** The XML files include eligible watches even when direct API sync is paused. If a URL is already connected, Google can import those offers on its next fetch. A successfully fetched empty file can remove offers from an existing source.

## Set up an API data source in ECOM

In **Market → Google Merchant Center**, enter the 24Kariv **Merchant Center ID** and **API Data Source ID** for an existing primary API product source. Select **Save API settings**, then **Check connection**. The check reads the saved source with ECOM's Google service account and checks its German market settings. An unrestricted primary API source is also supported.

This setup leaves XML publishing, marketplace eligibility and product languages unchanged. It does not send products, create sources or switch off a scheduled fetch. Clear both fields and select **Remove saved IDs** to remove the link from ECOM.

## Sync eligible watches to the API source

In **Market → Google Merchant Center → Product sync**, select **Check products**. ECOM compares the current eligible inventory with Google's processed German online products. **In this Google source** is a count of products Google has processed for the selected source. Approval and advertising eligibility are separate. A single watch can have multiple blockers.

When the seller account and checkout are ready, select **Sync eligible watches**. Keep the page open during the sync. ECOM refreshes the inventory and source ownership for every group of up to five. It only submits eligible German offers, skips conflicting primary sources and never deletes offers. Use **Retry remaining** for incomplete batches. **Refresh counts** reads the processed products again after Google has had time to process them.

This is a manual sync. Run it again after catalog changes. Review stale offers separately in Merchant Center. Use either the German XML file or the German API source for the same German offers. Publishing an XML address does not change existing API settings.

## Connect files in Merchant Center

1. In the account that owns `24kariv.com`, open **Settings → Data sources**. Check the current sources for each language. Reuse an existing scheduled file for that language where possible.
2. Open the XML address and verify it contains eligible watches. For a new language, select **Add product source → Add products from a file** and enter the file URL. Match the language to the table, choose **Germany** and use **DE** as the feed label where offered. Set the fetch schedule and save. Each URL supports anonymous HTTPS requests.
3. Request an update from each source. Check the processed and rejected product counts, sample offer IDs, landing page language and EUR prices. Processing and product approval are separate.
4. Review any redundant sources in Merchant Center before making changes. ECOM does not remove previously registered sources.

[Google Merchant Center Help – Add products from a file](https://support.google.com/merchants/answer/12158380)

## Which watches appear

Check **Market → XML Feed URLs → Check German feed readiness** for current eligibility. Every offer needs color, age group, gender and a dealer with an active checkout route. The 352 historical offer IDs have no exemption. An address in place of a seller name must be corrected and verified before publication. The feed uses case material and dial color ahead of ambiguous import fields. Only the disputed IW500107 listing (cacafa00-9e0f-40e9-b67e-57fe011aad36) and Q622656J listing (4cacce1b-7463-46c9-846a-b97e0841a87a) have manual description holds. Other watches with the same references remain eligible if they pass the usual checks. Remove each hold only once the source record, landing page and Merchant copy have been reconciled.

In the default `standard` mode and legacy `unconfirmed` mode, direct Merchant API sync remains paused. The five XML files include eligible offers with a stable, hashed `g:external_seller_id` for each dealer. Each dealer has the same public ID in every language. Google may reject marketplace offers in a standard account. Publishing XML does not convert the account or establish Google approval. [Google's marketplace account guidance](https://support.google.com/merchants/answer/15108683)

The XML feed and Merchant API both check `kariv_invoice_checkout_ready_dealers` for each dealer's ability to accept an invoice order. The storefront separately verifies bank details before releasing payment instructions or collecting funds.

Run `node scripts/audit-merchant-feed-languages.mjs --invoice-rollout` with the intended production configuration to compare published offer IDs to the new selection before deployment. This read-only check fails if current offers would disappear. The shared build does not perform live checks. An incomplete checkout lookup causes a retryable HTTP 503. A successful check with no eligible sellers returns empty RSS.

Use `single-seller` **only if the receiving Merchant Center account has been confirmed to represent the specified dealer**. Set `KARIV_GMC_SINGLE_SELLER_ID` to that dealer's exact catalog assignment. XML then includes only that dealer's eligible watches and omits `g:external_seller_id`. Use `multi-seller` only for a Google-confirmed multi-seller account. This keeps the same public IDs in XML and enables seller-identified API sync. Confirm any preexisting dealer ID mapping with Google before enabling it.

| Field | Kariv rule |
| --- | --- |
| Identity | Each eligible watch contributes one offer. Its `g:id` is the original Supabase product UUID and survives title, SKU, slug and stock edits. |
| Publication | Only active watches belonging to a currently approved independent dealer on Kariv can appear. The latest dealer application controls approval. Unassigned watches, marketplace-owned watches and conflicting seller assignments are excluded. Offers also require positive stock and availability for sale. |
| Product data | The German landing page must have a meaningful title and description, an identified brand, a model or reference, a condition and a usable product photograph. A listing whose public URL collides with another eligible listing is excluded. Both Merchant links use the same product slug. The German URL is `https://24kariv.com/product/{slug}`. Other languages use `https://24kariv.com/{locale}/product/{slug}`. |
| Prices | All files use the same stored EUR amounts shown on the product pages. Watches priced in another currency are excluded. A qualifying sale price must be positive and lower than the regular price. |
| Missing translations | The feed uses recorded German listing copy, an explicitly German source listing, or a revision-matched reviewed German edition. A title or Merchant-specific override alone cannot qualify a product. Other editions use localized watch facts and can omit an offer when its facts cannot be localized reliably. |

Inventory changes appear in the file on its next request. Google reflects removals after its next successful fetch and processing. The dashboard’s Kariv product and bulk actions no longer push products to Google. Changing sources may leave old offers visible until their original source is retired and Google processes the change.

## Verify and troubleshoot

With project dependencies installed, run the public check from the ECOM project directory. It checks the five language files, seller IDs, the default German URL and unsupported market and language combinations without Google or Supabase credentials. For a single-seller deployment, set `KARIV_GMC_ACCOUNT_MODE=single-seller` in the shell before running this check.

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
