import { PostgrestError } from '@supabase/supabase-js';

export interface EthscriptionResponse {
  data: Ethscription[];
  error: PostgrestError | null;
}

export interface CollectionResponse {
  data: Collection[];
  error: PostgrestError | null;
}

export interface EventResponse {
  data: Event[];
  error: PostgrestError | null;
}

export interface CommentResponse {
  data: DBComment[];
  error: PostgrestError | null;
}

export interface AttributesResponse {
  data: AttributeItem[];
  error: PostgrestError | null;
}

export interface UserResponse {
  data: User[];
  error: PostgrestError | null;
}

export interface ListingResponse {
  data: Listing[];
  error: PostgrestError | null;
}

export interface BidResponse {
  data: Bid[];
  error: PostgrestError | null;
}

export interface AuctionResponse {
  data: Auction[];
  error: PostgrestError | null;
}

export interface AuctionBidResponse {
  data: AuctionBid[];
  error: PostgrestError | null;
}

export interface WrappedEthscriptionResponse {
  data: WrappedEthscription[];
  error: PostgrestError | null;
}

export interface Listing {
  hashId: string
  venue: EventVenue
  createdAt: Date
  listed: boolean
  toAddress: string | null
  listedBy: string
  txHash: string
  minValue: number
}

export interface Bid {
  hashId: string
  txHash: string
  createdAt: Date;
  value: string;
  fromAddress: string;
}

export interface Auction {
  /** The auction house running it, lowercase. Each auction house numbers its auctions from 1. */
  auctionHouse: string;
  auctionId: bigint;
  createdAt: Date;
  hashId: string;
  prevOwner: string | null;
  amount: string;
  startTime: Date | null;
  endTime: Date | null;
  bidder: string | null;
  settled: boolean;
  /** Seconds */
  duration: number | null;
  minBidIncrementPercentage: number | null;
  /** Seconds */
  timeBuffer: number | null;
  /** Wei */
  reservePrice: string;
}

export interface AuctionBid {
  id: bigint;
  /** The bid's log, from getLogEventId */
  txId: string | null;
  createdAt: Date;
  auctionHouse: string;
  auctionId: bigint;
  fromAddress: string;
  amount: string;
  extended: boolean;
  txHash: string | null;
}

export interface Ethscription {
  hashId: string;
  createdAt: Date | null;
  creator: string | null;
  owner: string | null;
  sha: string;
  tokenId: number | null;
  prevOwner: string;
  slug: string | null;
  locked: boolean;
  /** Wei the original recipient paid to mint (null = unknown, 0 = free). See import-mint-costs.ts. */
  mintCost?: string | null;
  mintKind?: 'paid' | 'free' | 'airdrop' | null;
}

export interface WrappedEthscription {
  hashId: string;
  wrapperVenue: EventVenue;
  wrapperContract: string;
  wrapperTokenId: string;
  vaultAddress: string | null;
  wrappedOwner: string | null;
  active: boolean;
  status: string | null;
  metadataUrl: string | null;
  metadata: Record<string, any> | null;
  wrappedAtBlock: number | null;
  unwrappedAtBlock: number | null;
  wrappedTxHash: string | null;
  unwrappedTxHash: string | null;
  lastMetadataSyncAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export type WrappedEthscriptionUpsert = Omit<
  WrappedEthscription,
  'createdAt' | 'updatedAt'
>;

export interface Collection {
  slug: string;
  createdAt: Date;
  posterHashId?: string;
  name: string;
  description?: string;
  image?: string;
  singleName?: string;
  /** If it's empty, the plural is singleName plus an "s". */
  pluralName?: string | null;
  attributeOrder?: string[];
  active: boolean;
  supply: number;
  id: number;
  website?: string;
  twitter?: string;
  discord?: string;
  isMinting: boolean;
  hasBackgrounds: boolean;
  hasTransparents: boolean;
  notifications: boolean;
  mintEnabled: boolean;
  defaultBackground?: string;
  standalone: boolean;
}

export interface Event {
  txId: string;
  type: EventType;
  venue?: EventVenue | null;
  hashId: string | null;
  from: string | null;
  to: string | null;
  blockHash: string | null;
  txIndex: number | null;
  txHash: string;
  blockNumber: number | null;
  blockTimestamp: Date | null;
  value: string | null;
  l2?: boolean;
}

export interface DBComment {
  id: string;
  topic: string;
  topicType: string;
  content: string;
  version: string;
  createdAt: Date;
  from: string;
  deleted?: boolean;
  encoding?: string;
  type?: string;
}

export interface AttributeItem {
  sha: string;
  values: {k: string, v: string | string[]}[];
  slug: string;
  tokenId: number | null;
}

export interface User {
  createdAt: Date;
  address: string;
}

export interface EthscriptionWithCollectionAndAttributes {
  ethscription: Ethscription;
  collection: Collection;
  attributes: AttributeItem;
}

export type EventVenue = 'native-ethscriptions' | 'mingomart-market' | 'mingomart-auction' | 'etherphunks-market' | 'floored-market' | 'ethscriptions-market' | 'etch-market' | 'ordex-market' | 'emblem-vault' | 'opensea' | 'blur';

export type EventType = 'transfer' | 'sale' | 'created' | 'burned' | 'wrapped' | 'unwrapped' | 'HashOffered' | 'HashBought' | 'HashNoLongerForSale' | 'AuctionCreated' | 'AuctionBid' | 'AuctionExtended' | 'AuctionSettled';
