import { applyRanksToFile, AttributeRow, metadataRank, RarityCollection, rarityFingerprint, resolveRanks } from './collection-ranks';

const collection = (over: Partial<RarityCollection> = {}): RarityCollection => ({
  slug: 'test', rarity: 'openrarity', ignoredTraitFilters: [], ignoredTraitFiltersForCounts: [], ...over,
});

const rows: AttributeRow[] = [
  { sha: 'a', tokenId: 1, values: { Hat: 'Cap', Name: 'Alpha' } },
  { sha: 'b', tokenId: 2, values: { Hat: 'Cap', Name: 'Beta' } },
  { sha: 'c', tokenId: 3, values: { Hat: 'Crown', Name: 'Gamma', Rank: 1 } },
];

describe('resolveRanks', () => {
  it('ranks with OpenRarity, leaving out names and ranks', () => {
    expect(Object.fromEntries(resolveRanks(collection(), rows))).toEqual({ c: 1, a: 2, b: 2 });
  });

  it('leaves out traits the collection ignores', () => {
    const ranks = resolveRanks(collection({ ignoredTraitFilters: ['Hat'] }), rows);
    expect(Object.fromEntries(ranks)).toEqual({ a: 1, b: 1, c: 1 });
  });

  it('uses the metadata rank where there is one, OpenRarity elsewhere', () => {
    const ranks = resolveRanks(collection({ rarity: 'metadata' }), [
      { sha: 'a', tokenId: 1, values: { Hat: 'Cap', Rank: 7 } },
      { sha: 'b', tokenId: 2, values: { Hat: 'Cap' } },
      { sha: 'c', tokenId: 3, values: { Hat: 'Crown' } },
    ]);
    expect(Object.fromEntries(ranks)).toEqual({ a: 7, b: 2, c: 1 });
  });

  it('ranks nothing when off', () => {
    expect([...resolveRanks(collection({ rarity: 'none' }), rows).values()]).toEqual([null, null, null]);
  });
});

describe('metadataRank', () => {
  it('reads whole numbers from 0 up only', () => {
    expect(metadataRank({ Rank: 5 })).toBe(5);
    expect(metadataRank({ Rank: 0 })).toBe(0);
    expect(metadataRank({ Rank: -1 })).toBeNull();
    expect(metadataRank({ Rank: '12' })).toBe(12);
    expect(metadataRank({ Rank: 'top' })).toBeNull();
    expect(metadataRank({})).toBeNull();
  });
});

describe('applyRanksToFile', () => {
  const file = {
    a: [{ k: 'Hat', v: 'Cap' }],
    b: [{ k: 'Hat', v: 'Cap' }, { k: 'Rank', v: 99 }],
    c: [{ k: 'Hat', v: 'Crown' }, { k: 'Rank', v: 1 }],
  };

  it('sets each item\'s rank, replacing an old computed one', () => {
    const ranks = new Map([['a', 2], ['b', 2], ['c', 1]]);
    const { file: out, changed } = applyRanksToFile(file, collection(), rows, ranks);
    expect(changed).toBe(true);
    expect(out.a).toEqual([{ k: 'Hat', v: 'Cap' }, { k: 'Rank', v: 2 }]);
    expect(out.b).toEqual([{ k: 'Hat', v: 'Cap' }, { k: 'Rank', v: 2 }]);
  });

  it('keeps a metadata rank unless the collection uses OpenRarity for every item', () => {
    const ranks = new Map<string, number | null>([['a', null], ['b', null], ['c', 5]]);
    expect(applyRanksToFile(file, collection({ rarity: 'none' }), rows, ranks).file.c).toEqual(file.c);
    expect(applyRanksToFile(file, collection({ rarity: 'none' }), rows, ranks).file.b).toEqual([{ k: 'Hat', v: 'Cap' }]);
  });

  it('reports no change when the ranks are already there', () => {
    const ranks = new Map([['a', 2], ['b', 2], ['c', 1]]);
    const once = applyRanksToFile(file, collection(), rows, ranks).file;
    expect(applyRanksToFile(once, collection(), rows, ranks).changed).toBe(false);
  });
});

describe('rarityFingerprint', () => {
  it('changes with the setting, the traits and the file', () => {
    const base = rarityFingerprint(collection(), 'x', 'tag');
    expect(rarityFingerprint(collection(), 'x', 'tag')).toBe(base);
    expect(rarityFingerprint(collection({ rarity: 'metadata' }), 'x', 'tag')).not.toBe(base);
    expect(rarityFingerprint(collection(), 'y', 'tag')).not.toBe(base);
    expect(rarityFingerprint(collection(), 'x', 'tag2')).not.toBe(base);
  });
});
