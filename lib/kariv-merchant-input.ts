import type { loadKarivFeedInventory } from "./kariv-feed-inventory.ts";
import { karivProductUrl } from "./kariv-product-url.ts";
import { merchantApparelApiAttributes } from "./merchant-apparel.ts";

type Offers = Awaited<ReturnType<typeof loadKarivFeedInventory>>["offers"];
type KarivOffer = NonNullable<ReturnType<Offers["get"]>>;

function euroPrice(amount: number) {
  return { amountMicros: String(Math.round(amount * 1_000_000)), currencyCode: "EUR" };
}

function generatedText(content: string) {
  return { digitalSourceType: "TRAINED_ALGORITHMIC_MEDIA", content };
}

/** Serialize one eligible offer from the German feed, preserving its public identity and copy. */
export function karivMerchantInput(offer: KarivOffer, brand: string, productType?: string | null) {
  const { product, text, identifiers, externalSellerId, apparel } = offer;
  const link = karivProductUrl(product, text.slug);
  // Compare the same two-decimal amounts displayed in the XML feed before converting to micros.
  const price = Number(product.price!.toFixed(2));
  const sale = product.sale_price ? Number(product.sale_price.toFixed(2)) : 0;

  return {
    offerId: product.id,
    contentLanguage: "de",
    feedLabel: "DE",
    productAttributes: {
      ...(externalSellerId && { externalSellerId }),
      ...(text.generatedTitle ? { structuredTitle: generatedText(text.name) } : { title: text.name }),
      ...(text.generatedDescription
        ? { structuredDescription: generatedText(text.description) }
        : { description: text.description }),
      link,
      canonicalLink: link,
      imageLink: product.images[0],
      additionalImageLinks: product.images.slice(1, 10),
      availability: "IN_STOCK",
      condition: product.condition.toUpperCase(),
      price: euroPrice(price),
      ...(sale > 0 && sale < price && { salePrice: euroPrice(sale) }),
      ...(product.family_id && { itemGroupId: product.family_id }),
      ...(product.google_product_category && { googleProductCategory: product.google_product_category }),
      ...(productType && { productTypes: [productType] }),
      brand,
      ...(identifiers.gtin && { gtins: [identifiers.gtin] }),
      ...(identifiers.mpn && { mpn: identifiers.mpn }),
      ...(identifiers.identifierExists === "yes" && { identifierExists: true }),
      ...merchantApparelApiAttributes(apparel),
    },
  };
}
