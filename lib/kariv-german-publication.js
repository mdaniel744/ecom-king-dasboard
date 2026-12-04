// Shared with the Kariv ECOM feed. Inputs are listing fields and a dealer name
// resolved from current, same-store marketplace approval by the caller.
import { reviewedGermanEdition } from './reviewedGermanPublication.js';
const emptyFact = /^(?:-|–|—|n\/?a|none|null|unknown|unbekannt|nicht angegeben|nicht bekannt|tbd|test|placeholder)$/iu;
const placeholderImage = /(?:^|\/)(?:placeholder|no[-_]?image|image[-_]?missing|default[-_]?watch)(?:[._/-]|$)/iu;
const germanProse = /\b(?:der|die|das|den|dem|des|diese[rsnm]?|eine?[rsmn]?|keine?[rsmn]?|ist|sind|mit|und|aus|ohne|zum|zur|für|wurde|wird|bei|liegt|hat|trägt|zeigen|befindet|verkauf|neuwertig|ungetragen|getragen|gebraucht|zustand|lieferumfang|uhr|papieren?|zifferblatt|armband|gehäuse|lünette|kaliber|edelstahl|saphirglas|revision|garantie|vollständig)\b/iu;
const foreignSalesPhrase = /\b(?:this (?:example|watch)|in (?:excellent|mint|good|like new) condition|with (?:original |box and |original box)|these watches|tyto hodinky|hodinky (?:jsou|s původní))\b/iu;
const placeholderCopy = /(?:lorem ipsum|beschreibung (?:folgt|in bearbeitung)|weitere (?:informationen|details) folgen)/iu;

function text(value) {
  return typeof value === 'string' ? value.replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, ' ')
    .replace(/<[^>]*>/gu, ' ').replace(/&(?:nbsp|#160|#x0*a0);/giu, ' ')
    .replace(/&(amp|quot|apos|auml|Auml|ouml|Ouml|uuml|Uuml|szlig);/gu, (_, name) =>
      ({ amp: '&', quot: '"', apos: "'", auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', szlig: 'ß' })[name])
    .replace(/\s+/gu, ' ').trim() : '';
}

function fact(value) {
  const cleaned = text(value);
  return cleaned && !emptyFact.test(cleaned) ? cleaned : '';
}

function usableImage(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
      && url.pathname !== '/' && !placeholderImage.test(url.pathname);
  } catch {
    return false;
  }
}

export function listingSourceLocale(row) {
  const declared = [row.source_locale, row.source_language, row.language].filter(Boolean)
    .map(value => String(value).trim().toLowerCase().split(/[-_]/)[0]);
  return declared.length && declared.every(value => value === declared[0]) ? declared[0] : '';
}

export function germanPublicationDecision(product) {
  if (product?.isPublished !== true) return { reason: 'inactive' };
  if (!product.dealerId || !fact(product.dealerName)) return { reason: 'unverified_dealer' };
  const sourceIsGerman = /^de(?:[-_]|$)/iu.test(product.sourceLocale || '');
  const reviewed = reviewedGermanEdition(product);
  const title = fact(product.productTitle_de) || reviewed?.title || (sourceIsGerman && fact(product.productTitle));
  if (!title || !/\p{L}/u.test(title) || foreignSalesPhrase.test(title)) return { reason: 'missing_german_title' };
  const description = text(product.productDescription_de) ? product.productDescription_de
    : reviewed?.description || (sourceIsGerman ? product.productDescription : '');
  const plain = fact(description);
  const words = (value) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  const repeated = new Set(words(title));
  // Model names may be international. The description must add meaningful
  // German text beyond the title, markup or a stock placeholder.
  if (!plain || !germanProse.test(plain) || placeholderCopy.test(plain)
      || new Set(words(plain).filter(word => !repeated.has(word))).size < 4) {
    return { reason: 'missing_german_description' };
  }
  if (!fact(product.brand) || !(fact(product.referenceNumber) || fact(product.model))
      || !(fact(product.condition) || fact(product.merchantCondition))) return { reason: 'missing_watch_facts' };
  const images = Array.isArray(product.productImages) ? [...new Set(product.productImages.filter(usableImage))] : [];
  if (!images.length) return { reason: 'missing_image' };
  return { reason: null, title, description, images };
}
