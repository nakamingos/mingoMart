import { Event, MarketItem } from './db';

export interface Collection {
  id: number;
  slug: string;
  name: string;
  singleName: string;
  pluralName: string;
  description: string;
  supply: number;
  active: boolean;
  isMinting: boolean;
  mintEnabled: boolean;
  hasBackgrounds: boolean;
  hasTransparentImages: boolean;
  notifications: boolean;
  standalone: boolean;

  // Optional fields
  image?: string;
  createdAt?: string;
  posterHashId?: string;
  website?: string;
  twitter?: string;
  discord?: string;
  defaultBackground?: string | null;
  mainTraits?: string[];
  attributeOrder?: string[];
  contractAddress?: string;
  type?: 'nft' | 'inscription';
  /** When the indexer last rewrote the collection's attributes file (e.g. with new ranks) */
  attributesUpdatedAt?: string | null;
  /** Where item ranks come from; 'none' means the collection has no ranks */
  rarity?: 'none' | 'openrarity' | 'metadata';

  // Arrays
  adminAddress?: string[];
  ignoredTraitFilters: string[];
  ignoredTraitFiltersForCounts: string[];

  // Runtime fields
  previews?: MarketItem[];
  stats?: {
    sales: number;
    volume: number;
  };
}

export interface DataState {
  usd: number | null;
  events: Event[] | null;
  /** Events just past the loaded ones, so a bundle cut off by "View More" can be shown in full */
  eventsLookahead: Event[];
  hasMoreEvents: boolean;
  userOpenBids: MarketItem[];

  txHistory: any[] | null;
  leaderboard: any[] | null;
  collections: Collection[];
  activeCollection: Collection | null;
}
