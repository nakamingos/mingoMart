// The real modules pull in Supabase/config at import time; the service only needs their shapes.
jest.mock('@/modules/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('@/config/config.service', () => ({ AppConfigService: class {} }));

import { encodeAbiParameters, encodeEventTopics, zeroAddress } from 'viem';

import { auctionHouseL1 } from '@/abi';
import { AuctionsService } from './auctions.service';

const AUCTION_HOUSE = '0x00000000000000000000000000000000000000ab';
const HASH = '0x' + '11'.repeat(32);
const OTHER_HASH = '0x' + '22'.repeat(32);
const SELLER = '0x000000000000000000000000000000000000000b';
const ATTACKER = '0x000000000000000000000000000000000000000c';
const BIDDER = '0x000000000000000000000000000000000000000d';
const BIDDER_2 = '0x000000000000000000000000000000000000000e';

const DAY = BigInt(86400);
const START = BigInt(1_800_000_000);

type Item = { hashId: string; owner: string; prevOwner: string | null };

/** In-memory stand-in for the bits of StorageService the auction handler uses. */
class FakeStorage {
  items = new Map<string, Item>();
  /** Keyed by auction house and number, like the table */
  auctions = new Map<string, any>();
  bids = new Map<string, any>();

  private key(auctionHouse: string, auctionId: number | bigint) {
    return `${auctionHouse.toLowerCase()}:${Number(auctionId)}`;
  }

  async checkEthscriptionExistsByHashId(hashId: string) {
    return this.items.get(hashId) ?? null;
  }

  async createAuction(args: any, createdAt: Date) {
    const key = this.key(args.auctionHouse, args.auctionId);
    if (this.auctions.has(key)) return; // ignoreDuplicates
    this.auctions.set(key, {
      auctionHouse: args.auctionHouse.toLowerCase(),
      auctionId: Number(args.auctionId),
      createdAt,
      hashId: args.hashId,
      prevOwner: args.owner,
      amount: '0',
      startTime: new Date(Number(args.startTime) * 1000),
      endTime: new Date(Number(args.endTime) * 1000),
      bidder: zeroAddress,
      settled: false,
      duration: Number(args.duration),
      minBidIncrementPercentage: Number(args.minBidIncrementPercentage),
      timeBuffer: Number(args.timeBuffer),
      reservePrice: args.reservePrice.toString(),
    });
  }

  async addAuctionBid(args: any) {
    if (!this.auctions.has(this.key(args.auctionHouse, args.auctionId))) throw new Error('auctionBids_auction_fkey');
    if (this.bids.has(args.txId)) return; // ignoreDuplicates
    this.bids.set(args.txId, { ...args, value: args.value.toString() });
  }

  async updateAuction(auctionHouse: string, auctionId: number, changes: any) {
    const auction = this.auctions.get(this.key(auctionHouse, auctionId));
    if (auction) Object.assign(auction, changes);
  }

  async getAuctionById(auctionHouse: string, auctionId: number) {
    return this.auctions.get(this.key(auctionHouse, auctionId)) ?? null;
  }

  /** A saved auction, by number, of the tests' auction house unless another is given */
  auction(auctionId: number, auctionHouse = AUCTION_HOUSE) {
    return this.auctions.get(this.key(auctionHouse, auctionId));
  }
}

function setup(storage = new FakeStorage(), auctionHouse = AUCTION_HOUSE) {
  const config = { contracts: { auctionHouse: { l1: auctionHouse } } };
  const service = new AuctionsService(config as any, storage as any);

  /** Sends one decoded event, as if from a transaction sent by `from` in a given log. */
  const emit = (eventName: string, args: Record<string, unknown>, from: string, logIndex = 0, hash = '0xtx') =>
    service.processMingoMartAuctionEvent(
      { hash, from, blockHash: '0xblock', transactionIndex: 0, blockNumber: BigInt(1) } as any,
      new Date(0),
      { eventName, args: { hashId: HASH, ...args } } as any,
      { logIndex } as any,
    );

  /** The seller deposited the item and started auction `auctionId` with a 0.1 ETH reserve. */
  const start = (auctionId = 1, seller = SELLER, from = seller) => emit('AuctionCreated', {
    owner: seller,
    auctionId: BigInt(auctionId),
    startTime: START,
    endTime: START + DAY,
    duration: DAY,
    minBidIncrementPercentage: 10,
    timeBuffer: BigInt(900),
    reservePrice: BigInt(1e17),
  }, from, 0, `0xcreate${auctionId}`);

  const bid = (sender: string, value: bigint, { auctionId = 1, logIndex = 0, hash = `0xbid${value}`, extended = false } = {}) =>
    emit('AuctionBid', { auctionId: BigInt(auctionId), sender, value, extended }, sender, logIndex, hash);

  return { storage, service, emit, start, bid };
}

/** The seller's item is in the auction house, so a real auction can start. */
function withDeposit() {
  const ctx = setup();
  ctx.storage.items.set(HASH, { hashId: HASH, owner: AUCTION_HOUSE, prevOwner: SELLER });
  return ctx;
}

describe('AuctionsService', () => {
  describe('starting an auction', () => {
    it('saves an auction started by the item\'s owner, with its settings', async () => {
      const { storage, start } = withDeposit();

      const event = await start();

      expect(event).toMatchObject({
        type: 'AuctionCreated', venue: 'mingomart-auction', hashId: HASH,
        from: SELLER, to: zeroAddress, value: String(BigInt(1e17)),
      });
      expect(storage.auction(1)).toMatchObject({
        hashId: HASH, prevOwner: SELLER, amount: '0', settled: false,
        duration: 86400, minBidIncrementPercentage: 10, timeBuffer: 900, reservePrice: String(BigInt(1e17)),
        endTime: new Date(Number(START + DAY) * 1000),
      });
    });

    it('ignores an auction for an item the seller does not own', async () => {
      const { storage, start } = withDeposit();

      expect(await start(1, ATTACKER)).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });

    it('ignores an auction when the item is not in the auction house', async () => {
      const { storage, start } = setup();
      storage.items.set(HASH, { hashId: HASH, owner: SELLER, prevOwner: ATTACKER });

      expect(await start()).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });

    it('ignores an auction when the item has no previous owner on record', async () => {
      const { storage, start } = setup();
      storage.items.set(HASH, { hashId: HASH, owner: AUCTION_HOUSE, prevOwner: null });

      expect(await start()).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });

    it('ignores an auction the seller did not send themselves', async () => {
      const { storage, start } = withDeposit();

      expect(await start(1, SELLER, ATTACKER)).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });

    it('ignores an auction for an unknown item', async () => {
      const { storage, start } = setup();

      expect(await start()).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });

    it('leaves a saved auction alone when its block is processed again', async () => {
      const { storage, start, bid } = withDeposit();
      await start();
      await bid(BIDDER, BigInt(2e17));

      await start();

      expect(storage.auction(1)).toMatchObject({ amount: String(BigInt(2e17)), bidder: BIDDER });
    });
  });

  describe('bids on auctions that were not saved', () => {
    it('ignores a bid on a fake auction instead of failing the block', async () => {
      const { storage, start, bid } = withDeposit();
      await start(1, ATTACKER); // ignored

      await expect(bid(BIDDER, BigInt(1), { auctionId: 1 })).resolves.toBeUndefined();
      expect(storage.bids.size).toBe(0);
    });

    it('ignores a bid whose auction is for another item', async () => {
      const { storage, start, emit } = withDeposit();
      await start();

      const event = await emit('AuctionBid', {
        hashId: OTHER_HASH, auctionId: BigInt(1), sender: BIDDER, value: BigInt(1e18), extended: false,
      }, BIDDER);

      expect(event).toBeUndefined();
      expect(storage.auction(1).amount).toBe('0');
    });

    it('ignores extensions and settlements of fake auctions', async () => {
      const { storage, emit } = withDeposit();

      expect(await emit('AuctionExtended', { auctionId: BigInt(7), endTime: START + DAY * BigInt(2) }, BIDDER)).toBeUndefined();
      expect(await emit('AuctionSettled', { auctionId: BigInt(7), owner: ATTACKER, winner: BIDDER, amount: BigInt(1) }, BIDDER)).toBeUndefined();
      expect(storage.auctions.size).toBe(0);
    });
  });

  describe('bidding', () => {
    it('saves each bid and keeps the highest one on the auction', async () => {
      const { storage, start, bid } = withDeposit();
      await start();

      const first = await bid(BIDDER, BigInt(2e17));
      await bid(BIDDER_2, BigInt(3e17));

      expect(first).toMatchObject({ type: 'AuctionBid', from: BIDDER, to: SELLER, value: String(BigInt(2e17)) });
      expect(storage.bids.size).toBe(2);
      expect(storage.auction(1)).toMatchObject({ amount: String(BigInt(3e17)), bidder: BIDDER_2 });
    });

    it('does not save a bid twice or lower the top bid when an old block is processed again', async () => {
      const { storage, start, bid } = withDeposit();
      await start();
      await bid(BIDDER, BigInt(2e17));
      await bid(BIDDER_2, BigInt(3e17));

      await bid(BIDDER, BigInt(2e17));

      expect(storage.bids.size).toBe(2);
      expect(storage.auction(1)).toMatchObject({ amount: String(BigInt(3e17)), bidder: BIDDER_2 });
    });

    it('stores whether a bid extended the auction, and moves the end time later only', async () => {
      const { storage, start, bid, emit } = withDeposit();
      await start();
      const later = START + DAY + BigInt(300);

      await bid(BIDDER, BigInt(2e17), { extended: true, hash: '0xlate' });
      const extension = await emit('AuctionExtended', { auctionId: BigInt(1), endTime: later }, BIDDER, 1, '0xlate');
      await emit('AuctionExtended', { auctionId: BigInt(1), endTime: START + DAY }, BIDDER, 1, '0xold');

      expect(extension).toBeUndefined();
      expect([...storage.bids.values()][0].extended).toBe(true);
      expect(storage.auction(1).endTime).toEqual(new Date(Number(later) * 1000));
    });
  });

  describe('settling', () => {
    it('records a won auction as a sale from the seller to the winner', async () => {
      const { storage, start, bid, emit } = withDeposit();
      await start();
      await bid(BIDDER, BigInt(2e17));

      // Anyone can settle; the sale is still from the seller
      const event = await emit('AuctionSettled', {
        auctionId: BigInt(1), owner: SELLER, winner: BIDDER, amount: BigInt(2e17),
      }, ATTACKER);

      expect(event).toMatchObject({
        type: 'HashBought', venue: 'mingomart-auction', from: SELLER, to: BIDDER, value: String(BigInt(2e17)),
      });
      expect(storage.auction(1)).toMatchObject({ settled: true, bidder: BIDDER, amount: String(BigInt(2e17)) });
    });

    it('records an auction with no bids as the item going back to the seller', async () => {
      const { storage, start, emit } = withDeposit();
      await start();

      const event = await emit('AuctionSettled', {
        auctionId: BigInt(1), owner: SELLER, winner: zeroAddress, amount: BigInt(0),
      }, SELLER);

      expect(event).toMatchObject({ type: 'AuctionSettled', from: SELLER, to: SELLER, value: '0' });
      expect(storage.auction(1).settled).toBe(true);
    });

    it('settles only the auction in the event', async () => {
      const { storage, start, emit } = withDeposit();
      await start(1);
      storage.auction(1).settled = true;
      await start(2);

      await emit('AuctionSettled', { auctionId: BigInt(1), owner: SELLER, winner: zeroAddress, amount: BigInt(0) }, SELLER);

      expect(storage.auction(2).settled).toBe(false);
    });

    it('ignores a settlement that names another seller', async () => {
      const { storage, start, emit } = withDeposit();
      await start();

      const event = await emit('AuctionSettled', {
        auctionId: BigInt(1), owner: ATTACKER, winner: BIDDER, amount: BigInt(1),
      }, ATTACKER);

      expect(event).toBeUndefined();
      expect(storage.auction(1).settled).toBe(false);
    });
  });

  describe('decoding logs from the contract', () => {
    const log = (eventName: any, args: Record<string, unknown>, logIndex: number) => {
      const abiEvent = auctionHouseL1.find((e) => e.type === 'event' && e.name === eventName) as any;
      const topics = encodeEventTopics({ abi: auctionHouseL1, eventName, args } as any);
      const nonIndexed = abiEvent.inputs.filter((i: any) => !i.indexed);
      const data = encodeAbiParameters(nonIndexed, nonIndexed.map((i: any) => args[i.name]));
      return { address: AUCTION_HOUSE, topics, data, logIndex };
    };

    it('reads every auction event the contract emits', async () => {
      const { storage, service } = withDeposit();
      const txn = (from: string, hash: string) =>
        ({ hash, from, blockHash: '0xblock', transactionIndex: 0, blockNumber: BigInt(1) }) as any;

      const created = await service.processMingoMartAuctionEvents(txn(SELLER, '0xa'), { logs: [
        log('AuctionCreated', {
          hashId: HASH, owner: SELLER, auctionId: BigInt(1), startTime: START, endTime: START + DAY,
          duration: DAY, minBidIncrementPercentage: 10, timeBuffer: BigInt(900), reservePrice: BigInt(0),
        }, 0),
      ] } as any, new Date(0));

      const bid = await service.processMingoMartAuctionEvents(txn(BIDDER, '0xb'), { logs: [
        log('AuctionBid', { hashId: HASH, auctionId: BigInt(1), sender: BIDDER, value: BigInt(5), extended: true }, 0),
        log('AuctionExtended', { hashId: HASH, auctionId: BigInt(1), endTime: START + DAY + BigInt(900) }, 1),
        // Another contract's log in the same transaction
        { ...log('AuctionBid', { hashId: HASH, auctionId: BigInt(1), sender: ATTACKER, value: BigInt(99), extended: false }, 2), address: ATTACKER },
      ] } as any, new Date(0));

      const settled = await service.processMingoMartAuctionEvents(txn(ATTACKER, '0xc'), { logs: [
        log('AuctionSettled', { hashId: HASH, auctionId: BigInt(1), owner: SELLER, winner: BIDDER, amount: BigInt(5) }, 0),
      ] } as any, new Date(0));

      expect(created.map((e) => e.type)).toEqual(['AuctionCreated']);
      expect(bid.map((e) => e.type)).toEqual(['AuctionBid']);
      expect(settled).toMatchObject([{ type: 'HashBought', from: SELLER, to: BIDDER, value: '5' }]);
      expect(storage.auction(1)).toMatchObject({
        settled: true, endTime: new Date(Number(START + DAY + BigInt(900)) * 1000),
      });
    });
  });

  describe('after a new auction house is deployed', () => {
    it('keeps each auction house\'s auctions apart, though both number them from 1', async () => {
      const NEW_HOUSE = '0x00000000000000000000000000000000000000cd';
      const old = withDeposit();
      await old.start(1);
      await old.bid(BIDDER, BigInt(2e17));

      // The seller moves the item to the new auction house, which starts again from auction 1
      const next = setup(old.storage, NEW_HOUSE);
      old.storage.items.set(HASH, { hashId: HASH, owner: NEW_HOUSE, prevOwner: SELLER });
      const created = await next.start(1);
      await next.bid(BIDDER_2, BigInt(3e17));

      expect(created).toMatchObject({ type: 'AuctionCreated' });
      expect(old.storage.auctions.size).toBe(2);
      expect(old.storage.auction(1)).toMatchObject({ amount: String(BigInt(2e17)), bidder: BIDDER });
      expect(old.storage.auction(1, NEW_HOUSE)).toMatchObject({ amount: String(BigInt(3e17)), bidder: BIDDER_2 });
      expect([...old.storage.bids.values()].map((b) => [b.auctionHouse, b.bidder])).toEqual([
        [AUCTION_HOUSE, BIDDER],
        [NEW_HOUSE, BIDDER_2],
      ]);
    });
  });
});
