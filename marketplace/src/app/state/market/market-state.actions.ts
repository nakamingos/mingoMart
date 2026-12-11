import { createAction, props } from '@ngrx/store';

import { MarketItem } from '@/models/db';
import { MarketState, MarketType } from '@/models/market.state';
import { TraitFilter } from '@/models/global-state';
import { SortOption } from '@/models/sorts.model';

export const setMarketSlug = createAction(
  '[Market State] Set Market slug',
  /**
   * loadMarketData: false (item pages) sets the collection without loading its grid preview,
   * listings and activity, which only collection pages and grids show
   */
  props<{ marketSlug: MarketState['marketSlug']; loadMarketData?: boolean }>()
);

export const setMarketType = createAction(
  '[Market State] Set Market Type',
  props<{ marketType: MarketType }>()
);

export const setActiveSort = createAction(
  '[Market State] Set Active Sort',
  props<{ activeSort: SortOption }>()
);

export const setActiveTraitFilters = createAction(
  '[Market State] Set Active Trait Filters',
  props<{ traitFilters: TraitFilter }>()
);

export const setSelectedMarketItems = createAction(
  '[Market State] Set Selected Market Items',
  props<{ selectedMarketItems: MarketItem[] }>()
);

export const resetMarketState = createAction(
  '[Market State] Reset Market State',
);

export const setMarketData = createAction(
  '[Market State] Set Market Data',
  props<{ marketData: MarketItem[] }>()
);

export const setAuctionData = createAction(
  '[Market State] Set Auction Data',
  props<{ auctionData: MarketItem[] }>()
);

export const fetchOwned = createAction(
  '[Market State] Fetch Owned',
);

export const setOwned = createAction(
  '[Market State] Set Owned',
  props<{ owned: MarketItem[] }>()
);

export const setAll = createAction(
  '[Market State] Set All',
  props<{ all: MarketItem[] }>()
);

export const setActiveMarketRouteData = createAction(
  '[Market State] Set Active Market Route Data',
  props<{ activeMarketRouteData: MarketState['activeMarketRouteData'] }>()
);

export const clearActiveMarketRouteData = createAction(
  '[Market State] Clear Active Market Route Data',
);

export const triggerDataRefresh = createAction(
  '[Market State] Trigger Data Refresh'
);

export const setPagination = createAction(
  '[Market State] Set Pagination',
  props<{ pagination: MarketState['pagination'] }>()
);
