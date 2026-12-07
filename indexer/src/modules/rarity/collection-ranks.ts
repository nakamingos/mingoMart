import { createHash } from 'crypto';

import { rankOpenRarity, RarityToken } from './openrarity';

/**
 * Where a collection's ranks come from (collections."rarity"):
 * - none: no rank (an item keeps a "Rank" from its metadata, if it has one)
 * - openrarity: computed with OpenRarity
 * - metadata: the metadata's "Rank", or OpenRarity's for items without one
 */
export type RarityMode = 'none' | 'openrarity' | 'metadata';

/** Bump to recompute every collection after changing how ranks are worked out */
export const RARITY_ALGORITHM_VERSION = 'openrarity-1.0-compat:2';

/** Traits that never count toward rarity, besides the collection's ignored ones */
const ALWAYS_EXCLUDED = ['Name', 'Description', 'Rank'];

export interface RarityCollection {
  slug: string;
  rarity: RarityMode;
  ignoredTraitFilters?: string[] | null;
  ignoredTraitFiltersForCounts?: string[] | null;
}

export interface AttributeRow {
  sha: string;
  tokenId: number | string | null;
  values: Record<string, unknown> | null;
}

/** An item in the site's attributes file (data/<slug>_attributes.json) */
export interface AttributeEntry {
  k: string;
  v: unknown;
}
export type AttributesFile = Record<string, AttributeEntry[]>;

/** Trait names left out of OpenRarity: names, descriptions, ranks, and what the collection ignores */
export function excludedTraits(collection: RarityCollection): Set<string> {
  return new Set(
    [...ALWAYS_EXCLUDED, ...(collection.ignoredTraitFilters ?? []), ...(collection.ignoredTraitFiltersForCounts ?? [])]
      .map((name) => name.trim().toLowerCase()),
  );
}

/** A trait value as text for OpenRarity; several values (a multi-value trait) become one combination */
function traitText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) {
    const parts = value.map(traitText).filter((part): part is string => part !== null).sort();
    return parts.length ? parts.join(', ') : null;
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * The metadata's own rank for an item, if it has a usable one. 0 counts: some collections rank
 * their 1 of 1s and honoraries 0, above #1.
 */
export function metadataRank(values: Record<string, unknown> | null): number | null {
  const raw = values?.['Rank'];
  const rank = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
  return Number.isInteger(rank) && rank >= 0 ? rank : null;
}

/** OpenRarity ranks by sha */
export function openRarityRanks(rows: AttributeRow[], excluded: Set<string>): Map<string, number> {
  // Items are told apart by number, which also breaks ties; by sha if numbers are missing or repeat
  const numbers = rows.map((row) => (row.tokenId === null || row.tokenId === undefined ? null : String(row.tokenId)));
  const useNumbers = numbers.every((n) => n !== null) && new Set(numbers).size === numbers.length;

  const tokens: RarityToken[] = rows.map((row, i) => {
    const traits: Record<string, string> = {};
    for (const [name, value] of Object.entries(row.values ?? {})) {
      if (excluded.has(name.trim().toLowerCase())) continue;
      const text = traitText(value);
      if (text !== null) traits[name] = text;
    }
    return { id: useNumbers ? numbers[i]! : row.sha, traits };
  });

  const shaById = new Map(tokens.map((token, i) => [token.id, rows[i].sha]));
  return new Map(rankOpenRarity(tokens).map((result) => [shaById.get(result.id)!, result.rank]));
}

/** Each item's rank under the collection's setting, by sha (null: no rank) */
export function resolveRanks(collection: RarityCollection, rows: AttributeRow[]): Map<string, number | null> {
  const ranks = new Map<string, number | null>();
  if (collection.rarity === 'none') {
    for (const row of rows) ranks.set(row.sha, null);
    return ranks;
  }

  const computed = openRarityRanks(rows, excludedTraits(collection));
  for (const row of rows) {
    const fromMetadata = collection.rarity === 'metadata' ? metadataRank(row.values) : null;
    ranks.set(row.sha, fromMetadata ?? computed.get(row.sha) ?? null);
  }
  return ranks;
}

/**
 * The attributes file with each item's "Rank" set to its rank. A "Rank" from the item's own
 * metadata stays as it is, unless the collection uses OpenRarity for every item.
 */
export function applyRanksToFile(
  file: AttributesFile,
  collection: RarityCollection,
  rows: AttributeRow[],
  ranks: Map<string, number | null>,
): { file: AttributesFile; changed: boolean } {
  const valuesBySha = new Map(rows.map((row) => [row.sha, row.values]));
  const out: AttributesFile = {};
  let changed = false;

  for (const [sha, entries] of Object.entries(file)) {
    const ownRank = valuesBySha.get(sha)?.['Rank'] !== undefined;
    if (ownRank && collection.rarity !== 'openrarity') {
      out[sha] = entries;
      continue;
    }

    const rank = ranks.get(sha) ?? null;
    const next = entries.filter((entry) => entry.k !== 'Rank');
    if (rank !== null) next.push({ k: 'Rank', v: rank });

    const before = entries.filter((entry) => entry.k === 'Rank').map((entry) => entry.v);
    if (before.length !== (rank === null ? 0 : 1) || (rank !== null && before[0] !== rank)) changed = true;
    out[sha] = next;
  }
  return { file: out, changed };
}

/** Changes whenever the inputs to a collection's ranks change */
export function rarityFingerprint(
  collection: RarityCollection,
  attributesFingerprint: string,
  fileTag: string | null,
): string {
  return createHash('sha256').update(JSON.stringify([
    RARITY_ALGORITHM_VERSION,
    collection.rarity,
    [...excludedTraits(collection)].sort(),
    attributesFingerprint,
    fileTag,
  ])).digest('hex');
}
