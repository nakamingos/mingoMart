import { getEventKey, getInputEventId, getLogEventId, isLegacyEventId } from './event-id';

const TX = '0x' + 'AB'.repeat(32);
const ITEM = '0x' + 'CD'.repeat(32);
const OTHER_ITEM = '0x' + 'EF'.repeat(32);
const txn = { hash: TX, transactionIndex: 138 };

describe('event IDs', () => {
  it("are lowercase and only use what's on-chain", () => {
    expect(getLogEventId(txn, 298, ITEM)).toBe(`${TX}-138-log-000298-${ITEM}`.toLowerCase());
    expect(getInputEventId(txn, ITEM)).toBe(`${TX}-138-input-${ITEM}`.toLowerCase());
  });

  it("are different for each log, and each item in a log", () => {
    const ids = [getLogEventId(txn, 0, ITEM), getLogEventId(txn, 1, ITEM), getLogEventId(txn, 0, OTHER_ITEM), getInputEventId(txn, ITEM)];
    expect(new Set(ids).size).toBe(4);
  });

  it('are the same whether the log index is a number or hex text', () => {
    expect(getLogEventId(txn, '0x42' as any, ITEM)).toBe(getLogEventId(txn, 66, ITEM));
    expect(getLogEventId(txn, BigInt(66), ITEM)).toBe(getLogEventId(txn, 66, ITEM));
  });

  it('sort in log order', () => {
    const ids = [1000, 9, 298].map((logIndex) => getLogEventId(txn, logIndex, ITEM));
    expect([...ids].sort()).toEqual([ids[1], ids[2], ids[0]]);
  });

  it('can be told apart from old IDs', () => {
    expect(isLegacyEventId(`${TX}-138-3`)).toBe(true);
    expect(isLegacyEventId(getLogEventId(txn, 3, ITEM))).toBe(false);
    expect(isLegacyEventId(getInputEventId(txn, ITEM))).toBe(false);
  });
});

describe('getEventKey', () => {
  const event = { txHash: TX, hashId: ITEM, type: 'wrapped', venue: 'emblem-vault', from: '0xA', to: '0xB' };

  it('ignores letter case', () => {
    expect(getEventKey(event)).toBe(getEventKey({ ...event, txHash: TX.toLowerCase(), from: '0xa' }));
  });

  it('changes with each part of the event', () => {
    for (const change of [{ txHash: '0x1' }, { hashId: '0x1' }, { type: 'transfer' }, { venue: null }, { from: '0x1' }, { to: '0x1' }]) {
      expect(getEventKey({ ...event, ...change })).not.toBe(getEventKey(event));
    }
  });
});
