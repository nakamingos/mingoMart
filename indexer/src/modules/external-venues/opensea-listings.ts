import { zeroAddress } from 'viem';

import * as db from '@/modules/storage/models/db';

/**
 * OpenSea listings of Emblem-wrapped items. They're off-chain orders, so they're read from
 * OpenSea's API rather than the chain. This file decides what to save; OpenSeaListingsService
 * fetches and saves.
 */

export const OPENSEA_API_BASE = 'https://api.opensea.io/api/v2' as const;
/** OpenSea's collection for Emblem's ethscriptions wrapper contract */
export const OPENSEA_EMBLEM_COLLECTION_SLUG = 'ethscriptions' as const;
/** A seller changing their own price this soon after their last "Offered" updates the listing without adding another */
export const PRICE_CHANGE_EVENT_GAP_MS = 60 * 60 * 1000;

export interface OpenSeaListing {
  orderHash: string;
  contract: string;
  tokenId: string;
  maker: string;
  /** What a buyer pays, in wei */
  price: bigint;
  createdAt: Date;
  /** Unix seconds */
  startTime: number;
  endTime: number;
}

export interface WrapState {
  hashId: string;
  wrapperTokenId: string;
  vaultAddress: string | null;
  wrappedOwner: string | null;
  /** Where the item is now: the wrap only counts while this is the vault */
  owner: string | null;
}

export interface BestListing {
  hashId: string;
  wrapperTokenId: string;
  listing: OpenSeaListing;
}

/** One listing from OpenSea's API, or null if it isn't an active, public ETH listing of one NFT */
export function parseOpenSeaListing(raw: any): OpenSeaListing | null {
  if (raw?.status && raw.status !== 'ACTIVE') return null;
  if (raw?.chain && raw.chain !== 'ethereum') return null;
  const price = raw?.price?.current;
  if (!raw?.order_hash || !raw?.asset?.contract || raw.asset.identifier == null || !price?.value) return null;
  if (price.currency !== 'ETH' || Number(price.decimals) !== 18) return null;
  if (raw.remaining_quantity != null && Number(raw.remaining_quantity) < 1) return null;
  const parameters = raw.protocol_data?.parameters;
  const maker = parameters?.offerer;
  if (!maker) return null;
  return {
    orderHash: String(raw.order_hash).toLowerCase(),
    contract: String(raw.asset.contract).toLowerCase(),
    tokenId: String(raw.asset.identifier),
    maker: String(maker).toLowerCase(),
    price: BigInt(price.value),
    createdAt: new Date(Number(raw.order_created_at ?? parameters.startTime) * 1000),
    startTime: Number(parameters.startTime ?? 0),
    endTime: Number(parameters.endTime ?? 0),
  };
}

/**
 * Each item's cheapest valid listing: on our wrapper contract, live right now, and made by
 * whoever holds the wrapper NFT while the item is still in its vault. A vault holding several
 * items is listed as one bundle, so each of its items gets the listing.
 */
export function bestListingsByItem(
  listings: OpenSeaListing[],
  wraps: WrapState[],
  wrapperContract: string,
  nowSeconds: number,
): Map<string, BestListing> {
  const wrapsByToken = new Map<string, WrapState[]>();
  for (const wrap of wraps) wrapsByToken.set(wrap.wrapperTokenId, [...(wrapsByToken.get(wrap.wrapperTokenId) ?? []), wrap]);
  const best = new Map<string, BestListing>();

  for (const listing of listings) {
    if (listing.contract !== wrapperContract.toLowerCase()) continue;
    if (listing.startTime > nowSeconds || (listing.endTime && listing.endTime <= nowSeconds)) continue;
    for (const wrap of wrapsByToken.get(listing.tokenId) ?? []) {
      if (!wrap.vaultAddress || wrap.owner !== wrap.vaultAddress) continue;
      if (!wrap.wrappedOwner || listing.maker !== wrap.wrappedOwner) continue;

      const current = best.get(wrap.hashId);
      const cheaper = !current
        || listing.price < current.listing.price
        || (listing.price === current.listing.price && listing.createdAt < current.listing.createdAt);
      if (cheaper) best.set(wrap.hashId, { hashId: wrap.hashId, wrapperTokenId: wrap.wrapperTokenId, listing });
    }
  }
  return best;
}

export interface ListingDiff {
  /** Items with no listing saved yet */
  added: BestListing[];
  /** A different seller or price */
  changed: { best: BestListing; stored: db.Listing; sellerChanged: boolean }[];
  /** The same seller and price under a new order (e.g. a relisting bot): only the order hash changes */
  relisted: { best: BestListing; stored: db.Listing }[];
  /** Saved listings that aren't listed anymore */
  removed: db.Listing[];
}

export function diffListings(best: Map<string, BestListing>, stored: db.Listing[]): ListingDiff {
  const storedByItem = new Map(stored.map((listing) => [listing.hashId, listing]));
  const diff: ListingDiff = { added: [], changed: [], relisted: [], removed: [] };

  for (const item of best.values()) {
    const saved = storedByItem.get(item.hashId);
    if (!saved) {
      diff.added.push(item);
      continue;
    }
    const sellerChanged = saved.listedBy !== item.listing.maker;
    if (sellerChanged || String(saved.minValue) !== item.listing.price.toString()) {
      diff.changed.push({ best: item, stored: saved, sellerChanged });
    } else if (saved.txHash !== item.listing.orderHash) {
      diff.relisted.push({ best: item, stored: saved });
    }
  }
  for (const saved of stored) {
    if (!best.has(saved.hashId)) diff.removed.push(saved);
  }
  return diff;
}

/** A past listing from OpenSea's events API */
export interface HistoricListing {
  orderHash: string;
  contract: string;
  tokenId: string;
  maker: string;
  price: bigint;
  createdAt: Date;
}

/** One listing event from OpenSea's events API, or null if it isn't a public ETH listing of one NFT */
export function parseHistoricListing(raw: any): HistoricListing | null {
  if (raw?.event_type !== 'order' || raw?.order_type !== 'listing') return null;
  if (raw?.chain && raw.chain !== 'ethereum') return null;
  if (raw?.is_private_listing) return null;
  if (raw?.quantity != null && Number(raw.quantity) !== 1) return null;
  const payment = raw?.payment;
  if (!payment?.quantity || String(payment.token_address).toLowerCase() !== zeroAddress || Number(payment.decimals ?? 18) !== 18) return null;
  if (!raw?.order_hash || !raw?.maker || !raw?.asset?.contract || raw.asset.identifier == null) return null;
  return {
    orderHash: String(raw.order_hash).toLowerCase(),
    contract: String(raw.asset.contract).toLowerCase(),
    tokenId: String(raw.asset.identifier),
    maker: String(raw.maker).toLowerCase(),
    price: BigInt(payment.quantity),
    createdAt: new Date(Number(raw.start_date ?? raw.event_timestamp) * 1000),
  };
}

/** Whether a listing is news after the item's last "Offered": a new seller, or a new price not just after the last */
export function isNewOffer(
  last: { from: string | null; value: string | null; blockTimestamp: Date | string | null } | null,
  maker: string,
  price: bigint,
  at: Date,
): boolean {
  if (!last || last.from?.toLowerCase() !== maker) return true;
  if (last.value === price.toString()) return false; // the same listing again (e.g. a relisting bot)
  return !last.blockTimestamp || at.getTime() - new Date(last.blockTimestamp).getTime() >= PRICE_CHANGE_EVENT_GAP_MS;
}

/**
 * "Offered" events for past listings: each item in the listed vault, oldest first, keeping only
 * listings that are news after the previous one (isNewOffer).
 */
export function historicOfferedEvents(
  listings: HistoricListing[],
  wraps: { hashId: string; wrapperTokenId: string }[],
  wrapperContract: string,
): db.Event[] {
  const itemsByToken = new Map<string, string[]>();
  for (const wrap of wraps) itemsByToken.set(wrap.wrapperTokenId, [...(itemsByToken.get(wrap.wrapperTokenId) ?? []), wrap.hashId]);

  const lastByItem = new Map<string, db.Event>();
  const events: db.Event[] = [];
  const ordered = [...listings].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.orderHash.localeCompare(b.orderHash));
  for (const listing of ordered) {
    if (listing.contract !== wrapperContract.toLowerCase()) continue;
    for (const hashId of itemsByToken.get(listing.tokenId) ?? []) {
      if (!isNewOffer(lastByItem.get(hashId) ?? null, listing.maker, listing.price, listing.createdAt)) continue;
      const event = offeredEvent({ hashId, wrapperTokenId: listing.tokenId, listing: { ...listing, startTime: 0, endTime: 0 } });
      lastByItem.set(hashId, event);
      events.push(event);
    }
  }
  return events;
}

/** An OpenSea order's event id for one item: a bundle's order covers several items */
export function openSeaEventId(orderHash: string, hashId: string, suffix = ''): string {
  return `opensea-${orderHash}-${hashId}${suffix}`.toLowerCase();
}

/** "Offered" for a listing, timed when it was made on OpenSea */
export function offeredEvent(item: BestListing): db.Event {
  const { listing } = item;
  return {
    txId: openSeaEventId(listing.orderHash, item.hashId),
    type: 'HashOffered',
    venue: 'opensea',
    hashId: item.hashId,
    from: listing.maker,
    to: zeroAddress,
    blockHash: '',
    txIndex: -1,
    txHash: listing.orderHash,
    blockNumber: null,
    blockTimestamp: listing.createdAt,
    value: listing.price.toString(),
  };
}

/** "Offer Withdrawn" for a listing that ended without a sale */
export function withdrawnEvent(stored: db.Listing, at: Date): db.Event {
  return {
    txId: openSeaEventId(stored.txHash, stored.hashId, '-withdrawn'),
    type: 'HashNoLongerForSale',
    venue: 'opensea',
    hashId: stored.hashId,
    from: stored.listedBy,
    to: zeroAddress,
    blockHash: '',
    txIndex: -1,
    txHash: stored.txHash,
    blockNumber: null,
    blockTimestamp: at,
    value: null,
  };
}
