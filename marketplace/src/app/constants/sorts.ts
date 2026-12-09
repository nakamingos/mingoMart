import { MarketType } from '@/models/market.state';
import { MarketSorts, SortOption } from '@/models/sorts.model';

// Each grid's original sorts first, then the newer ones that make sense for it, in the order the
// user chose (Owned and the wallet page: received, floors, costs, created, last sale; For Sale,
// All and Auctions: last sales, transferred, created, oldest, sold)
export const marketSorts: MarketSorts = {
  listings: [
    SortOption.PRICE_LOW,
    SortOption.PRICE_HIGH,
    SortOption.RANK_LOW,
    SortOption.RANK_HIGH,
    SortOption.RECENTLY_LISTED,
    SortOption.ID,
    SortOption.LAST_SALE_HIGH,
    SortOption.LAST_SALE_LOW,
    SortOption.RECENTLY_TRANSFERRED,
    SortOption.RECENTLY_CREATED,
    SortOption.OLDEST,
    SortOption.RECENTLY_SOLD,
  ],
  owned: [
    SortOption.PRICE_LOW,
    SortOption.PRICE_HIGH,
    SortOption.RANK_LOW,
    SortOption.RANK_HIGH,
    SortOption.RECENTLY_LISTED,
    SortOption.ID,
    SortOption.RECENTLY_RECEIVED,
    SortOption.OLDEST_RECEIVED,
    SortOption.COST_HIGH,
    SortOption.COST_LOW,
    SortOption.RECENTLY_CREATED,
    SortOption.LAST_SALE_HIGH,
  ],
  // Sorted by the database (fetch_all_with_pagination)
  all: [
    SortOption.ID,
    SortOption.RANK_LOW,
    SortOption.RANK_HIGH,
    SortOption.PRICE_LOW,
    SortOption.PRICE_HIGH,
    SortOption.RECENTLY_LISTED,
    SortOption.LAST_SALE_HIGH,
    SortOption.LAST_SALE_LOW,
    SortOption.RECENTLY_TRANSFERRED,
    SortOption.RECENTLY_CREATED,
    SortOption.OLDEST,
    SortOption.RECENTLY_SOLD,
  ],
  activity: [
    SortOption.PRICE_LOW,
    SortOption.PRICE_HIGH,
    SortOption.RANK_LOW,
    SortOption.RANK_HIGH,
    SortOption.RECENTLY_LISTED,
    SortOption.ID,
  ],
  auctions: [
    SortOption.RANK_LOW,
    SortOption.RANK_HIGH,
    SortOption.ID,
    SortOption.LAST_SALE_HIGH,
    SortOption.LAST_SALE_LOW,
    SortOption.RECENTLY_TRANSFERRED,
    SortOption.RECENTLY_CREATED,
    SortOption.OLDEST,
    SortOption.RECENTLY_SOLD,
  ],
};

export const sortLabels = {
  [SortOption.PRICE_LOW]: 'Price Low',
  [SortOption.PRICE_HIGH]: 'Price High',
  [SortOption.RANK_LOW]: 'Rank Low',
  [SortOption.RANK_HIGH]: 'Rank High',
  [SortOption.RECENTLY_LISTED]: 'Recently Listed',
  [SortOption.ID]: 'Token ID',
  [SortOption.RECENTLY_RECEIVED]: 'Recently Received',
  [SortOption.OLDEST_RECEIVED]: 'Oldest Received',
  [SortOption.COST_HIGH]: 'Highest Cost',
  [SortOption.COST_LOW]: 'Lowest Cost',
  [SortOption.RECENTLY_CREATED]: 'Recently Created',
  [SortOption.LAST_SALE_HIGH]: 'Highest Last Sale',
  [SortOption.LAST_SALE_LOW]: 'Lowest Last Sale',
  [SortOption.RECENTLY_TRANSFERRED]: 'Recently Transferred',
  [SortOption.OLDEST]: 'Oldest',
  [SortOption.RECENTLY_SOLD]: 'Recently Sold',
  [SortOption.FLOOR_LOW]: 'Lowest Floor',
  [SortOption.FLOOR_HIGH]: 'Highest Floor',
};

/**
 * The wallet page (an address's items in every collection, mixed): the Owned grid's sorts, but no
 * token IDs (they're per collection; ranks are too, but still worth sorting by) and with floors.
 */
export const walletSorts: SortOption[] = [
  SortOption.PRICE_LOW,
  SortOption.PRICE_HIGH,
  SortOption.RANK_LOW,
  SortOption.RANK_HIGH,
  SortOption.RECENTLY_LISTED,
  SortOption.RECENTLY_RECEIVED,
  SortOption.OLDEST_RECEIVED,
  SortOption.FLOOR_HIGH,
  SortOption.FLOOR_LOW,
  SortOption.COST_HIGH,
  SortOption.COST_LOW,
  SortOption.RECENTLY_CREATED,
  SortOption.LAST_SALE_HIGH,
];

export const walletDefaultSort = SortOption.RECENTLY_RECEIVED;

export const defaultSort: Record<MarketType, SortOption> = {
  listings: SortOption.PRICE_LOW,
  owned: SortOption.PRICE_LOW,
  all: SortOption.ID,
  activity: SortOption.RECENTLY_LISTED,
  auctions: SortOption.ID,
};
