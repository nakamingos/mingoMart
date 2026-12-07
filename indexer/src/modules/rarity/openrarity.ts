/**
 * OpenRarity 1.0 ranking (https://github.com/OpenRarity/open-rarity, Apache-2.0): its
 * "compatibility path", used for collections without a creator rarity config. This follows
 * SPEC.md and the reference TypeScript scorer (typescript/src/index.ts):
 *
 * - Trait names and values are trimmed and lowercased.
 * - A token without a trait has an implicit null value, counted like any other value.
 * - A synthetic "meta_trait:trait_count" trait holds how many traits a token has (empty and
 *   "none" values don't count toward it).
 * - A token's score is the sum of -log2(p) over every trait type, divided by the collection's
 *   entropy.
 * - Tokens are ordered by how many one-of-a-kind trait values they have, then by score, then by
 *   token ID. Ranks are competition ranks (1, 2, 2, 4): nearly equal scores share a rank.
 */

export const TRAIT_COUNT = 'meta_trait:trait_count';

export interface RarityToken {
  /** A unique ID; numeric IDs break ties in numeric order */
  id: string;
  /** Trait name → value. Leave out traits that shouldn't count. */
  traits: Record<string, string>;
}

export interface RarityResult {
  id: string;
  score: number;
  rank: number;
  uniqueTraitCount: number;
}

// Python's Unicode whitespace set, as the reference scorer trims
const WHITESPACE = '[\\u0009-\\u000d\\u001c-\\u0020\\u0085\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]+';
const TRIM = new RegExp(`^${WHITESPACE}|${WHITESPACE}$`, 'g');
const normalize = (text: string) => text.replace(TRIM, '').toLowerCase();

/** Every token's OpenRarity score and rank, best rank first */
export function rankOpenRarity(tokens: RarityToken[]): RarityResult[] {
  if (!tokens.length) return [];

  const prepared = tokens.map((token, index) => {
    const values = new Map<string, string>();
    for (const [name, value] of Object.entries(token.traits)) values.set(normalize(name), normalize(value));
    let traitCount = 0;
    for (const [name, value] of values) {
      if (name !== TRAIT_COUNT && value !== '' && value !== 'none') traitCount++;
    }
    values.set(TRAIT_COUNT, String(traitCount));
    return { id: token.id, index, values };
  });

  const ids = new Set<string>();
  for (const token of prepared) {
    if (ids.has(token.id)) throw new TypeError(`Duplicate token ID: ${token.id}`);
    ids.add(token.id);
  }

  const frequencies = new Map<string, Map<string, number>>();
  for (const token of prepared) {
    for (const [name, value] of token.values) {
      const counts = frequencies.get(name) ?? new Map<string, number>();
      counts.set(value, (counts.get(value) ?? 0) + 1);
      frequencies.set(name, counts);
    }
  }

  const total = prepared.length;
  let entropy = 0;
  const missingCounts = new Map<string, number>();
  for (const [name, counts] of frequencies) {
    let present = 0;
    for (const count of counts.values()) {
      present += count;
      const p = count / total;
      entropy -= p * Math.log2(p);
    }
    if (present < total) {
      const missing = total - present;
      missingCounts.set(name, missing);
      const p = missing / total;
      entropy -= p * Math.log2(p);
    }
  }
  if (entropy === 0) entropy = 1;

  const results = prepared.map((token) => {
    let points = 0;
    let unique = 0;
    for (const [name, counts] of frequencies) {
      const value = token.values.get(name);
      const count = value === undefined ? missingCounts.get(name)! : counts.get(value)!;
      points += Math.log2(total / count);
      if (value !== undefined && count === 1) unique++;
    }
    return { id: token.id, index: token.index, score: points / entropy, rank: 0, uniqueTraitCount: unique };
  });

  results.sort((a, b) =>
    b.uniqueTraitCount - a.uniqueTraitCount
    || b.score - a.score
    || compareIds(a.id, b.id)
    || a.index - b.index
  );
  for (let i = 0; i < results.length; i++) {
    const previous = results[i - 1];
    results[i].rank = previous && nearlyEqual(results[i].score, previous.score) ? previous.rank : i + 1;
  }
  return results.map(({ id, score, rank, uniqueTraitCount }) => ({ id, score, rank, uniqueTraitCount }));
}

function nearlyEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b));
}

/** Numeric IDs first, in numeric order; then the rest by code point */
function compareIds(a: string, b: string): number {
  const aNumeric = /^[0-9]+$/.test(a);
  const bNumeric = /^[0-9]+$/.test(b);
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  if (aNumeric && bNumeric) {
    const left = BigInt(a);
    const right = BigInt(b);
    if (left !== right) return left < right ? -1 : 1;
  }
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d) return d;
  }
  return x.length - y.length;
}
