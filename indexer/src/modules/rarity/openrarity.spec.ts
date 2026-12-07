import { rankOpenRarity } from './openrarity';

const rank = (tokens: { id: string; traits: Record<string, string> }[]) =>
  Object.fromEntries(rankOpenRarity(tokens).map((r) => [r.id, r.rank]));

describe('rankOpenRarity', () => {
  it('ranks rarer trait values higher', () => {
    expect(rank([
      { id: '1', traits: { Hat: 'Cap' } },
      { id: '2', traits: { Hat: 'Cap' } },
      { id: '3', traits: { Hat: 'Cap' } },
      { id: '4', traits: { Hat: 'Crown' } },
      { id: '5', traits: { Hat: 'Crown' } },
    ])).toEqual({ '4': 1, '5': 1, '1': 3, '2': 3, '3': 3 });
  });

  it('puts one-of-a-kind values first, gives equal scores a shared (competition) rank', () => {
    const results = rankOpenRarity([
      { id: '1', traits: { Hat: 'Cap', Eyes: 'Blue' } },
      { id: '2', traits: { Hat: 'Cap', Eyes: 'Blue' } },
      { id: '3', traits: { Hat: 'Crown', Eyes: 'Blue' } },
      { id: '4', traits: { Hat: 'Cap', Eyes: 'Red' } },
    ]);
    expect(results.map((r) => r.id)).toEqual(['3', '4', '1', '2']);
    expect(results.map((r) => r.rank)).toEqual([1, 1, 3, 3]);
    expect(results[0].uniqueTraitCount).toBe(1);
  });

  it('counts a missing trait as its own value, and how many traits an item has', () => {
    // Only #3 lacks a hat, and it's the only one with one trait
    const results = rankOpenRarity([
      { id: '1', traits: { Hat: 'Cap', Eyes: 'Blue' } },
      { id: '2', traits: { Hat: 'Cap', Eyes: 'Blue' } },
      { id: '3', traits: { Eyes: 'Blue' } },
    ]);
    expect(results[0]).toEqual(expect.objectContaining({ id: '3', rank: 1, uniqueTraitCount: 1 }));
  });

  it('ignores case and surrounding spaces', () => {
    expect(rank([
      { id: '1', traits: { Hat: 'Cap' } },
      { id: '2', traits: { ' hat ': 'cap ' } },
    ])).toEqual({ '1': 1, '2': 1 });
  });

  it('breaks ties by number, and handles empty collections', () => {
    expect(rankOpenRarity([
      { id: '10', traits: { Hat: 'Cap' } },
      { id: '9', traits: { Hat: 'Cap' } },
    ]).map((r) => r.id)).toEqual(['9', '10']);
    expect(rankOpenRarity([])).toEqual([]);
  });

  it('rejects repeated IDs', () => {
    expect(() => rankOpenRarity([{ id: '1', traits: {} }, { id: '1', traits: {} }])).toThrow('Duplicate');
  });
});
