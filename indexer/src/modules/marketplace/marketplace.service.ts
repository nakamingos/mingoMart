import { Injectable, Logger } from '@nestjs/common';

import { ContractEventName, DecodeEventLogReturnType, Log, Transaction, TransactionReceipt, decodeEventLog, zeroAddress } from 'viem';
import { ExtractAbiEvent } from 'abitype';

import { marketL1 } from '@/abi';

import { StorageService } from '@/modules/storage/storage.service';
import { AppConfigService } from '@/config/config.service';

import { Event, EventVenue } from '@/modules/storage/models/db';

import { FLOORED_MARKET_ADDRESS_L1 } from '@/modules/external-venues/external-venues.constants';

import { getLogEventId } from '@/utils/event-id';
import { mkdir, writeFile } from 'fs/promises';

/** A market with Mingo Mart's events and listing rules. */
interface Market {
  /** Lowercase */
  address: string;
  venue: EventVenue;
}

@Injectable()
export class MarketplaceService {

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  /**
   * Processes events from Mingo Mart's market, and from Floored's, which has the same events and
   * listing rules.
   *
   * @param transaction - The transaction object.
   * @param receipt - The transaction receipt.
   * @param createdAt - The creation date of the events.
   * @returns A promise that resolves to an array of events.
   */
  async processMarketplaceEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date
  ): Promise<Event[]> {

    const markets: Market[] = [
      { address: this.configSvc.contracts.market.l1.toLowerCase(), venue: 'mingomart-market' },
    ];
    if (this.configSvc.chain.chainIdL1 === 1) {
      markets.push({ address: FLOORED_MARKET_ADDRESS_L1, venue: 'floored-market' });
    }

    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof marketL1, ContractEventName<typeof marketL1>>>[];

    for (const log of logs) {
      const market = markets.find(({ address }) => address === log.address.toLowerCase());
      if (!market) continue;

      Logger.debug(`Processing ${market.venue} event (L1)`, transaction.hash);

      let decoded: DecodeEventLogReturnType<typeof marketL1, ContractEventName<typeof marketL1>>;
      try {
        decoded = decodeEventLog({
          abi: marketL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        console.log(error);
        continue;
      }

      const event = await this.processMarketplaceEvent(transaction, createdAt, decoded, log, market);
      if (event) events.push(event);
    }

    return events;
  }

  /**
   * Processes one event from a market.
   *
   * @param txn - The transaction object.
   * @param createdAt - The timestamp when the event was created.
   * @param decoded - The decoded event log.
   * @param log - The log object.
   * @param market - The market the event is from.
   * @returns A promise that resolves to an Event object.
   */
  async processMarketplaceEvent(
    txn: Transaction,
    createdAt: Date,
    decoded: DecodeEventLogReturnType<typeof marketL1, ContractEventName<typeof marketL1>>,
    log: Log,
    market: Market
  ): Promise<Event> {
    const { eventName } = decoded;
    const { args } = decoded as any;

    if (!eventName || !args) return;

    const hashId =
      args.hashId ||
      args.id ||
      args.potentialEthscriptionId;

    if (!hashId) return;

    const marketItem = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
    if (!marketItem) return;

    // Processing an old block again: the item's current listing is newer than this event
    if (await this.storageSvc.hasLaterEvent(hashId, txn, ['native-ethscriptions', market.venue])) return;

    // A listing is stored per seller (hashesOfferedForSale[seller][hashId]), and
    // the contract can't verify deposits, so anyone can list, delist or "sell" any hash under their
    // own address without touching the real owner's listing. We keep one listing per item: the one
    // created by the item's verified previous owner (see HashOffered). Sales and delistings only
    // affect that listing when they come from the same seller; anything else is ignored.

    if (eventName === 'HashBought') {
      const { hashId, fromAddress, toAddress, value } = args;

      if (!await this.isListedBySeller(hashId, fromAddress, market.venue)) return;

      const event: Event = {
        txId: getLogEventId(txn, log.logIndex, hashId),
        type: eventName,
        venue: market.venue,
        hashId: hashId.toLowerCase(),
        from: fromAddress.toLowerCase(),
        to: toAddress.toLowerCase(),
        blockHash: txn.blockHash,
        txIndex: txn.transactionIndex,
        txHash: txn.hash,
        blockNumber: Number(txn.blockNumber),
        blockTimestamp: createdAt,
        value: value.toString(),
      };

      await this.saveEventAndRemoveListing(event);
      return event;
    }

    if (eventName === 'HashNoLongerForSale') {
      const { hashId, seller } = args;

      // Also emitted by withdrawHash, after the item has already left escrow, so the seller can't
      // be checked against prevOwner here. The listing it removes was validated when created.
      if (!await this.isListedBySeller(hashId, seller, market.venue)) return;

      const event: Event = {
        txId: getLogEventId(txn, log.logIndex, hashId),
        type: eventName,
        venue: market.venue,
        hashId: hashId.toLowerCase(),
        from: seller.toLowerCase(),
        to: zeroAddress,
        blockHash: txn.blockHash,
        txIndex: txn.transactionIndex,
        txHash: txn.hash,
        blockNumber: Number(txn.blockNumber),
        blockTimestamp: createdAt,
        value: BigInt(0).toString(),
      };

      await this.saveEventAndRemoveListing(event);
      return event;
    }

    if (eventName === 'HashOffered') {
      const { hashId, seller, toAddress, minValue } = args;

      // This event is emitted after the transfer of ownership, so a valid listing has the
      // marketplace contract as owner and the seller as previous owner. Anything else is a listing
      // by someone who doesn't own the item; it lives in its own slot on the contract, so the
      // real owner's listing (if any) stays valid and is left alone.
      if (
        !marketItem.prevOwner ||
        marketItem.prevOwner.toLowerCase() !== seller.toLowerCase() ||
        marketItem.owner?.toLowerCase() !== market.address
      ) {

        // Write the failed listing to a file
        try { await mkdir('./failed'); } catch (error) {}
        await writeFile(`./failed/${hashId}.json`, JSON.stringify({ txn: txn.hash, marketItem }));
        Logger.error(
          'Listing not created by previous owner or owner is not the marketplace contract',
          hashId
        );
        return;
      }

      await this.storageSvc.createListing(txn, createdAt, hashId, toAddress, minValue, market.venue, false, seller);
      return {
        txId: getLogEventId(txn, log.logIndex, hashId),
        type: eventName,
        venue: market.venue,
        hashId: hashId.toLowerCase(),
        from: seller?.toLowerCase(),
        to: toAddress?.toLowerCase(),
        blockHash: txn.blockHash,
        txIndex: txn.transactionIndex,
        txHash: txn.hash,
        blockNumber: Number(txn.blockNumber),
        blockTimestamp: createdAt,
        value: minValue.toString(),
      };
    }
  }

  /**
   * Checks that the item has a listing and that `seller` created it.
   */
  private async isListedBySeller(hashId: string, seller: string, venue: EventVenue): Promise<boolean> {
    const listing = await this.storageSvc.getListing(hashId, venue);
    if (!listing) return false;

    if (!seller || listing.listedBy?.toLowerCase() !== seller.toLowerCase()) {
      Logger.warn(
        `Ignoring market event from ${seller}: the listing belongs to ${listing.listedBy}`,
        hashId
      );
      return false;
    }

    return true;
  }

  /**
   * Saves the event first. Without the listing, a retry would ignore the sale or delisting.
   */
  private async saveEventAndRemoveListing(event: Event): Promise<void> {
    await this.storageSvc.addEvents([event]);
    await this.storageSvc.removeListing(event.hashId, event.venue);
  }
}
