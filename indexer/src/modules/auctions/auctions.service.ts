import { Injectable, Logger } from '@nestjs/common';

import { ContractEventName, DecodeEventLogReturnType, Log, Transaction, TransactionReceipt, decodeEventLog, zeroAddress } from 'viem';
import { ExtractAbiEvent } from 'abitype';

import { auctionHouseL1 } from '@/abi';

import { StorageService } from '@/modules/storage/storage.service';
import { AppConfigService } from '@/config/config.service';

import { Auction, Event } from '@/modules/storage/models/db';

import { getLogEventId } from '@/utils/event-id';

type AuctionHouseEvent = DecodeEventLogReturnType<typeof auctionHouseL1, ContractEventName<typeof auctionHouseL1>>;
type AuctionHouseLog = Log<bigint, number, false, ExtractAbiEvent<typeof auctionHouseL1, ContractEventName<typeof auctionHouseL1>>>;

/**
 * Indexes the Mingo Mart auction house.
 *
 * The contract can't see who owns an ethscription, so anyone can start an auction for any item
 * under their own address, and bid on or settle it. Only auctions started by the item's verified
 * owner are saved (see AuctionCreated). Bids, extensions and settlements are only applied to saved
 * auctions; anything else is ignored. Every write is safe to repeat, so processing a block again
 * changes nothing.
 */
@Injectable()
export class AuctionsService {

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  private get auctionHouse(): string {
    return this.configSvc.contracts.auctionHouse.l1.toLowerCase();
  }

  async processMingoMartAuctionEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date
  ): Promise<Event[]> {
    const events: Event[] = [];

    const logs = (receipt.logs as AuctionHouseLog[]).filter((log) => log.address?.toLowerCase() === this.auctionHouse);
    if (!logs.length) return events;

    Logger.debug(`Processing Mingo Mart Auction event (L1)`, transaction.hash);

    for (const log of logs) {
      let decoded: AuctionHouseEvent;
      try {
        decoded = decodeEventLog({
          abi: auctionHouseL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        // Logs this contract version doesn't define. Every event it emits is in the ABI.
        Logger.warn(`Could not decode auction house log ${log.logIndex}`, transaction.hash);
        continue;
      }

      const event = await this.processMingoMartAuctionEvent(transaction, createdAt, decoded, log);
      if (event) events.push(event);
    }

    return events;
  }

  async processMingoMartAuctionEvent(
    txn: Transaction,
    createdAt: Date,
    decoded: AuctionHouseEvent,
    log: Log
  ): Promise<Event | undefined> {
    const { eventName, args } = decoded as { eventName: string; args: any };
    if (!eventName || !args?.hashId) return;

    const hashId = (args.hashId as string).toLowerCase();

    const baseEvent = {
      txId: getLogEventId(txn, log.logIndex, hashId),
      venue: 'mingomart-auction' as const,
      hashId,
      blockHash: txn.blockHash,
      txIndex: txn.transactionIndex,
      txHash: txn.hash,
      blockNumber: Number(txn.blockNumber),
      blockTimestamp: createdAt,
    };

    if (eventName === 'AuctionCreated') {
      const seller = (args.owner as string).toLowerCase();

      const item = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!item) return;

      // Emitted after the deposit (the same transaction's calldata transfer), so a real auction has
      // the auction house as the item's owner and the seller, who sent the transaction, as its
      // previous owner. Anything else is an auction for an item the seller doesn't own.
      if (
        !item.prevOwner ||
        item.prevOwner.toLowerCase() !== seller ||
        txn.from?.toLowerCase() !== seller ||
        item.owner?.toLowerCase() !== this.auctionHouse
      ) {
        Logger.warn('Ignoring auction not started by the item\'s owner', hashId);
        return;
      }

      await this.storageSvc.createAuction({
        auctionHouse: this.auctionHouse,
        auctionId: args.auctionId,
        hashId,
        owner: seller,
        startTime: args.startTime,
        endTime: args.endTime,
        duration: args.duration,
        minBidIncrementPercentage: args.minBidIncrementPercentage,
        timeBuffer: args.timeBuffer,
        reservePrice: args.reservePrice,
      }, createdAt);

      return {
        ...baseEvent,
        type: 'AuctionCreated',
        from: seller,
        to: zeroAddress,
        value: (args.reservePrice as bigint).toString(),
      };
    }

    const auction = await this.getSavedAuction(args.auctionId, hashId, eventName);
    if (!auction) return;

    if (eventName === 'AuctionBid') {
      const bidder = (args.sender as string).toLowerCase();
      const value = args.value as bigint;

      await this.storageSvc.addAuctionBid({
        txId: baseEvent.txId,
        auctionHouse: this.auctionHouse,
        auctionId: Number(auction.auctionId),
        bidder,
        value,
        extended: args.extended,
        txHash: txn.hash,
        createdAt,
      });

      // Bids only go up, so a bid lower than the saved one is an old block being processed again
      if (value > BigInt(auction.amount || 0)) {
        await this.storageSvc.updateAuction(this.auctionHouse, Number(auction.auctionId), {
          amount: value.toString(),
          bidder,
        });
      }

      return {
        ...baseEvent,
        type: 'AuctionBid',
        from: bidder,
        to: auction.prevOwner.toLowerCase(),
        value: value.toString(),
      };
    }

    if (eventName === 'AuctionExtended') {
      const endTime = toDate(args.endTime);
      if (!auction.endTime || endTime > new Date(auction.endTime)) {
        await this.storageSvc.updateAuction(this.auctionHouse, Number(auction.auctionId), { endTime });
      }
      // Shown as part of the bid that caused it, so no event of its own
      return;
    }

    if (eventName === 'AuctionSettled') {
      const seller = (args.owner as string).toLowerCase();
      if (seller !== auction.prevOwner?.toLowerCase()) {
        Logger.warn(`Ignoring settlement of auction ${auction.auctionId} for another seller`, hashId);
        return;
      }

      const winner = (args.winner as string).toLowerCase();
      const amount = args.amount as bigint;
      const sold = winner !== zeroAddress;

      await this.storageSvc.updateAuction(this.auctionHouse, Number(auction.auctionId), {
        settled: true,
        amount: amount.toString(),
        bidder: winner,
      });

      // A sale like any other, so it counts in volume, last sale, Discord and sales activity
      if (sold) {
        return {
          ...baseEvent,
          type: 'HashBought',
          from: seller,
          to: winner,
          value: amount.toString(),
        };
      }

      // No bids: the item went back to the seller
      return {
        ...baseEvent,
        type: 'AuctionSettled',
        from: seller,
        to: seller,
        value: '0',
      };
    }
  }

  /**
   * The saved auction an event is about, or null when it isn't one we saved (an auction started by
   * someone who doesn't own the item).
   */
  private async getSavedAuction(auctionId: bigint, hashId: string, eventName: string): Promise<Auction | null> {
    if (auctionId === undefined || auctionId === null) return null;

    const auction = await this.storageSvc.getAuctionById(this.auctionHouse, Number(auctionId));
    if (!auction || auction.hashId?.toLowerCase() !== hashId) {
      Logger.debug(`Ignoring ${eventName} for unknown auction ${auctionId}`, hashId);
      return null;
    }
    return auction;
  }
}

function toDate(seconds: bigint): Date {
  return new Date(Number(seconds) * 1000);
}
