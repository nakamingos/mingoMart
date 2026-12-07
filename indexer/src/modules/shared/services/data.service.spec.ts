import { DataService } from './data.service';

const hashId = '0x' + 'cd'.repeat(32);

function setup(responses: (() => any)[], { chainIdL1 = 1, flooredKey = null as string | null } = {}) {
  const calls: string[] = [];
  const headers: (Record<string, string> | undefined)[] = [];
  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push(url);
    headers.push(init?.headers as Record<string, string> | undefined);
    return responses[calls.length - 1]();
  }) as unknown as typeof fetch;
  return { data: new DataService({ chain: { chainIdL1 }, floored: { apiKey: flooredKey } } as any), calls, headers };
}

const flooredEthscription = {
  transactionHash: hashId, ethscriptionNumber: '42', blockNumber: '17000000',
  blockTimestamp: '2023-06-16T22:10:35.000Z', creator: '0xc', initialOwner: '0xi', currentOwner: '0xo',
  previousOwner: '0xp', contentSha: '0xsha', contentUri: 'data:,hi', mimetype: 'text/plain',
  collectionItem: { collectionSlug: 'phunks', index: 7, name: 'Phunk #7', collection: { name: 'Phunks', totalSupply: 10000 } },
};

const ok = (body: unknown) => () => ({ ok: true, status: 200, json: async () => body });
const status = (code: number) => () => ({ ok: false, status: code, json: async () => ({}) });
const fail = () => () => { throw new Error('timeout'); };

describe('DataService ethscriptions lookups', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('asks api.ethscriptions.com first', async () => {
    const { data, calls } = setup([ok({ result: { transaction_hash: hashId, ethscription_number: '7' } })]);

    expect(await data.getEthscriptionByHashId(hashId)).toEqual({ transaction_hash: hashId, ethscription_number: '7' });
    expect(calls).toEqual([`https://api.ethscriptions.com/v2/ethscriptions/${hashId}`]);
  });

  it("falls back to Floored's older API when the first fails or errors (no Floored key)", async () => {
    for (const first of [fail(), status(502)]) {
      const { data, calls } = setup([first, ok({ result: { transaction_hash: hashId } })]);

      expect(await data.getEthscriptionByHashId(hashId)).toEqual({ transaction_hash: hashId });
      expect(calls[1]).toBe(`https://ethscriptions-api.flooredape.io/ethscriptions/${hashId}`);
    }
  });

  it("asks Floored's API second when there's a key, in api.ethscriptions.com's shape", async () => {
    const { data, calls, headers } = setup([fail(), ok({ data: flooredEthscription })], { flooredKey: 'key' });

    expect(await data.getEthscriptionByHashId(hashId)).toEqual({
      transaction_hash: hashId, ethscription_number: '42', block_number: '17000000', block_timestamp: '1686953435',
      creator: '0xc', initial_owner: '0xi', current_owner: '0xo', previous_owner: '0xp', content_sha: '0xsha',
      content_uri: 'data:,hi', mimetype: 'text/plain',
      collection_item: { slug: 'phunks', collectionName: 'Phunks', name: 'Phunk #7', index: 7, totalSupply: 10000 },
    });
    expect(calls[1]).toBe(`https://api.floored.app/v1/ethscriptions/${hashId}`);
    expect(headers[1]).toEqual({ 'X-API-Key': 'key' });
  });

  it("asks Floored first when asked to, and skips it when transfers are needed", async () => {
    const first = setup([ok({ data: flooredEthscription })], { flooredKey: 'key' });
    expect((await first.data.getEthscriptionByHashId(hashId, { flooredFirst: true }))?.collection_item?.slug).toBe('phunks');
    expect(first.calls[0]).toBe(`https://api.floored.app/v1/ethscriptions/${hashId}`);

    const transfers = setup([fail(), ok({ result: { transaction_hash: hashId, ethscription_transfers: [] } })], { flooredKey: 'key' });
    await transfers.data.getEthscriptionByHashId(hashId, { withTransfers: true, flooredFirst: true });
    expect(transfers.calls).toEqual([
      `https://api.ethscriptions.com/v2/ethscriptions/${hashId}`,
      `https://ethscriptions-api.flooredape.io/ethscriptions/${hashId}`,
    ]);
  });

  it("doesn't ask the next API about something that doesn't exist", async () => {
    const { data, calls } = setup([status(404)]);

    expect(await data.getEthscriptionByHashId(hashId)).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it('tells "not inscribed" from "no API answered" by content sha', async () => {
    expect(await setup([ok({ result: { exists: true } })]).data.getEthscriptionBySha('ab')).toBe(true);
    expect(await setup([ok({ result: { exists: false } })]).data.getEthscriptionBySha('ab')).toBe(false);
    expect(await setup([fail(), fail()]).data.getEthscriptionBySha('ab')).toBeNull();
  });

  it('only looks things up on mainnet', async () => {
    const { data, calls } = setup([], { chainIdL1: 11155111 });

    expect(await data.getEthscriptionByHashId(hashId)).toBeNull();
    expect(calls).toHaveLength(0);
  });
});
