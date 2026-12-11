import { GlobalState } from '@/models/global-state';
import { Injectable } from '@angular/core';
import { Actions, createEffect, ofType } from '@ngrx/effects';
import { ROUTER_NAVIGATION, RouterNavigationPayload, getRouterSelectors } from '@ngrx/router-store';
import { Store } from '@ngrx/store';

import { combineLatest, distinctUntilChanged, filter, forkJoin, from, map, mergeMap, of, scan, share, switchMap, take, tap, withLatestFrom } from 'rxjs';

import * as marketStateActions from '../market/market-state.actions';
import * as marketStateSelectors from '../market/market-state.selectors';

import * as dataStateActions from '../data/data-state.actions';
import * as dataStateSelectors from '../data/data-state.selectors';

import * as appStateActions from '../app/app-state.actions';
import * as appStateSelectors from '../app/app-state.selectors';

import { DataService } from '@/services/data.service';
import { AttributesService } from '@/services/attributes.service';
import { Web3Service } from '@/services/web3.service';
import { MarketState, MarketType } from '@/models/market.state';

import { MarketItem, Event } from '@/models/db';
import { defaultSort, marketSorts, walletDefaultSort } from '@/constants/sorts';
import { SortOption } from '@/models/sorts.model';
import { Collection } from '@/models/data.state';

const EVENT_PAGE_SIZE = 24;
/** Past each page: enough for the biggest bundle's cards (12 items: its sale and its transfers) */
const EVENT_LOOKAHEAD = 24;
const EVENT_FETCH_SIZE = EVENT_PAGE_SIZE + EVENT_LOOKAHEAD;

@Injectable()
export class MarketStateEffects {

  defaultFetchLength = 249;

  /**
   * The collection whose grid preview, listings and activity to load: each time a collection page
   * or grid makes a collection current, unless its data is still loaded. Item pages make their
   * collection current without loading (loadMarketData: false). Changing the collection clears the
   * loaded data (the reducer), so coming back to one loads it again.
   */
  private marketSlugToLoad$ = this.actions$.pipe(
    ofType(marketStateActions.setMarketSlug),
    scan((acc, { marketSlug, loadMarketData }) => {
      const loaded = marketSlug === acc.current && acc.loaded;
      const load = loadMarketData !== false && !loaded;
      return { current: marketSlug, loaded: loaded || load, load };
    }, { current: '' as string, loaded: false, load: false }),
    filter(({ load }) => load),
    map(({ current }) => ({ marketSlug: current })),
    share(),
  );

  setMarketFromRoute$ = createEffect(() => this.actions$.pipe(
    ofType(ROUTER_NAVIGATION),
    withLatestFrom(
      this.store.select(getRouterSelectors().selectQueryParams),
      this.store.select(getRouterSelectors().selectRouteParams),
      this.store.select(appStateSelectors.selectConfig),
    ),
    mergeMap(([{ payload }, queryParams, routeParams, config]) => {
      // The wallet page (wallet/:address) is an Owned grid of every collection
      const isWalletPage = !routeParams['marketType'] && !!routeParams['address'];
      const marketType = (isWalletPage ? 'owned' : routeParams['marketType']) as MarketType;

      const actions: any[] = [
        marketStateActions.setMarketType({ marketType }),
      ];

      // Use route params if available
      let marketSlug = routeParams['slug'];

      // Use default slug if no slug is available
      const { event } = payload as RouterNavigationPayload;
      if (event.urlAfterRedirects === '/') marketSlug = config.defaultCollection;

      // Set market slug if available
      if (marketSlug) {
        actions.push(marketStateActions.setMarketSlug({ marketSlug }));
      }

      actions.push(marketStateActions.setActiveTraitFilters({ traitFilters: queryParams }));
      actions.push(marketStateActions.setActiveSort({ activeSort: isWalletPage ? walletDefaultSort : defaultSort[marketType] }));
      return actions;
    })
  ));

  onMarketTypeChanged$ = createEffect(() => this.actions$.pipe(
    ofType(marketStateActions.setMarketType),
    withLatestFrom(
      this.store.select(marketStateSelectors.selectMarketType),
      this.store.select(getRouterSelectors().selectRouteParam('slug')),
      this.store.select(getRouterSelectors().selectQueryParam('address')),
      this.store.select(getRouterSelectors().selectRouteParam('address')),
    ),
    filter(([, marketType]) => marketType !== 'all'),
    switchMap(([action, marketType, marketSlug, queryAddress, walletPageAddress]) => {
      // console.log({ action, marketType, marketSlug, queryAddress });

      if (marketType === 'owned' && walletPageAddress) return this.walletPageItems(walletPageAddress);

      // Likely exited market route so we clear some state

      if (!marketType || !marketSlug) {
        this.store.dispatch(marketStateActions.clearActiveMarketRouteData());
        return from([]);
      }

      if (queryAddress && typeof queryAddress === 'string') {
        return this.store.select(appStateSelectors.selectWalletAddress).pipe(
          switchMap((res) => {
            if (res && res === queryAddress?.toLowerCase()) {
              // if (marketType === 'bids') return this.store.select(dataStateSelectors.selectUserOpenBids);
              return this.store.select(marketStateSelectors.selectOwned);
            } else {
              return this.dataSvc.fetchOwned(queryAddress, marketSlug);
            }
          }),
        );
      }

      if (marketType === 'listings') return this.store.select(marketStateSelectors.selectListings);
      if (marketType === 'auctions') return this.store.select(marketStateSelectors.selectAuctions);
      if (marketType === 'activity') return this.store.select(dataStateSelectors.selectEvents).pipe(
        map((events) => {
          return events?.map((event) => {
            return {
              hashId: event.hashId,
              tokenId: event.tokenId,
              sha: event.sha,
              event: event,
            } as MarketItem;
          }) || [];
        })
      );

      return of([]);
    }),
    // tap((data) => console.log('onMarketTypeChanged$', data)),
    map((data) => ({ data, total: data.length })),
    map((activeMarketRouteData: MarketState['activeMarketRouteData']) =>
      marketStateActions.setActiveMarketRouteData({ activeMarketRouteData })
    ),
  ));

  fetchMarketData$ = createEffect(() => this.marketSlugToLoad$.pipe(
    // tap(({ marketSlug }) => console.log('fetchMarketData$', marketSlug)),
    switchMap(({ marketSlug }) => this.dataSvc.fetchMarketData(marketSlug)),
    map((marketData) => marketStateActions.setMarketData({ marketData }))
  ));

  fetchOwned$ = createEffect(() => this.actions$.pipe(
    ofType(appStateActions.setWalletAddress),
    distinctUntilChanged((a, b) => a.walletAddress === b.walletAddress),
    switchMap(({ walletAddress }) => {
      if (!walletAddress) return of([]);
      return this.store.select(marketStateSelectors.selectMarketSlug).pipe(
        distinctUntilChanged(),
        switchMap((slug) => this.dataSvc.fetchOwned(walletAddress, slug)),
      );
    }),
    // tap((items) => console.log('fetchOwned$', items)),
    map((items) => marketStateActions.setOwned({ owned: items })),
  ));

  fetchEvents$ = createEffect(() => this.marketSlugToLoad$.pipe(
    // tap(({ marketSlug }) => console.log('fetchEvents$', marketSlug)),
    switchMap(({ marketSlug }) => {
      return combineLatest([
        this.store.select(appStateSelectors.selectEventTypeFilter),
        this.store.select(appStateSelectors.selectEventPage)
      ]).pipe(
        // tap(([eventTypeFilter, page]) => console.log('fetchEvents$', {eventTypeFilter, page})),
        switchMap(([eventTypeFilter, page]) =>
          this.dataSvc.fetchEvents(page * EVENT_PAGE_SIZE, EVENT_FETCH_SIZE, eventTypeFilter, marketSlug).pipe(
            map((events) => ({
              events: events.slice(0, EVENT_PAGE_SIZE),
              lookahead: events.slice(EVENT_PAGE_SIZE),
              hasMoreEvents: events.length > EVENT_PAGE_SIZE,
              page,
            }))
          )
        ),
        scan((acc, { events, lookahead, hasMoreEvents, page }) => {
          // A page can arrive again when the activity refreshes: replace it rather than adding it twice
          const nextEvents = [...acc.events.slice(0, page * EVENT_PAGE_SIZE), ...events];
          return {
            events: nextEvents,
            lookahead,
            hasMoreEvents,
          };
        }, {
          events: [] as Event[],
          lookahead: [] as Event[],
          hasMoreEvents: false,
        }),
        map(({ events, lookahead, hasMoreEvents }) => ({ events, lookahead, hasMoreEvents, marketSlug })),
      );
    }),
    withLatestFrom(this.store.select(marketStateSelectors.selectMarketSlug)),
    filter(([{ marketSlug }, currentMarketSlug]) => marketSlug === currentMarketSlug),
    // tap((events) => console.log('fetchEvents$', events)),
    map(([{ events, lookahead, hasMoreEvents }]) => dataStateActions.setEvents({ events, eventsLookahead: lookahead, hasMoreEvents })),
  ));

  clearEventsOnMarketSlugChange$ = createEffect(() => this.marketSlugToLoad$.pipe(
    map(() => dataStateActions.setEvents({ events: [], hasMoreEvents: false })),
  ));

  setActionData$ = createEffect(() => this.actions$.pipe(
    ofType(marketStateActions.setMarketData),
    map(({ marketData }) => marketData.filter((item) => !!item.auction)),
    map((auctionData) => auctionData.sort((a, b) => {
      if (a.auction?.endTime && b.auction?.endTime) {
        return new Date(a.auction.endTime).getTime() - new Date(b.auction.endTime).getTime();
      }
      // Handle cases where one or both endTimes are null
      if (a.auction?.endTime && !b.auction?.endTime) return -1;
      if (!a.auction?.endTime && b.auction?.endTime) return 1;
      return 0;
    })),
    map((auctionData) => marketStateActions.setAuctionData({ auctionData })),
  ));

  // Handle pager reset
  resetEventPage$ = createEffect(() => this.marketSlugToLoad$.pipe(
    // tap(({ marketSlug }) => console.log('resetEventPage$', marketSlug)),
    switchMap(() => this.store.select(appStateSelectors.selectEventTypeFilter).pipe(
      distinctUntilChanged(),
      map(() => appStateActions.setEventPage({ page: 0 }))
    ))
  ));

  fetchAll$ = createEffect(() => this.marketSlugToLoad$.pipe(
    // tap(({ marketSlug }) => console.log('fetchAll$', marketSlug)),
    switchMap(({ marketSlug }) => {
      return this.dataSvc.fetchAllWithPagination(marketSlug, 0, 110, {}).pipe(
        map((data: MarketState['activeMarketRouteData']) => data.data)
      );
    }),
    map((all: MarketItem[]) => marketStateActions.setAll({ all })),
  ));

  paginateAll$ = createEffect(() => this.actions$.pipe(
    ofType(marketStateActions.setPagination),
    // distinctUntilChanged((a, b) => a.pagination.fromIndex === b.pagination.fromIndex),
    withLatestFrom(
      this.store.select(marketStateSelectors.selectMarketSlug),
      this.store.select(marketStateSelectors.selectMarketType),
      this.store.select(marketStateSelectors.selectActiveMarketRouteData),
      this.store.select(marketStateSelectors.selectActiveTraitFilters),
      this.store.select(marketStateSelectors.selectActiveSort),
    ),
    filter(([action, , marketType]) => {
      return marketType === 'all' && (this.defaultFetchLength + 1) <= action.pagination.toIndex;
    }),
    switchMap(([action, marketSlug, marketType, routeData, traitFilters, activeSort]) => {
      // console.log('paginateAll$', marketSlug);
      return this.dataSvc.fetchAllWithPagination(
        marketSlug,
        action.pagination.fromIndex,
        action.pagination.toIndex,
        traitFilters,
        activeSort
      ).pipe(
        map((data: MarketState['activeMarketRouteData']) => {
          return {
            data: [...routeData.data, ...data.data],
            total: data.total,
          };
        })
      );
    }),
    map((activeMarketRouteData: MarketState['activeMarketRouteData']) =>
      marketStateActions.setActiveMarketRouteData({ activeMarketRouteData })
    ),
  ));

  setTraitFilter$ = createEffect(() => this.actions$.pipe(
    ofType(
      marketStateActions.setActiveTraitFilters,
      marketStateActions.setActiveSort
    ),
    withLatestFrom(
      this.store.select(marketStateSelectors.selectMarketType),
      this.store.select(marketStateSelectors.selectMarketSlug),
      this.store.select(marketStateSelectors.selectActiveTraitFilters),
      this.store.select(marketStateSelectors.selectActiveSort),
    ),
    filter(([_, marketType]) => marketType === 'all'),
    // tap(([action, marketType, slug, traitFilters, activeSort]) =>
    //   console.log('setTraitFilter$', {action, marketType, slug, traitFilters, activeSort})
    // ),
    switchMap(([_, __, slug, traitFilters, activeSort]) => {
      return this.dataSvc.fetchAllWithPagination(slug, 0, this.defaultFetchLength, traitFilters, activeSort).pipe(
        mergeMap((data: MarketState['activeMarketRouteData']) => [
          marketStateActions.setActiveMarketRouteData({ activeMarketRouteData: data })
        ]),
      );
    })
  ));

  // fetchMarketStats$ = createEffect(() => this.actions$.pipe(
  //   ofType(marketStateActions.setMarketSlug),
  //   switchMap((action) => this.dataSvc.fetchStats(action.marketSlug).pipe(
  //     tap((stats) => console.log('fetchMarketStats$', action, stats)),
  //   )),
  // ), { dispatch: false });

  /**
   * The wallet page's items: the address's (or ENS name's) in every active collection, each with
   * its collection (for its image background). Ranks only once a rank sort is picked: they need
   * each collection's attributes file, megabytes for the big ones.
   */
  private walletPageItems(addressOrEns: string) {
    const ranksWanted$ = this.store.select(marketStateSelectors.selectActiveSort).pipe(
      map((sort) => sort === SortOption.RANK_LOW || sort === SortOption.RANK_HIGH),
      scan((wanted, rankSort) => wanted || rankSort, false),
      distinctUntilChanged(),
    );

    return from(this.web3Svc.resolveAddress(addressOrEns)).pipe(
      switchMap((address) => !address ? of([] as MarketItem[]) : this.store.select(dataStateSelectors.selectCollections).pipe(
        map((collections) => (collections || []).filter((collection) => collection.active)),
        filter((collections) => collections.length > 0),
        distinctUntilChanged((a, b) => a.map((c) => c.slug).join() === b.map((c) => c.slug).join()),
        switchMap((collections) => {
          const bySlug = new Map(collections.map((collection) => [collection.slug, collection]));
          return combineLatest([
            this.dataSvc.fetchOwnedAllCollections(address, [...bySlug.keys()]),
            ranksWanted$,
          ]).pipe(
            switchMap(([items, withRanks]) => withRanks ? this.addRanks(items, bySlug) : of(items)),
            map((items) => items.map((item) => ({ ...item, collection: bySlug.get(item.slug) }))),
          );
        }),
      )),
    );
  }

  /** Each collection's attributes (with its ranks) on its items; collections without ranks skipped */
  private addRanks(items: MarketItem[], collections: Map<string, Collection>) {
    const bySlug = new Map<string, MarketItem[]>();
    for (const item of items) bySlug.set(item.slug, [...(bySlug.get(item.slug) || []), item]);

    return forkJoin([...bySlug].map(([slug, slugItems]) =>
      collections.get(slug)?.rarity === 'none'
        ? of(slugItems)
        : this.attributesSvc.addAttributes(slug, slugItems).pipe(take(1))
    )).pipe(
      map((groups) => groups.flat()),
    );
  }

  constructor(
    private store: Store<GlobalState>,
    private actions$: Actions,
    private dataSvc: DataService,
    private attributesSvc: AttributesService,
    private web3Svc: Web3Service,
  ) {}

}
