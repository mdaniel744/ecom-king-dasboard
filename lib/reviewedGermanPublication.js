// The dealer supplied English copy for this specific revision. Its German edition
// was reviewed against the watch, original description and photographs.
const reviewed = {
  "575c93e1-daf8-4351-aa77-c3a3cd1c7c49": {
    "fingerprint": "9faa3d20b816a1c7",
    "title": "Rolex Daytona 116500LN Panda mit zwölf Gliedern im Oyster Band",
    "description": "<p>Diese Daytona hat ein weißes Zifferblatt mit schwarzen Zählerringen, eine schwarze Cerachrom Lünette und ein 40 mm großes Oystersteel Gehäuse. Der automatische Chronograph wird vom Kaliber 4130 angetrieben. Zum dreireihigen Oyster Band mit Oysterlock Schließe gehören laut Verkäufer alle zwölf Glieder.</p><p>Der Verkäufer beschreibt nur geringe Tragespuren. Er hat die Uhr nach eigenen Angaben auf einer Zeitwaage und über mehrere Tage am Handgelenk geprüft. Einen Messwert nennt er nicht.</p><p>Die ursprüngliche Garantiekarte fehlt. Nach Aussage des Verkäufers wurde ihm anhand der Seriennummer der 5. April 2018 als Datum des Erstkaufs genannt. Welche Unterlagen heute beiliegen, sollte er einzeln bestätigen.</p>"
  }
};

function editionFingerprint(p) {
  const fields = ['productTitle', 'shortDescription', 'productDescription'];
  const values = [p.updated_date, p.dealerId, p.brandId, p.collectionId, p.referenceNumber,
    ...fields.map(f => p[f + '_en'] || p[f] || ''), ...fields.map(f => p[f + '_de'] || ''),
    ...Object.entries(p.attributes || {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flat(),
    ...(p.productImages || [])];
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(JSON.stringify(values))) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  }
  return hash.toString(16);
}

export function reviewedGermanEdition(product) {
  const entry = reviewed[product?.id];
  return entry && editionFingerprint(product) === entry.fingerprint ? entry : null;
}
