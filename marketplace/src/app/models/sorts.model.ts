import { MarketType } from './market.state';

export type MarketSorts = { [key in MarketType]: SortOption[] }

export enum SortOption {
  PRICE_LOW = 'price-low',
  PRICE_HIGH = 'price-high',
  RANK_HIGH = 'rank-high',
  RANK_LOW = 'rank-low',
  ID = 'id',
  RECENTLY_LISTED = 'recently-listed',
  RECENTLY_RECEIVED = 'recently-received',
  OLDEST_RECEIVED = 'oldest-received',
  COST_HIGH = 'cost-high',
  COST_LOW = 'cost-low',
  RECENTLY_CREATED = 'recently-created',
  LAST_SALE_HIGH = 'last-sale-high',
  LAST_SALE_LOW = 'last-sale-low',
  RECENTLY_TRANSFERRED = 'recently-transferred',
  OLDEST = 'oldest',
  RECENTLY_SOLD = 'recently-sold',
  FLOOR_LOW = 'floor-low',
  FLOOR_HIGH = 'floor-high',
}
