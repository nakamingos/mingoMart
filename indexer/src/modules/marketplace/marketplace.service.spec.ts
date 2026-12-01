jest.mock('fs/promises', () => ({ mkdir: jest.fn(), writeFile: jest.fn() }));
// The real modules pull in Supabase/config at import time; the service only needs their shapes.
jest.mock('@/modules/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('@/config/config.service', () => ({ AppConfigService: class {} }));

import { encodeEventTopics, encodeAbiParameters } from 'viem';

import { marketL1 } from '@/abi';
import { FLOORED_MARKET_ADDRESS_L1 as FLOORED } from '@/modules/external-venues/external-venues.constants';
import { EventVenue } from '@/modules/storage/models/db';
import { MarketplaceService } from './marketplace.service';

const MARKET = '0x00000000000000000000000000000000000000aa';
const HASH = '0x' + '11'.repeat(32);
const SELLER = '0x000000000000000000000000000000000000000b';
const ATTACKER = '0x000000000000000000000000000000000000000c';
const BUYER = '0x000000000000000000000000000000000000000d';
const RELAYER = '0x000000000000000000000000000000000000000e';

type Item = { hashId: string; owner: string; prevOwner: string | null };
type Listing = { hashId: string; listedBy: string; minValue: string; toAddress: string };

/** In-memory stand-in for the bits of StorageService the market handler uses. */
class FakeStorage {
  items = new Map<string, Item>();
  /** Mingo Mart listings, by hashId. */
  listings = new Map<string, Listing>();
  /** Other venues' listings, by `${venue}:${hashId}`. */
  otherVenueListings = new Map<string, Listing>();

  private map(venue: string) {
    return venue === 'mingomart-market' ? this.listings : this.otherVenueListings;
  }

  private key(hashId: string, venue: string) {
    return venue === 'mingomart-market' ? hashId : `${venue}:${hashId}`;
  }

  async checkEthscriptionExistsByHashId(hashId: string) {
    return this.items.get(hashId) ?? null;
  }

  async getListing(hashId: string, venue: string) {
    return this.map(venue).get(this.key(hashId, venue)) ?? null;
  }

  /** Whether a later event is already saved, as when an old block is processed again. */
  hasLater = false;

  async hasLaterEvent() {
    return this.hasLater;
  }

  /** Saved events, and whether the item was still listed when each was saved. */
  saved: { type: string; wasListed: boolean }[] = [];

  async addEvents(events: { type: string; hashId: string }[]) {
    for (const { type, hashId } of events) this.saved.push({ type, wasListed: this.listings.has(hashId) });
  }

  async removeListing(hashId: string, venue: string) {
    return this.map(venue).delete(this.key(hashId, venue));
  }

  async createListing(
    txn: any, _createdAt: Date, hashId: string, toAddress: string, minValue: bigint,
    venue: string, _l2 = false, listedBy: string = txn.from,
  ) {
    this.map(venue).set(this.key(hashId, venue), {
      hashId, listedBy: listedBy.toLowerCase(), minValue: minValue.toString(), toAddress: toAddress.toLowerCase(),
    });
  }
}

function setup(market: { address: string; venue: EventVenue } = { address: MARKET, venue: 'mingomart-market' }) {
  const storage = new FakeStorage();
  const config = { contracts: { market: { l1: MARKET } } };
  const service = new MarketplaceService(config as any, storage as any);
  let logIndex = 0;

  const emit = (eventName: string, args: Record<string, unknown>, from = String(args.seller ?? args.fromAddress ?? RELAYER)) =>
    service.processMarketplaceEvent(
      { hash: '0xtx', from, blockHash: '0xblock', transactionIndex: 0, blockNumber: BigInt(1) } as any,
      new Date(0),
      { eventName, args: { hashId: HASH, ...args } } as any,
      { logIndex: logIndex++ } as any,
      market,
    );

  return { storage, emit };
}

/** The real seller has escrowed the item and listed it for 1 ETH. */
async function withGenuineListing() {
  const ctx = setup();
  ctx.storage.items.set(HASH, { hashId: HASH, owner: MARKET, prevOwner: SELLER });
  const event = await ctx.emit('HashOffered', { seller: SELLER, minValue: BigInt(1e18), toAddress: '0x' + '0'.repeat(40) });
  expect(event?.type).toBe('HashOffered');
  expect(ctx.storage.listings.get(HASH)?.listedBy).toBe(SELLER);
  return ctx;
}

describe('MarketplaceService listing removal', () => {
  describe('griefing by someone who does not own the item', () => {
    it('ignores a fake HashOffered and keeps the real listing', async () => {
      const { storage, emit } = await withGenuineListing();

      const event = await emit('HashOffered', { seller: ATTACKER, minValue: BigInt(1), toAddress: '0x' + '0'.repeat(40) });

      expect(event).toBeUndefined();
      expect(storage.listings.get(HASH)).toMatchObject({ listedBy: SELLER, minValue: String(BigInt(1e18)) });
    });

    it('ignores a fake HashNoLongerForSale and keeps the real listing', async () => {
      const { storage, emit } = await withGenuineListing();

      const event = await emit('HashNoLongerForSale', { seller: ATTACKER });

      expect(event).toBeUndefined();
      expect(storage.listings.get(HASH)?.listedBy).toBe(SELLER);
    });

    it('ignores a fake HashBought from the attacker\'s own slot and keeps the real listing', async () => {
      const { storage, emit } = await withGenuineListing();

      const event = await emit('HashBought', { fromAddress: ATTACKER, toAddress: BUYER, value: BigInt(1) }, BUYER);

      expect(event).toBeUndefined();
      expect(storage.listings.get(HASH)?.listedBy).toBe(SELLER);
    });

    it('does not create a listing when the market does not hold the item', async () => {
      const { storage, emit } = setup();
      storage.items.set(HASH, { hashId: HASH, owner: SELLER, prevOwner: ATTACKER });

      const event = await emit('HashOffered', { seller: ATTACKER, minValue: BigInt(1), toAddress: '0x' + '0'.repeat(40) });

      expect(event).toBeUndefined();
      expect(storage.listings.size).toBe(0);
    });

    it('does not create a listing when the previous owner is unknown', async () => {
      const { storage, emit } = setup();
      storage.items.set(HASH, { hashId: HASH, owner: MARKET, prevOwner: null });

      const event = await emit('HashOffered', { seller: ATTACKER, minValue: BigInt(1), toAddress: '0x' + '0'.repeat(40) });

      expect(event).toBeUndefined();
      expect(storage.listings.size).toBe(0);
    });
  });

  describe('the real seller', () => {
    it('can relist at a new price', async () => {
      const { storage, emit } = await withGenuineListing();

      await emit('HashOffered', { seller: SELLER, minValue: BigInt(2e18), toAddress: '0x' + '0'.repeat(40) });

      expect(storage.listings.get(HASH)?.minValue).toBe(String(BigInt(2e18)));
    });

    it('can delist, and the delisting is recorded', async () => {
      const { storage, emit } = await withGenuineListing();

      const event = await emit('HashNoLongerForSale', { seller: SELLER });

      expect(event).toMatchObject({ type: 'HashNoLongerForSale', from: SELLER, venue: 'mingomart-market' });
      expect(storage.listings.has(HASH)).toBe(false);
    });

    it('records the delisting when withdrawing a listed item (item already left escrow)', async () => {
      const { storage, emit } = await withGenuineListing();
      // withdrawHash transfers the item back before emitting HashNoLongerForSale.
      storage.items.set(HASH, { hashId: HASH, owner: SELLER, prevOwner: MARKET });

      const event = await emit('HashNoLongerForSale', { seller: SELLER });

      expect(event).toMatchObject({ type: 'HashNoLongerForSale', from: SELLER });
      expect(storage.listings.has(HASH)).toBe(false);
    });

    it('sells, and the sale is recorded with its price', async () => {
      const { storage, emit } = await withGenuineListing();
      // The ESIP-2 transfer to the buyer is processed before the market event.
      storage.items.set(HASH, { hashId: HASH, owner: BUYER, prevOwner: MARKET });

      const event = await emit('HashBought', { fromAddress: SELLER, toAddress: BUYER, value: BigInt(1e18) }, BUYER);

      expect(event).toMatchObject({ type: 'HashBought', from: SELLER, to: BUYER, value: String(BigInt(1e18)) });
      expect(storage.listings.has(HASH)).toBe(false);
    });

    it.each([
      ['HashBought', { fromAddress: SELLER, toAddress: BUYER, value: BigInt(1e18) }],
      ['HashNoLongerForSale', { seller: SELLER }],
    ])('saves %s before removing the listing, so a retry can\'t lose it', async (type, args) => {
      const { storage, emit } = await withGenuineListing();

      await emit(type, args);

      expect(storage.saved).toEqual([{ type, wasListed: true }]);
      expect(storage.listings.has(HASH)).toBe(false);
    });

    it.each([
      ['HashOffered', { seller: SELLER, minValue: BigInt(1), toAddress: '0x' + '0'.repeat(40) }],
      ['HashBought', { fromAddress: SELLER, toAddress: BUYER, value: BigInt(1) }],
      ['HashNoLongerForSale', { seller: SELLER }],
    ])("doesn't change the current listing when an old %s is processed again", async (type, args) => {
      const { storage, emit } = await withGenuineListing();
      const listing = storage.listings.get(HASH);
      storage.hasLater = true;

      const event = await emit(type, args);

      expect(event).toBeUndefined();
      expect(storage.listings.get(HASH)).toBe(listing);
    });

    it('lists from a smart-contract wallet: the event seller is stored, not the transaction sender', async () => {
      const { storage, emit } = setup();
      storage.items.set(HASH, { hashId: HASH, owner: MARKET, prevOwner: SELLER });

      await emit('HashOffered', { seller: SELLER, minValue: BigInt(1e18), toAddress: '0x' + '0'.repeat(40) }, RELAYER);
      expect(storage.listings.get(HASH)?.listedBy).toBe(SELLER);

      const event = await emit('HashNoLongerForSale', { seller: SELLER }, RELAYER);
      expect(event?.type).toBe('HashNoLongerForSale');
      expect(storage.listings.has(HASH)).toBe(false);
    });

    it('never touches another venue\'s listing for the same item', async () => {
      const { storage, emit } = await withGenuineListing();
      const etherPhunksListing = { hashId: HASH, listedBy: SELLER, minValue: '5', toAddress: '0x' + '0'.repeat(40) };
      storage.otherVenueListings.set(`etherphunks-market:${HASH}`, etherPhunksListing);

      await emit('HashOffered', { seller: SELLER, minValue: BigInt(2e18), toAddress: '0x' + '0'.repeat(40) });
      await emit('HashNoLongerForSale', { seller: SELLER });

      expect(storage.listings.has(HASH)).toBe(false);
      expect(storage.otherVenueListings.get(`etherphunks-market:${HASH}`)).toEqual(etherPhunksListing);
    });

    it('matches addresses case-insensitively (checksummed event args)', async () => {
      const { storage, emit } = await withGenuineListing();
      const checksummed = '0x000000000000000000000000000000000000000B';

      const event = await emit('HashNoLongerForSale', { seller: checksummed });

      expect(event?.type).toBe('HashNoLongerForSale');
      expect(storage.listings.has(HASH)).toBe(false);
    });
  });
});

describe('Floored', () => {
  const NO_BUYER = '0x' + '0'.repeat(40);

  /** A real HashOffered log, processed like a block's logs are. */
  async function offer(chainIdL1: number, address: string, seller: string) {
    const storage = new FakeStorage();
    storage.items.set(HASH, { hashId: HASH, owner: FLOORED, prevOwner: SELLER });
    const config = { chain: { chainIdL1 }, contracts: { market: { l1: MARKET } } };

    const events = await new MarketplaceService(config as any, storage as any).processMarketplaceEvents(
      { hash: '0xtx', from: seller, blockHash: '0xblock', transactionIndex: 0, blockNumber: BigInt(1) } as any,
      {
        logs: [{
          address,
          logIndex: 0,
          topics: encodeEventTopics({
            abi: marketL1,
            eventName: 'HashOffered',
            args: { hashId: HASH, seller, toAddress: NO_BUYER } as any,
          }),
          data: encodeAbiParameters([{ type: 'uint256' }], [BigInt(5)]),
        }],
      } as any,
      new Date(0),
    );
    return { storage, events };
  }

  it("records a listing as Floored's, not Mingo Mart's", async () => {
    const { storage, events } = await offer(1, FLOORED.toUpperCase().replace('0X', '0x'), SELLER);

    expect(events).toMatchObject([{ type: 'HashOffered', venue: 'floored-market', from: SELLER, value: '5' }]);
    expect(storage.otherVenueListings.get(`floored-market:${HASH}`)?.listedBy).toBe(SELLER);
    expect(storage.listings.has(HASH)).toBe(false);
  });

  it("ignores a listing by someone who didn't deposit the item", async () => {
    const { storage, events } = await offer(1, FLOORED, ATTACKER);

    expect(events).toEqual([]);
    expect(storage.otherVenueListings.size).toBe(0);
  });

  it('is only processed on mainnet', async () => {
    expect((await offer(11155111, FLOORED, SELLER)).events).toEqual([]);
  });

  it("removes its own listing when sold, and leaves Mingo Mart's", async () => {
    const { storage, emit } = setup({ address: FLOORED, venue: 'floored-market' });
    const listing = { hashId: HASH, listedBy: SELLER, minValue: '5', toAddress: NO_BUYER };
    storage.items.set(HASH, { hashId: HASH, owner: BUYER, prevOwner: FLOORED });
    storage.otherVenueListings.set(`floored-market:${HASH}`, listing);
    storage.listings.set(HASH, listing);

    const event = await emit('HashBought', { fromAddress: SELLER, toAddress: BUYER, value: BigInt(5) });

    expect(event).toMatchObject({ venue: 'floored-market', type: 'HashBought' });
    expect(storage.otherVenueListings.size).toBe(0);
    expect(storage.listings.get(HASH)).toBe(listing);
  });
});
