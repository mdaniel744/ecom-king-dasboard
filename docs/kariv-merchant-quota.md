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

| Field | Kariv rule |
| --- | --- |
| Identity | Each eligible listing contributes one `g:id`, its existing Supabase product UUID. Edits preserve that ID. First-party and dealer listings use the same rule. |
| Publication | The listing must be active with positive stock and available for sale. Drafts, sold, reserved, archived and deleted listings are excluded. |
| Product data | The file requires usable German listing text, a positive price, a supported condition and an HTTP(S) product image. German landing pages point to `https://24kariv.com/de/product/…`. |
| Prices | The file uses the stored EUR amounts shown on the German product page. Watches priced in another currency are excluded. A qualifying sale price must be positive and lower than the regular price. |
| Missing translations | An individual watch missing German content is skipped while the other translated watches remain available. If all otherwise eligible watches lack the required German content, the fetch returns HTTP 503 so Google can retry. |

Inventory changes appear in the file on its next request. Google reflects removals after its next successful fetch and processing. The dashboard’s Kariv product and bulk actions no longer push products to Google. Changing sources may leave old offers visible until their original source is retired and Google processes the change.

## Verify and troubleshoot

From the dashboard checkout, run the public feed check with dependencies installed. It checks the deployed URL without Google or Supabase credentials.

```sh
node scripts/audit-merchant-feed-languages.mjs --verify
```

The `kariv_gmc_xml_generated` log event reports the number of rows scanned after the active/stock database filter, offers generated, offers emitted, skips and exclusions for missing translations or a different currency. The optional `GMC_QUOTA_THRESHOLD` environment variable defaults to 10,000 offers. A feed above that threshold logs `kariv_gmc_quota_exceeded` and returns HTTP 503. A failed inventory or translation read also yields a failed fetch so that an incomplete file cannot replace the catalog. If stock exists but every available listing fails a feed requirement, the endpoint records `kariv_gmc_xml_empty` and returns HTTP 503. When the store has genuinely sold out, it returns valid XML with zero items.

This application threshold is independent of the capacity Google assigns to the Merchant Center account. Check capacity and other sources in Merchant Center if Google still rejects the successfully fetched offers. [Google’s product limit guidance](https://support.google.com/merchants/answer/9727343)

## Previous API installations

The file uses the dashboard’s existing Supabase connection. It requires no Merchant API credential, webhook secret or new SQL installation. The old Kariv worker endpoint is retired. If the former outbox was installed, its database owner can run `scripts/retire-kariv-gmc-outbox.sql` once to stop the old triggers and scheduled retries. It preserves job history and leaves other stores’ integrations in place. The optional historical audit in `scripts/sync-gmc-cleanup.ts` is read-only.
