// The shared dashboard writes database column names; the storefront's older
// editor writes UI names. Both describe the same localized fields.
const aliases = { name: 'productTitle', description: 'productDescription', short_description: 'shortDescription' };

function timestamp(row) {
  return Date.parse(row.updated_at) || Date.parse(row.created_at) || 0;
}

function compareRank(left, right) {
  for (let index = 0; index < left.length; index++) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

export function selectProductTranslationRows(rows) {
  const chosen = new Map();
  for (const row of rows) {
    if (!row.entity_id || !row.field_name || typeof row.value !== 'string' || !row.value.trim()) continue;
    const locale = String(row.locale || '').trim().toLowerCase().split(/[-_]/)[0];
    if (!['de', 'en', 'cs'].includes(locale)) continue;
    const field = aliases[row.field_name] || row.field_name;
    const key = JSON.stringify([row.entity_id, field, locale]);
    const previous = chosen.get(key);
    // Prefer the most recently saved non-empty translation. On legacy rows
    // without timestamps, prefer the shared dashboard's database field name.
    const rank = [timestamp(row), aliases[row.field_name] ? 1 : 0, row.field_name, row.value];
    if (!previous || compareRank(rank, previous.rank) > 0) chosen.set(key, { row, field, locale, rank });
  }

  return Array.from(chosen.values());
}
