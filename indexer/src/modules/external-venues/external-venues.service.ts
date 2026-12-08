import { Injectable, Logger } from '@nestjs/common';

import { ContractEventName, DecodeEventLogReturnType, Log, Transaction, TransactionReceipt, decodeEventLog, erc721Abi, toHex, zeroAddress } from 'viem';
import { ExtractAbiEvent } from 'abitype';

import { AppConfigService } from '@/config/config.service';
import { StorageService } from '@/modules/storage/storage.service';
import { Event, WrappedEthscription } from '@/modules/storage/models/db';
import { getLogEventId } from '@/utils/event-id';
import { getWrapperSales, WrapperOrder } from '@/modules/external-venues/wrapper-sales';

import {
  EMBLEM_VAULT_METADATA_BASE_URL,
  EMBLEM_VAULT_WRAPPER_ADDRESS_L1,
  ETHERPHUNKS_MARKET_ADDRESS_L1,
  ETCH_MARKET_ADDRESS_L1,
  ETHSCRIPTIONS_MARKET_ADDRESS_L1,
  ETHSCRIPTIONS_TRANSFER_PROXY_ADDRESS_L1,
  ETH_ADDRESS,
  OPENSEA_SEAPORT_ADDRESSES_L1,
  ORDEX_MARKET_ADDRESS_L1,
  WETH_ADDRESS_L1,
  BLUR_EXCHANGE_ADDRESS_L1,
  blurExchangeL1,
  etchMarketL1,
  etherPhunksMarketL1,
  ethscriptionsMarketL1,
  ethscriptionsTransferProxyL1,
  ordexMarketL1,
  seaportL1,
} from './external-venues.constants';

type EmblemVaultBalance = {
  coin?: string;
  id?: string;
  name?: string;
  number?: number;
};

type EmblemVaultMetadata = {
  tokenId?: string;
  status?: string;
  values?: EmblemVaultBalance[];
  addresses?: Array<{ address?: string }>;
  ownershipInfo?: {
    owner?: string;
    contract?: string;
    status?: string;
    balances?: EmblemVaultBalance[];
  };
  targetContract?: Record<string, any>;
};

export type EmblemVaultMapping = {
  /** Every ethscription in the vault */
  hashIds: string[];
  wrapperVenue: 'emblem-vault';
  wrapperContract: string;
  wrapperTokenId: string;
  vaultAddress: string | null;
  wrappedOwner: string | null;
  status: string | null;
  metadataUrl: string;
  metadata: null;
};

type EmblemVaultTransfer = {
  hashId: string;
  wrapperContract: string;
  wrapperTokenId: string;
  from: string;
  to: string;
  logIndex: number;
};

type SeaportItem = {
  itemType: number;
  token: string;
  identifier: bigint;
  amount: bigint;
};

type BlurOrder = {
  trader: string;
  side: number;
  collection: string;
  tokenId: bigint;
  paymentToken: string;
  price: bigint;
};

@Injectable()
export class ExternalVenuesService {

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  async processExternalVenueEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    if (this.configSvc.chain.chainIdL1 !== 1) return [];

    const emblemVaultEvents = await this.processEmblemVaultWrapperEvents(transaction, receipt, createdAt);

    const events = [
      ...await this.processEtherPhunksMarketEvents(transaction, receipt, createdAt),
      ...await this.processEthscriptionsMarketEvents(transaction, receipt, createdAt),
      ...await this.processEtchMarketEvents(transaction, receipt, createdAt),
      ...await this.processOrdexMarketEvents(transaction, receipt, createdAt),
      ...emblemVaultEvents.events,
      ...this.getWrapperSaleEvents(transaction, receipt, createdAt, emblemVaultEvents.transfers),
    ];

    return events.sort((a, b) => a.txId.localeCompare(b.txId));
  }

  async resolveEmblemVaultToken(wrapperTokenId: string | bigint): Promise<EmblemVaultMapping | null> {
    const tokenId = wrapperTokenId.toString();
    const metadataUrl = `${EMBLEM_VAULT_METADATA_BASE_URL}/${tokenId}`;
    const response = await fetch(metadataUrl);

    if (!response.ok) {
      Logger.warn(`Could not fetch Emblem Vault metadata ${response.status}`, tokenId);
      return null;
    }

    const metadata = await response.json() as EmblemVaultMetadata;
    // A vault can hold several items: every ethscription in it, in the order Emblem lists them
    const hashIds = [...new Set(
      [...(metadata.values || []), ...(metadata.ownershipInfo?.balances || [])]
        .filter((balance) => balance.coin === 'ethscription' && balance.id?.startsWith('0x'))
        .map((balance) => balance.id!.toLowerCase()),
    )];

    if (!hashIds.length) {
      Logger.warn('Emblem Vault metadata missing ethscription hashId', tokenId);
      return null;
    }

    const wrapperContract = (
      metadata.targetContract?.['1'] ||
      metadata.ownershipInfo?.contract ||
      EMBLEM_VAULT_WRAPPER_ADDRESS_L1
    ).toLowerCase();

    return {
      hashIds,
      wrapperVenue: 'emblem-vault',
      wrapperContract,
      wrapperTokenId: metadata.tokenId || tokenId,
      vaultAddress: metadata.addresses?.[0]?.address?.toLowerCase() || null,
      wrappedOwner: metadata.ownershipInfo?.owner?.toLowerCase() || null,
      status: metadata.ownershipInfo?.status || metadata.status || null,
      metadataUrl,
      // The full Emblem Vault response (~4 KB each) isn't stored: the fields above are all we
      // use, and it can always be re-fetched from metadataUrl.
      metadata: null,
    };
  }

  /**
   * Records a wrapper token's items from Emblem's metadata (every item we index; a vault can hold
   * several) as actively wrapped. Returns the token's wraps, first-recorded first.
   */
  async syncEmblemVaultToken(
    wrapperTokenId: string | bigint,
    args: {
      wrappedAtBlock?: number | null;
      wrappedTxHash?: string | null;
      wrappedOwner?: string | null;
    } = {},
  ): Promise<WrappedEthscription[]> {
    if (this.configSvc.chain.chainIdL1 !== 1) return [];

    const mapping = await this.resolveEmblemVaultToken(wrapperTokenId);
    if (!mapping) return [];

    const existing = await this.storageSvc.getWrappedEthscriptionsByWrapper(
      mapping.wrapperVenue,
      mapping.wrapperContract,
      mapping.wrapperTokenId,
    );

    for (const hashId of mapping.hashIds) {
      if (!await this.storageSvc.checkEthscriptionExistsByHashId(hashId)) {
        Logger.warn('Emblem Vault maps to unknown local ethscription', hashId);
        continue;
      }
      const row = existing.find((wrap) => wrap.hashId === hashId) ?? existing[0];
      await this.storageSvc.upsertWrappedEthscription({
        hashId,
        wrapperVenue: mapping.wrapperVenue,
        wrapperContract: mapping.wrapperContract,
        wrapperTokenId: mapping.wrapperTokenId,
        vaultAddress: mapping.vaultAddress,
        status: mapping.status,
        metadataUrl: mapping.metadataUrl,
        metadata: null,
        active: true,
        lastMetadataSyncAt: new Date(),
        wrappedOwner: args.wrappedOwner?.toLowerCase() || mapping.wrappedOwner,
        wrappedAtBlock: args.wrappedAtBlock ?? row?.wrappedAtBlock ?? null,
        wrappedTxHash: args.wrappedTxHash ?? row?.wrappedTxHash ?? null,
        unwrappedAtBlock: null,
        unwrappedTxHash: null,
      });
    }

    return this.storageSvc.getWrappedEthscriptionsByWrapper(
      mapping.wrapperVenue,
      mapping.wrapperContract,
      mapping.wrapperTokenId,
    );
  }

  /**
   * Adds the items of a wrapper token that weren't recorded (only the first item of a vault used
   * to be), copying the token's current wrap state from the item that was. Doesn't touch items
   * already recorded. Returns the hashIds added. One-time repair; the indexer now records every
   * item when it first sees a token.
   */
  async addMissingVaultItems(wrapperTokenId: string): Promise<string[]> {
    const wraps = await this.storageSvc.getWrappedEthscriptionsByWrapper(
      'emblem-vault',
      EMBLEM_VAULT_WRAPPER_ADDRESS_L1,
      wrapperTokenId,
    );
    const primary = wraps[0];
    if (!primary) return [];

    const mapping = await this.resolveEmblemVaultToken(wrapperTokenId);
    if (!mapping) return [];

    const added: string[] = [];
    for (const hashId of mapping.hashIds) {
      if (wraps.some((wrap) => wrap.hashId === hashId)) continue;
      if (!await this.storageSvc.checkEthscriptionExistsByHashId(hashId)) continue;
      // Straight insert of the token's state: upsertWrappedEthscription would end the item's other wraps
      await this.storageSvc.insertWrappedEthscription({
        ...primary,
        hashId,
        lastMetadataSyncAt: new Date(),
      });
      added.push(hashId);
    }
    return added;
  }

  private async processEmblemVaultWrapperEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<{ events: Event[]; transfers: EmblemVaultTransfer[] }> {
    const events: Event[] = [];
    // Each token's transfers, first-recorded item first: wrapper sales go to that item
    const transfers: EmblemVaultTransfer[] = [];
    const logs = (receipt.logs as Log[]).filter((log) => log.address.toLowerCase() === EMBLEM_VAULT_WRAPPER_ADDRESS_L1);

    for (const log of logs) {
      let decoded: DecodeEventLogReturnType<typeof erc721Abi, 'Transfer'>;
      try {
        decoded = decodeEventLog({
          abi: erc721Abi,
          data: log.data,
          topics: (log as any).topics,
        }) as DecodeEventLogReturnType<typeof erc721Abi, 'Transfer'>;
      } catch (error) {
        Logger.warn('Could not decode Emblem Vault wrapper transfer log', transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'Transfer') continue;

      const from = decoded.args.from.toLowerCase();
      const to = decoded.args.to.toLowerCase();
      const wrapperTokenId = decoded.args.tokenId.toString();
      const isWrap = from === zeroAddress;
      const isUnwrap = to === zeroAddress;
      const wrapperContract = log.address.toLowerCase();

      let wraps = await this.storageSvc.getWrappedEthscriptionsByWrapper(
        'emblem-vault',
        wrapperContract,
        wrapperTokenId,
      );

      if (!wraps.length && !isUnwrap) {
        wraps = await this.syncEmblemVaultToken(wrapperTokenId, {
          wrappedOwner: to,
          wrappedAtBlock: isWrap ? Number(transaction.blockNumber) : null,
          wrappedTxHash: isWrap ? transaction.hash : null,
        });
      }

      if (!wraps.length) {
        Logger.warn('Could not map Emblem Vault wrapper token to local ethscription', `${transaction.hash}:${wrapperTokenId}`);
        continue;
      }

      let unwrapSaved = false;
      for (const wrapped of wraps) {
        // Processing an old block again: the wrapper's current state is newer than this event
        const isOutdated = await this.storageSvc.hasLaterEvent(wrapped.hashId, transaction, ['emblem-vault']);

        if (isOutdated) {
          // Its event is still returned below, in case it isn't saved yet
        } else if (isWrap) {
          await this.storageSvc.upsertWrappedEthscription({
            ...wrapped,
            wrappedOwner: to,
            active: true,
            status: wrapped.status || 'minted',
            wrappedAtBlock: wrapped.wrappedAtBlock ?? Number(transaction.blockNumber),
            wrappedTxHash: wrapped.wrappedTxHash ?? transaction.hash,
            lastMetadataSyncAt: wrapped.lastMetadataSyncAt || null,
            unwrappedAtBlock: null,
            unwrappedTxHash: null,
          });
        } else if (isUnwrap) {
          // Unwrapping ends the whole token's wrap, every item at once
          if (!unwrapSaved) {
            await this.storageSvc.markWrappedEthscriptionUnwrapped(
              'emblem-vault',
              wrapperContract,
              wrapperTokenId,
              {
                unwrappedAtBlock: Number(transaction.blockNumber),
                unwrappedTxHash: transaction.hash,
              },
            );
            unwrapSaved = true;
          }
        } else {
          await this.storageSvc.upsertWrappedEthscription({
            ...wrapped,
            wrappedOwner: to,
            active: true,
            status: wrapped.status || 'minted',
            lastMetadataSyncAt: wrapped.lastMetadataSyncAt || null,
            unwrappedAtBlock: null,
            unwrappedTxHash: null,
          });
        }

        transfers.push({
          hashId: wrapped.hashId.toLowerCase(),
          wrapperContract,
          wrapperTokenId,
          from,
          to,
          logIndex: Number(log.logIndex),
        });

        events.push({
          txId: getLogEventId(transaction, log.logIndex, wrapped.hashId),
          type: isWrap ? 'wrapped' : isUnwrap ? 'unwrapped' : 'transfer',
          venue: 'emblem-vault',
          hashId: wrapped.hashId.toLowerCase(),
          from,
          to,
          blockHash: transaction.blockHash,
          txIndex: transaction.transactionIndex,
          txHash: transaction.hash,
          blockNumber: Number(transaction.blockNumber),
          blockTimestamp: createdAt,
          value: null,
        });
      }
    }

    return { events, transfers };
  }

  private getWrapperSaleEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
    wrapperTransfers: EmblemVaultTransfer[],
  ): Event[] {
    const tokenIds = [...new Set(wrapperTransfers.map((transfer) => transfer.wrapperTokenId))];

    return tokenIds.flatMap((tokenId) => {
      // A vault can hold several items: its sale is recorded once, on the first-recorded item
      // (the others get the wrapper's transfer), so volume counts it once
      const { hashId } = wrapperTransfers.find((transfer) => transfer.wrapperTokenId === tokenId)!;
      const transfers = wrapperTransfers.filter((transfer) => transfer.wrapperTokenId === tokenId && transfer.hashId === hashId);
      const orders = [
        ...this.getOpenSeaWrapperOrders(receipt, tokenId),
        ...this.getBlurWrapperOrders(receipt, tokenId),
      ];

      return getWrapperSales(transfers, orders, transaction.to).map((sale): Event => ({
        txId: getLogEventId(transaction, sale.logIndex, hashId),
        type: 'HashBought',
        venue: sale.venue,
        hashId,
        from: sale.from,
        to: sale.to,
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: sale.price.toString(),
      }));
    });
  }

  private getOpenSeaWrapperOrders(receipt: TransactionReceipt, wrapperTokenId: string): WrapperOrder[] {
    const seaportLogs = (receipt.logs as Log[]).filter((log) => OPENSEA_SEAPORT_ADDRESSES_L1.has(log.address.toLowerCase()));

    return seaportLogs.flatMap((log): WrapperOrder[] => {
      let decoded: DecodeEventLogReturnType<typeof seaportL1, 'OrderFulfilled'>;
      try {
        decoded = decodeEventLog({
          abi: seaportL1,
          data: log.data,
          topics: (log as any).topics,
        }) as DecodeEventLogReturnType<typeof seaportL1, 'OrderFulfilled'>;
      } catch (error) {
        Logger.warn('Could not decode OpenSea Seaport order log', receipt.transactionHash);
        return [];
      }

      if (decoded.eventName !== 'OrderFulfilled') return [];

      const { offerer, offer, consideration } = decoded.args;
      const isListing = this.includesWrapperToken(offer, wrapperTokenId);
      if (!isListing && !this.includesWrapperToken(consideration, wrapperTokenId)) return [];

      // A listing's price is everything the buyer pays. An offer's price is what the buyer offered,
      // which already includes the fees listed in its consideration.
      const price = this.getPaymentAmount(isListing ? consideration : offer);
      if (price <= BigInt(0)) {
        Logger.warn('OpenSea wrapper sale missing payment amount', receipt.transactionHash);
        return [];
      }

      return [{
        venue: 'opensea',
        side: isListing ? 'seller' : 'buyer',
        maker: offerer.toLowerCase(),
        price,
        logIndex: Number(log.logIndex),
      }];
    });
  }

  private getBlurWrapperOrders(receipt: TransactionReceipt, wrapperTokenId: string): WrapperOrder[] {
    const blurLogs = (receipt.logs as Log[]).filter((log) => log.address.toLowerCase() === BLUR_EXCHANGE_ADDRESS_L1);

    return blurLogs.flatMap((log): WrapperOrder[] => {
      let decoded: DecodeEventLogReturnType<typeof blurExchangeL1, 'OrdersMatched'>;
      try {
        decoded = decodeEventLog({
          abi: blurExchangeL1,
          data: log.data,
          topics: (log as any).topics,
        }) as DecodeEventLogReturnType<typeof blurExchangeL1, 'OrdersMatched'>;
      } catch (error) {
        Logger.warn('Could not decode Blur exchange order log', receipt.transactionHash);
        return [];
      }

      if (decoded.eventName !== 'OrdersMatched') return [];

      const order = this.findBlurWrapperOrder(decoded.args, wrapperTokenId);
      if (!order) return [];

      const paymentToken = order.paymentToken.toLowerCase();
      if (paymentToken !== ETH_ADDRESS && paymentToken !== WETH_ADDRESS_L1) return [];

      return [{
        venue: 'blur',
        side: 'seller',
        maker: decoded.args.sell.trader.toLowerCase(),
        price: BigInt(order.price.toString()),
        logIndex: Number(log.logIndex),
      }];
    });
  }

  private findBlurWrapperOrder(
    args: { sell: BlurOrder; buy: BlurOrder },
    wrapperTokenId: string,
  ): BlurOrder | null {
    const tokenId = BigInt(wrapperTokenId);
    const orders = [args.sell, args.buy];

    return orders.find((order) => (
      order.collection.toLowerCase() === EMBLEM_VAULT_WRAPPER_ADDRESS_L1 &&
      BigInt(order.tokenId.toString()) === tokenId &&
      BigInt(order.price.toString()) > BigInt(0)
    )) || null;
  }

  private includesWrapperToken(items: readonly SeaportItem[], wrapperTokenId: string): boolean {
    const tokenId = BigInt(wrapperTokenId);

    return items.some((item) => (
      Number(item.itemType) === 2 &&
      item.token.toLowerCase() === EMBLEM_VAULT_WRAPPER_ADDRESS_L1 &&
      BigInt(item.identifier.toString()) === tokenId
    ));
  }

  /** The total ETH and WETH in one side of a Seaport order. */
  private getPaymentAmount(items: readonly SeaportItem[]): bigint {
    return items.reduce((sum, item) => {
      const itemType = Number(item.itemType);
      const token = item.token.toLowerCase();
      const isNativeEth = itemType === 0;
      const isWeth = itemType === 1 && token === WETH_ADDRESS_L1;

      if (!isNativeEth && !isWeth) return sum;
      return sum + BigInt(item.amount.toString());
    }, BigInt(0));
  }

  /**
   * EtherPhunks market: listings, sales and delistings (ported from the pre-May 2026 indexer,
   * when EtherPhunks was the primary market). Runs after ethscription transfers for the same
   * transaction have been applied, so escrow deposits are already reflected in owner/prevOwner.
   *
   * The EtherPhunks contract keeps one listing per item, so any new offer replaces the previous
   * one on-chain; an offer from someone other than the escrowing owner is ignored but still
   * clears the stored listing, matching the contract.
   */
  private async processEtherPhunksMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof etherPhunksMarketL1, ContractEventName<typeof etherPhunksMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1);
    const txFrom = transaction.from?.toLowerCase();

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof etherPhunksMarketL1>;
      try {
        decoded = decodeEventLog({ abi: etherPhunksMarketL1, data: log.data, topics: log.topics });
      } catch {
        continue; // other EtherPhunks events (bids, deposits, admin) aren't tracked
      }

      const hashId = decoded.args.phunkId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      // Processing an old block again: the item's current listing is newer than this event
      if (await this.storageSvc.hasLaterEvent(hashId, transaction, ['native-ethscriptions', 'etherphunks-market'])) continue;

      const base = {
        txId: getLogEventId(transaction, log.logIndex, hashId),
        venue: 'etherphunks-market' as const,
        hashId,
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
      };

      if (decoded.eventName === 'PhunkBought') {
        const { fromAddress, toAddress, value } = decoded.args;
        // Only valid listings are stored, so a sale without one isn't a real sale. Since V2_2 anyone
        // who might have deposited an item can list and sell it; only the stored seller's sale is real.
        const listing = await this.storageSvc.getListing(hashId, 'etherphunks-market');
        if (!listing || listing.listedBy?.toLowerCase() !== fromAddress.toLowerCase()) continue;

        const event: Event = {
          ...base,
          type: 'HashBought',
          from: fromAddress.toLowerCase(),
          to: toAddress.toLowerCase(),
          value: value.toString(),
        };

        // Save the event first. Without the listing, a retry would ignore the sale.
        await this.storageSvc.addEvents([event]);
        await this.storageSvc.removeListing(hashId, 'etherphunks-market');
        events.push(event);
      }

      if (decoded.eventName === 'PhunkNoLongerForSale') {
        if (!await this.storageSvc.getListing(hashId, 'etherphunks-market')) continue;

        if (txFrom === ethscription.prevOwner?.toLowerCase()) {
          const event: Event = {
            ...base,
            type: 'HashNoLongerForSale',
            from: txFrom,
            to: zeroAddress,
            value: '0',
          };

          // Save the event first. Without the listing, a retry would ignore the delisting.
          await this.storageSvc.addEvents([event]);
          events.push(event);
        }

        await this.storageSvc.removeListing(hashId, 'etherphunks-market');
      }

      // Since the V2_2 upgrade: listings are per seller, so a delisting only ends that seller's
      if (decoded.eventName === 'PhunkNoLongerForSaleByOwner') {
        const seller = decoded.args.seller.toLowerCase();
        const listing = await this.storageSvc.getListing(hashId, 'etherphunks-market');
        if (!listing || listing.listedBy?.toLowerCase() !== seller) continue;

        if (seller === ethscription.prevOwner?.toLowerCase()) {
          const event: Event = {
            ...base,
            type: 'HashNoLongerForSale',
            from: seller,
            to: zeroAddress,
            value: '0',
          };

          // Save the event first. Without the listing, a retry would ignore the delisting.
          await this.storageSvc.addEvents([event]);
          events.push(event);
        }

        await this.storageSvc.removeListing(hashId, 'etherphunks-market');
      }

      if (decoded.eventName === 'PhunkOfferedByOwner') {
        const { toAddress, minValue } = decoded.args;
        const seller = decoded.args.seller.toLowerCase();
        // Anyone who might have deposited it can list it; only the real depositor's listing counts
        const sellerIsEscrowOwner =
          (!ethscription.prevOwner || ethscription.prevOwner.toLowerCase() === seller) &&
          ethscription.owner?.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1;
        if (!sellerIsEscrowOwner) {
          Logger.warn('EtherPhunks listing not created by the escrowing owner; ignored', hashId);
          continue;
        }

        await this.storageSvc.createListing(transaction, createdAt, hashId, toAddress, minValue, 'etherphunks-market', false, seller);
        events.push({
          ...base,
          type: 'HashOffered',
          from: seller,
          to: toAddress.toLowerCase(),
          value: minValue.toString(),
        });
      }

      if (decoded.eventName === 'PhunkOffered') {
        const { toAddress, minValue } = decoded.args;
        const listerIsEscrowOwner =
          (!ethscription.prevOwner || ethscription.prevOwner.toLowerCase() === txFrom) &&
          ethscription.owner?.toLowerCase() === ETHERPHUNKS_MARKET_ADDRESS_L1;

        if (!listerIsEscrowOwner) {
          Logger.warn('EtherPhunks listing not created by the escrowing owner; clearing stored listing', hashId);
          await this.storageSvc.removeListing(hashId, 'etherphunks-market');
          continue;
        }

        await this.storageSvc.createListing(transaction, createdAt, hashId, toAddress, minValue, 'etherphunks-market');
        events.push({
          ...base,
          type: 'HashOffered',
          from: txFrom,
          to: toAddress.toLowerCase(),
          value: minValue.toString(),
        });
      }
    }

    return events;
  }

  private async processEthscriptionsMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ethscriptionsMarketL1, ContractEventName<typeof ethscriptionsMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETHSCRIPTIONS_MARKET_ADDRESS_L1);

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof ethscriptionsMarketL1, ContractEventName<typeof ethscriptionsMarketL1>>;
      try {
        decoded = decodeEventLog({
          abi: ethscriptionsMarketL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Ethscriptions.com market log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'EthscriptionPurchased') continue;

      const { seller, buyer, ethscriptionId, price } = decoded.args;
      const hashId = ethscriptionId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'ethscriptions-market',
        hashId,
        from: seller.toLowerCase(),
        to: buyer.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: price.toString(),
      });
    }

    return events;
  }

  private async processEtchMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof etchMarketL1, ContractEventName<typeof etchMarketL1>>>[];
    const venueLogs = logs.filter((log) => log.address.toLowerCase() === ETCH_MARKET_ADDRESS_L1);

    for (const log of venueLogs) {
      let decoded: DecodeEventLogReturnType<typeof etchMarketL1, ContractEventName<typeof etchMarketL1>>;
      try {
        decoded = decodeEventLog({
          abi: etchMarketL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Etch market log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'EthscriptionOrderExecuted') continue;

      const { seller, buyer, ethscriptionId, currency, price } = decoded.args;
      if (currency.toLowerCase() !== ETH_ADDRESS) continue;

      const hashId = ethscriptionId.toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'etch-market',
        hashId,
        from: seller.toLowerCase(),
        to: buyer.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: price.toString(),
      });
    }

    return events;
  }

  private async processOrdexMarketEvents(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date,
  ): Promise<Event[]> {
    const matchLogs = this.decodeOrdexMatchLogs(transaction, receipt);
    if (matchLogs.length !== 1) return [];

    const events: Event[] = [];
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ethscriptionsTransferProxyL1, ContractEventName<typeof ethscriptionsTransferProxyL1>>>[];
    const transferLogs = logs.filter((log) => log.address.toLowerCase() === ETHSCRIPTIONS_TRANSFER_PROXY_ADDRESS_L1);

    for (const log of transferLogs) {
      let decoded: DecodeEventLogReturnType<typeof ethscriptionsTransferProxyL1, ContractEventName<typeof ethscriptionsTransferProxyL1>>;
      try {
        decoded = decodeEventLog({
          abi: ethscriptionsTransferProxyL1,
          data: log.data,
          topics: log.topics,
        });
      } catch (error) {
        Logger.warn(`Could not decode Ordex transfer proxy log`, transaction.hash);
        continue;
      }

      if (decoded.eventName !== 'InternalItemTransfer') continue;

      const { from, to, itemId } = decoded.args;
      const hashId = toHex(itemId, { size: 32 }).toLowerCase();
      const ethscription = await this.storageSvc.checkEthscriptionExistsByHashId(hashId);
      if (!ethscription) continue;

      events.push({
        txId: getLogEventId(transaction, log.logIndex, hashId),
        type: 'HashBought',
        venue: 'ordex-market',
        hashId,
        from: from.toLowerCase(),
        to: to.toLowerCase(),
        blockHash: transaction.blockHash,
        txIndex: transaction.transactionIndex,
        txHash: transaction.hash,
        blockNumber: Number(transaction.blockNumber),
        blockTimestamp: createdAt,
        value: matchLogs[0].pricePerItem.toString(),
      });
    }

    return events;
  }

  private decodeOrdexMatchLogs(
    transaction: Transaction,
    receipt: TransactionReceipt,
  ): Array<{ pricePerItem: bigint }> {
    const logs = receipt.logs as Log<bigint, number, false, ExtractAbiEvent<typeof ordexMarketL1, ContractEventName<typeof ordexMarketL1>>>[];

    return logs.flatMap((log) => {
      if (log.address.toLowerCase() !== ORDEX_MARKET_ADDRESS_L1) return [];

      try {
        const decoded: any = decodeEventLog({
          abi: ordexMarketL1,
          data: log.data,
          topics: log.topics,
        });

        if (decoded.eventName !== 'Match') return [];

        const newLeftFill = BigInt(decoded.args.newLeftFill.toString());
        const newRightFill = BigInt(decoded.args.newRightFill.toString());
        if (newRightFill <= BigInt(0)) return [];

        return [{ pricePerItem: newLeftFill / newRightFill }];
      } catch (error) {
        Logger.warn(`Could not decode Ordex match log`, transaction.hash);
        return [];
      }
    });
  }
}
