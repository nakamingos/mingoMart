import { Attribute } from './attributes';
import { Collection } from './data.state';
import { EventType, EventVenue } from './global-state';

export interface Account {
  id: string;
  marketItems?: MarketItem[];
}

export interface MarketItem {
  slug: string
  hashId: string
  tokenId: number
  createdAt: string
  owner: string
  prevOwner: string | null
  sha: string

  imageUri?: string | null
  creator?: string | null

  /** Held in Mingo Mart's escrow. */
  isEscrowed?: boolean;
  /** Held in another market's escrow for prevOwner (see constants/escrow-venues). */
  escrowVenue?: EventVenue | null;
  /** That market's public listing by prevOwner, if any. Never a Mingo Mart listing. */
  externalListing?: ExternalListing | null;
  isBridged?: boolean;
  isAuctioned?: boolean;
  /** When the owner last got it (the Owned grids' Recently Received sort) */
  receivedAt?: string | null;
  /** What the owner paid for it in wei: their last purchase of it (Owned grids) */
  cost?: string | null;
  /** Its last sale price in wei, to anyone */
  lastSale?: string | null;
  /** When it last sold (For Sale, Auctions) */
  lastSoldAt?: string | null;
  /** When it last changed hands (For Sale, Auctions) */
  lastTransferredAt?: string | null;
  /** Its collection's floor in wei (the wallet page's Lowest/Highest Floor sorts) */
  collectionFloor?: string | null;

  attributes?: Attribute[]
  listing?: Listing | null
  bid?: Bid | null
  event?: Event | null

  auction?: Auction | null

  collection?: Partial<Collection>;

  isSupported?: boolean
  consensus?: boolean
  /** The item's number among all Ethscriptions (from the Ethscriptions API, with the owner check) */
  ethscriptionNumber?: string | null
  /**
   * For an ethscription outside our collections: its creation and transfers, from the ethscriptions
   * API (newest first), shown as its transaction history
   */
  externalHistory?: Event[] | null

  nft?: {
    owner: string
    tokenId: number
  }

  /** Wrapped by another venue (e.g. Emblem Vault): the item sits at vaultAddress, and owner holds the wrapper token (tokenId). */
  wrap?: {
    venue: EventVenue
    owner: string | null
    vaultAddress: string
    tokenId?: string
    contract?: string
    /** How many items the wrapper token holds (more than 1: sold together, as a bundle) */
    bundleSize?: number
  } | null

  loading: boolean
}

export interface Bid {
  createdAt: string
  fromAddress: string
  hashId: string
  value: string
  txHash?: string
}
export interface Event {
  blockHash: string
  blockNumber: number | null
  blockTimestamp: string | null
  from: string
  hashId: string
  sha: string
  id: number
  to: string
  txHash: string
  txId: string
  txIndex: string | null
  value: string | null
  type: EventType | null
  venue?: EventVenue | null

  slug?: string
  tokenId?: number | null
  /**
   * Wrapper tokens that have held this item ("contract:tokenId"), to recognize a bundle's events in
   * Recent Activity. Only set on events that share their transaction with others.
   */
  wrapTokens?: string[]
  /** On an item page: a sale of the bundle (several items in one Emblem vault) this item was in */
  bundle?: boolean
  /**
   * On a bundle sale in Recent Activity's Sold feed: the bundle's other items, which moved in the
   * same transaction (the sale is recorded on one item only)
   */
  bundleItems?: { hashId: string; tokenId?: number | null; sha: string }[]
}
export interface ExternalListing {
  venue: EventVenue
  createdAt: string
  minValue: string
  listedBy?: string
  /** For a wrapped item: how many items the listing sells together */
  bundleSize?: number
}

export interface Listing {
  createdAt: string
  hashId: string
  listed: boolean
  listedBy: string
  minValue: string
  toAddress: string | null
  txHash?: string
}

export interface User {
  address: string
  createdAt: string
}

export interface Auction {
  auctionId: number
  hashId: string
  prevOwner: string | null
  amount: string
  startTime: string | null
  endTime: string | null
  bidder: string | null
  settled: boolean,
  duration: number,
  minBidIncrementPercentage: number,
  timeBuffer: number,
  /** Lowest first bid, in wei */
  reservePrice: string,

  createdAt?: string
}

export interface AuctionBid {
  id: number
  createdAt: string
  auctionId: number
  fromAddress: string
  amount: string
  extended: boolean
  txHash: string
}
