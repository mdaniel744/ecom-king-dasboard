export const KARIV_LISTING_ROLE = "kariv_listing_description";

export const KARIV_LISTING_GUIDE = [
  "Edit the watch listing in the requested language using its original narrative and supplied facts. Lead with a concrete detail particular to this watch. Keep the author's vocabulary, perspective and level of detail, including condition marks, service qualifications, modifications and what is included.",
  "Use first person only where the source actually speaks that way. Do not invent ownership, inspection, servicing, a business name, or a house style. Retain attributed third-party reports and uncertainty; omit conflicting specifications. Avoid stock introductions and phrases such as 'this example', 'the seller says' and 'the dealer describes'.",
  "Use the dealer's own original text as the style sample. Keep clipped workshop notes short. Preserve a personal account in its original order. For an inventory note, keep the dealer's direct wording and emphasis. Do not give every dealer a polished catalogue voice.",
  "Let the strongest supplied detail determine the opening. It might be a visible mark, a dated repair, the fit of a bracelet or an unusual accessory. Preserve the number and rhythm of paragraphs when they make sense. If only one detail is known, one sentence is enough.",
  "No fixed sequence of model, case, movement, condition and delivery. Leave routine technical data in the existing fields. Never add a feature list, summary table, FAQ, comparison section, generic conclusion or call to action. Include any specific defects even if the original title sounds positive.",
  "Return one JSON object: paragraphs is an array of prose strings. sectionTranslations is null when the existing section text is already in the requested language; otherwise translate each supplied sectionTexts string faithfully in its existing order. Keep measurements, model references and dates exact. Do not rewrite the sections, omit entries or add markup.",
].join(" ");

const introductionLabel = /^(?:this example|dieses exemplar|nabízený exemplář)\s*[:.]?$/iu;
const genericLead = /^(?:this example|dieses exemplar|nabízený exemplář|the (?:dealer|seller) (?:says|reports|lists|states|describes|notes)|der (?:händler|verkäufer|anbieter) (?:nennt|berichtet|beschreibt|gibt an)|prodejce (?:uvádí|popisuje))(?=[\s.:,]|$)/iu;

// Parse into an inert template. Retain the original headings, tables, links
// and their attributes; a model can only supply paragraph and text-node values.
export function prepareKarivListing(document: Document, html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const original: string[] = [];
  const section = template.content;
  for (const node of Array.from(section.childNodes)) {
    const tag = node.nodeName.toLowerCase();
    const text = node.textContent?.trim() ?? "";
    if (introductionLabel.test(text) && /^(h[1-6]|p)$/.test(tag)) {
      node.remove();
      continue;
    }
    // Keep even an inline photo or source link in the original DOM.
    if (!["#text", "p", "br"].includes(tag) || (node.nodeType === 1 && (node as Element).querySelector("a, img, table, ul, ol"))) break;
    if (text) original.push(text);
    node.remove();
  }
  const walker = document.createTreeWalker(section, 4); // SHOW_TEXT
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.data.trim()) nodes.push(node);
  }
  return { template, original: original.join("\n\n"), nodes, sectionTexts: nodes.map(node => node.data.trim()) };
}

export function readKarivListingResult(text: string, sections: string[]): { paragraphs: string[]; sectionTranslations: string[] | null } {
  const result = JSON.parse(text);
  const usableText = (value: unknown) => typeof value === "string" && value.trim() !== "" && !/<\/?[a-z][^>]*>/i.test(value);
  const digits = (value: string) => (value.match(/\d+/g) ?? []).sort().join(",");
  if (!Array.isArray(result?.paragraphs) || !result.paragraphs.length ||
    !result.paragraphs.every((p: unknown) => usableText(p) && !genericLead.test(String(p).trim())) ||
    !(result.sectionTranslations === null || (Array.isArray(result.sectionTranslations) &&
      result.sectionTranslations.length === sections.length &&
      result.sectionTranslations.every((v: unknown, i: number) => usableText(v) && digits(String(v)) === digits(sections[i]))))) {
    throw new Error("The listing rewrite did not preserve its sections.");
  }
  return result;
}

export function applyKarivListingResult(document: Document, html: string, generated: string, locale: string): string {
  const { template, nodes, sectionTexts } = prepareKarivListing(document, html);
  const { paragraphs, sectionTranslations } = readKarivListingResult(generated, sectionTexts);
  if (sectionTranslations) {
    nodes.forEach((node, i) => {
      node.data = node.data.replace(/\S(?:[\s\S]*\S)?/u, () => sectionTranslations[i].trim());
    });
  }
  // All saved language variants point at the same public German storefront.
  if (["de", "en", "cs"].includes(locale)) {
    for (const a of template.content.querySelectorAll("a[href]")) {
      const href = a.getAttribute("href")!;
      if (/[\\\u0000-\u001f]/.test(href)) continue;
      const internal = href.replace(/^(?:https?:)?\/\/(?:www\.)?24kariv\.com(?=\/|[?#]|$)/i, "");
      if (!/^\/(?:de|en|cs|cz)(?=\/|[?#]|$)/i.test(internal) && internal === href) continue;
      const target = internal.replace(/^\/(?:de|en|cs|cz)(?=\/|[?#]|$)/i, "").replace(/^\/+/, "");
      a.setAttribute("href", "/" + target);
    }
  }
  const opening = document.createDocumentFragment();
  for (const text of paragraphs) {
    const p = document.createElement("p");
    p.textContent = text.trim();
    opening.append(p);
  }
  template.content.prepend(opening);
  return template.innerHTML;
}
