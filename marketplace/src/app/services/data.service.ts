import { Inject, Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';

import { Store } from '@ngrx/store';
import { Actions, ofType } from '@ngrx/effects';

import { createClient, RealtimeChannel, RealtimePostgresUpdatePayload, RealtimePostgresInsertPayload } from '@supabase/supabase-js'

import { Observable, of, from, forkJoin, firstValueFrom, EMPTY, timer, merge, filter, share, catchError, debounceTime, expand, map, reduce, switchMap, tap, distinctUntilChanged, BehaviorSubject, defer, retry, take } from 'rxjs';

import { Web3Service } from '@/services/web3.service';
import { AttributesService } from '@/services/attributes.service';

import { EventType, EventVenue, GlobalConfig, GlobalState } from '@/models/global-state';
import { Event, ExternalListing, Listing, MarketItem } from '@/models/db';
import { getExternalEscrow } from '@/constants/escrow-venues';
import { MarketState } from '@/models/market.state';
import { CommentWithReplies } from '@/models/comment';
import { Collection } from '@/models/data.state';
import { SortOption } from '@/models/sorts.model';

import * as dataStateActions from '@/state/data/data-state.actions';
import * as appStateActions from '@/state/app/app-state.actions';
import { upsertNotification } from '@/state/notification/notification.actions';

import { environment } from '@environments/environment';

const supabaseUrl = environment.supabaseUrl;
const supabaseKey = environment.supabaseKey;
const supabase = createClient(supabaseUrl, supabaseKey);

@Injectable({
  providedIn: 'root'
})
export class DataService {

  public suffix: string = environment.chainId === 1 ? '' : '_sepolia';
  staticUrl = environment.staticUrl;
  escrowAddress = environment.marketAddress;

  private channelCount = 0;

  walletAddress$ = this.store.select(state => state.appState.walletAddress);

  constructor(
    @Inject(Web3Service) private web3Svc: Web3Service,
    private store: Store<GlobalState>,
    private http: HttpClient,
    private attributesSvc: AttributesService,
    private actions$: Actions,
  ) {

    // Listen for blocks and set indexer block
    this.listenForBlocks().pipe(
      tap((blockNumber) => {
        this.store.dispatch(appStateActions.setIndexerBlock({ indexerBlock: blockNumber }));
      }),
    ).subscribe();

    // Fetch current ETH/USD price and store it
    this.fetchUSDPrice().pipe(
      tap((res) => this.store.dispatch(dataStateActions.setUsd({ usd: res }))),
    ).subscribe();
  }

  /**
   * Opens a realtime channel with its own name. If a name is already in use, Supabase returns the
   * existing channel, then throws when another database listener is added to it.
   * The name is only a label: the listeners decide which changes arrive.
   * @param name Start of the channel name
   */
  private openChannel(name: string): RealtimeChannel {
    return supabase.channel(`${name}-${++this.channelCount}`);
  }

  /**
   * Sets up real-time listener for global config changes
   */
  fetchGlobalConfig(): Observable<GlobalConfig> {
    const initial$ = from(
      supabase
        .from('_global_config')
        .select('*')
        .eq('network', environment.chainId)
        .limit(1)
    ).pipe(
      map(({ data }) => {
        const config = data?.[0];
        if (!config) return null;
        if (environment.standalone) {
          config.defaultCollection = environment.defaultCollection;
        }
        return config;
      }),
    );

    const changes$ = new Observable(subscriber => {
      const channel = this.openChannel('_global_config')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: '_global_config',
            filter: `network=eq.${environment.chainId}`
          },
          payload => subscriber.next((payload as any).new)
        )
        .subscribe();

      return () => channel.unsubscribe();
    });

    return merge(
      initial$,
      changes$.pipe(switchMap(() => initial$))
    ).pipe(
      filter(config => !!config),
      // tap((config) => console.log('fetchGlobalConfig', config)),
    );
  }

  /**
   * Sets up real-time listener for new blocks
   */
  listenForBlocks(): Observable<number> {
    const blockQuery = supabase
      .from('blocks')
      .select('blockNumber')
      .eq('network', environment.chainId);

    // Initial fetch
    const initial$ = from(blockQuery).pipe(
      map((res: any) => res.data[0]?.blockNumber || 0)
    );

    // Realtime changes
    const changes$ = new Observable<number>(subscriber => {
      const channel = this.openChannel('blocks')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'blocks'
          },
          (payload: any) => {
            if (payload.new.network !== environment.chainId) return;
            subscriber.next(payload.new.blockNumber);
          }
        )
        .subscribe();

      return () => channel.unsubscribe();
    });

    return merge(initial$, changes$).pipe(
      share()
    );
  }

  ////////////////////////////////////////////////////////
  // OWNED ///////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches market items owned by an address
   * @param address Owner address
   * @param slug Collection slug
   */
  fetchOwned(
    address: string,
    slug: string,
  ): Observable<MarketItem[]> {
    if (!address) return of([]);
    address = address.toLowerCase();

    const fetch$ = this.fetchAllRows(
      'fetch_ethscriptions_owned_with_listings_and_bids' + this.suffix,
      { address, collection_slug: slug }
    ).pipe(
      map((res: any[]) => res.map((item: any) => this.mapOwnedItem(item, address))),
      switchMap((res: any) => this.attributesSvc.addAttributes(slug, res)),
    ) as Observable<MarketItem[]>;

    return this.refetchOnOwnedChanges(fetch$, address, [slug]);
  }

  /**
   * Fetches market items owned by an address in every active collection (the wallet page), with
   * when the address got each one (receivedAt). Each collection's items are the same as its Owned
   * grid's; attributes aren't loaded. Refetches when an item in one of `slugs` moves to or from the
   * address, or one it shows changes, as an Owned grid does for its collection.
   * @param address Owner address
   * @param slugs The active collections
   */
  fetchOwnedAllCollections(address: string, slugs: string[]): Observable<MarketItem[]> {
    if (!address) return of([]);
    address = address.toLowerCase();

    const fetch$ = this.fetchAllRows(
      'fetch_ethscriptions_owned_all_collections' + this.suffix,
      { address }
    ).pipe(
      map((rows) => rows.map((item) => this.mapOwnedItem(item, address))),
    );

    return this.refetchOnOwnedChanges(fetch$, address, slugs);
  }

  /**
   * An owned-items fetch, then again whenever an item in the collections changes that's this
   * address's business: it moved to or from the address, or the address's items include it (an
   * escrowed listing that sold moves from the market to the buyer). Other items' changes are
   * ignored: a big wallet's refetch is heavy, and the database is small.
   */
  private refetchOnOwnedChanges(fetch$: Observable<MarketItem[]>, address: string, slugs: string[]): Observable<MarketItem[]> {
    let shown = new Set<string>();
    const fetchAndRemember$ = fetch$.pipe(
      tap((items) => shown = new Set(items.map((item) => item.hashId?.toLowerCase()))),
    );
    const concerns = (row: any) =>
      row?.owner?.toLowerCase() === address
      || row?.prevOwner?.toLowerCase() === address
      || shown.has(row?.hashId?.toLowerCase());

    return merge(
      fetchAndRemember$,
      merge(...slugs.map((slug) => this.ethscriptionRowChanges(slug))).pipe(
        filter(concerns),
        debounceTime(3000),
        switchMap(() => fetchAndRemember$),
      ),
    );
  }

  /** The most rows the API returns for one request (supabase/config.toml api.max_rows) */
  private readonly maxRows = 2000;

  /**
   * Every row of a set-returning RPC, fetched maxRows at a time, so big wallets aren't cut off.
   * The function must order its rows. A failed request (e.g. a statement timeout while the
   * database is cold) is tried twice more before giving up.
   */
  private fetchAllRows(fn: string, args: Record<string, unknown>): Observable<any[]> {
    const fetchPage = (start: number) => defer(() => from(
      supabase.rpc(fn, args).range(start, start + this.maxRows - 1)
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return (res.data ?? []) as any[];
      }),
      retry({ count: 2, delay: 1000 }),
    );

    return fetchPage(0).pipe(
      expand((rows, i) => rows.length === this.maxRows ? fetchPage((i + 1) * this.maxRows) : EMPTY),
      reduce((all, rows) => [...all, ...rows], [] as any[]),
    );
  }

  /** One row of an owned-items RPC as a MarketItem, from the point of view of its owner */
  private mapOwnedItem(item: any, address: string): MarketItem {
    const ethscription = item.ethscription;
    // 'escrow' is set when an escrow contract holds the item for this address; 'listing' is
    // that contract's venue's listing. 'wrap' is set when this address holds the wrapper of
    // an item that's wrapped (e.g. in an Emblem vault); 'listing' is then its OpenSea listing.
    const isEscrowed =
      ethscription.ethscription.owner === environment.marketAddress
      && ethscription.ethscription.prevOwner === address;
    // Our auction house is an escrow contract too, but not another market
    const isAuctioned = ethscription.escrow?.venue === 'mingomart-auction';
    const escrowVenue = isAuctioned ? null : (ethscription.escrow?.venue ?? null);
    const venueListing = ethscription.listing ? ethscription.listing[0] : null;
    const wrap: MarketItem['wrap'] = ethscription.wrap ?? null;
    return {
      ...ethscription.ethscription,
      wrap,
      listing: isEscrowed ? venueListing : null,
      externalListing: !isEscrowed && (escrowVenue || wrap) && venueListing
        ? { ...venueListing, bundleSize: wrap?.bundleSize }
        : null,
      escrowVenue: isEscrowed ? null : escrowVenue,
      bid: ethscription.bid ? ethscription.bid[0] : null,
      auction: ethscription.auction ?? null,
      isAuctioned,
      isEscrowed,
      isBridged:
        ethscription.ethscription.owner === environment.bridgeAddress
        && ethscription.ethscription.prevOwner === address,
      receivedAt: ethscription.receivedAt ?? null,
      cost: ethscription.cost ?? null,
      lastSale: ethscription.lastSale ?? null,
      collectionFloor: ethscription.collectionFloor ?? null,
      attributes: [],
    };
  }

  /**
   * Fetches missed events for an address from a specific block
   * @param address User address
   * @param fromBlock Starting block number
   */
  fetchMissedEvents(address: string, fromBlock: number): Observable<Event[]> {
    address = address.toLowerCase();

    const request = supabase
      .from('events' + this.suffix)
      .select(`
        *,
        ethscriptions${this.suffix}(tokenId,slug)
      `)
      .gte('blockNumber', fromBlock)
      .or(`from.eq.${address},to.eq.${address}`)
      .eq('type', 'HashBought');

    return from(request).pipe(
      map(res => res.data as any[]),
      map((res: any[]) => res.map((item: any) => {
        const collection = item[`ethscriptions${this.suffix}`];
        delete item[`ethscriptions${this.suffix}`];
        return {
          ...item,
          ...collection,
        };
      })),
    );
  }

  ////////////////////////////////////////////////////////
  // MARKET DATA /////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches market data for a collection
   * @param slug Collection slug
   */
  fetchMarketData(slug: string): Observable<MarketItem[]> {
    if (!slug) return of([]);

    const rpcFetch$ = from(
      supabase.rpc(
        'fetch_ethscriptions_with_listings_and_bids' + this.suffix,
        { collection_slug: slug }
      )
    ).pipe(
      map((res: any) => res.data),
      map((res: any[]) => res.map((item: any) => {
        return {
          ...item.ethscription.ethscription,
          listing: item.ethscription.listing ? item.ethscription.listing[0] : null,
          bid: item.ethscription.bid ? item.ethscription.bid[0] : null,
          auction: item.ethscription.auction ? item.ethscription.auction[0] : null,
          // A listing on another market Mingo Mart can buy from (the database only returns those)
          externalListing: item.ethscription.externalListing ?? null,
          lastSale: item.ethscription.lastSale ?? null,
          lastSoldAt: item.ethscription.lastSoldAt ?? null,
          lastTransferredAt: item.ethscription.lastTransferredAt ?? null,
        }
      })),
      switchMap((res: any) => this.attributesSvc.addAttributes(slug, res)),
    ) as Observable<any>;

    return merge(
      rpcFetch$,
      this.watchEthscriptionsBySlug(slug).pipe(
        switchMap(() => rpcFetch$)
      )
    );
  }

  /**
   * Watches for changes to ethscriptions by slug
   * @param slug Collection slug
   */
  private watchEthscriptionsBySlug(slug: string): Observable<void> {
    return this.ethscriptionRowChanges(slug).pipe(
      debounceTime(3000),
      map(() => undefined),
    );
  }

  /**
   * Each change to an ethscription in a collection, as its new row (for a deletion, what's known of
   * the old one). One realtime channel per collection, shared.
   */
  private ethscriptionChannels = new Map<string, Observable<any>>();
  private ethscriptionRowChanges(slug: string): Observable<any> {
    if (!this.ethscriptionChannels.has(slug)) {
      const channel$ = new Observable<any>((subscriber) => {
        const channel = this.openChannel(`ethscriptions_changes__${slug}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'ethscriptions' + this.suffix,
              filter: `slug=eq.${slug}`
            },
            (payload: any) => {
              const row = payload.new && Object.keys(payload.new).length ? payload.new : payload.old;
              subscriber.next(row ?? {});
            }
          )
          .subscribe();

        return () => {
          channel.unsubscribe();
          this.ethscriptionChannels.delete(slug);
        };
      }).pipe(
        share()
      );
      this.ethscriptionChannels.set(slug, channel$);
    }
    return this.ethscriptionChannels.get(slug)!;
  }

  ////////////////////////////////////////////////////////
  // EVENTS //////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches events with optional filters
   * @param limit Number of events to fetch
   * @param type Event type filter
   * @param slug Collection slug filter
   */
  fetchEvents(
    offset: number,
    limit: number,
    type: EventType,
    slug: string,
  ): Observable<Event[]> {
    const rpcFetch$ = defer(() => from(
      supabase.rpc(
        'fetch_events' + this.suffix,
        {
          p_limit: limit,
          p_type: type && type !== 'All' ? type : null,
          p_collection_slug: slug,
          p_offset: offset,
        }
      )
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;

        const result = (res.data || []).map((tx: any) => {
          let type = this.normalizeEventType(tx.type);
          if (type === 'transfer') {
            if (tx.to?.toLowerCase() === environment.bridgeAddress) type = 'bridgeOut';
            if (tx.from?.toLowerCase() === environment.bridgeAddress) type = 'bridgeIn';
          }
          return { ...tx, type, } as Event;
        });
        return result;
      }),
      switchMap((events: Event[]) => from(this.addWrapTokens(events))),
      switchMap((events: Event[]) => type === 'HashBought' ? from(this.addBundleItems(events)) : of(events)),
      retry({
        count: 2,
        delay: (_err, retryCount) => timer(retryCount * 500),
      }),
      catchError((err) => {
        console.warn('Failed to fetch recent activity events', { slug, type, offset, err });
        return of([]);
      }),
    );

    return merge(
      rpcFetch$,
      merge(
        // An item changing hands (sales, deposits, withdrawals, settlements)
        this.watchEthscriptionsBySlug(slug),
        // Activity that leaves the owner as it is: bids, and listing an escrowed item again
        this.watchBidsAndListings(),
      ).pipe(
        switchMap(() => rpcFetch$)
      )
    );
  }

  /** Columns for telling which items were in a vault together at a given block */
  private static readonly WRAP_STAY_COLUMNS = 'hashId, wrapperContract, wrapperTokenId, wrappedAtBlock, unwrappedAtBlock';

  /** A wrap row's vault ("contract:tokenId") */
  private static wrapToken(row: any): string {
    return `${row.wrapperContract}:${row.wrapperTokenId}`;
  }

  /**
   * Whether a wrap row's item was in its vault at `block`. Items share a vault over time (a vault
   * can be emptied and reused, or an item rewrapped), so only a stay covering the event counts.
   * An unknown block or date counts as covering it.
   */
  private static inVaultAt(row: any, block: number | string | null | undefined): boolean {
    if (block === null || block === undefined) return true;
    const at = Number(block);
    const from = row.wrappedAtBlock === null || row.wrappedAtBlock === undefined ? null : Number(row.wrappedAtBlock);
    const to = row.unwrappedAtBlock === null || row.unwrappedAtBlock === undefined ? null : Number(row.unwrappedAtBlock);
    return (from === null || from <= at) && (to === null || at <= to);
  }

  /** Block numbers of Recent Activity events (which don't carry them), by txId */
  private async eventBlocks(txIds: string[]): Promise<Map<string, number | null>> {
    const blocks = new Map<string, number | null>();
    if (!txIds.length) return blocks;
    const { data, error } = await supabase
      .from('events' + this.suffix)
      .select('txId, blockNumber')
      .in('txId', txIds);
    if (error) throw error;
    for (const row of data ?? []) blocks.set(row.txId, row.blockNumber ?? null);
    return blocks;
  }

  /**
   * Notes which vaults each item was in at the time, on events that share their transaction (or
   * OpenSea listing) with others, so Recent Activity can show a bundle's events together. If the
   * lookup fails, the events show one by one.
   */
  private async addWrapTokens(events: Event[]): Promise<Event[]> {
    const perTx = new Map<string, number>();
    for (const event of events) if (event.txHash) perTx.set(event.txHash, (perTx.get(event.txHash) ?? 0) + 1);
    const shared = events.filter((event) => (perTx.get(event.txHash) ?? 0) > 1);
    const hashIds = [...new Set(shared.map((event) => event.hashId))];
    if (!hashIds.length) return events;

    try {
      const { data, error } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('hashId', hashIds);
      if (error) throw error;
      if (!data?.length) return events;
      const blocks = await this.eventBlocks([...new Set(shared.map((event) => event.txId))]);

      return events.map((event) => {
        if ((perTx.get(event.txHash) ?? 0) < 2) return event;
        const block = blocks.get(event.txId);
        const wrapTokens = data
          .filter((row: any) => row.hashId === event.hashId && DataService.inVaultAt(row, block))
          .map((row: any) => DataService.wrapToken(row));
        return wrapTokens.length ? { ...event, wrapTokens } : event;
      });
    } catch (error) {
      console.warn('Failed to look up bundles in recent activity', error);
      return events;
    }
  }


  /**
   * For the Sold feed: adds each bundle sale's other items. A bundle (several items in one Emblem
   * vault) is sold as one, and the sale is recorded on one of its items; the others only have the
   * vault transfer in the same transaction, which this feed doesn't load. If the lookup fails, the
   * sales show their recorded item only.
   */
  private async addBundleItems(events: Event[]): Promise<Event[]> {
    const sales = events.filter((event) => event.type === 'HashBought' && event.txHash);
    if (!sales.length) return events;
    try {
      const { data: saleWraps, error: wrapsError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('hashId', [...new Set(sales.map((sale) => sale.hashId))]);
      if (wrapsError) throw wrapsError;
      if (!saleWraps?.length) return events;

      const blocks = await this.eventBlocks(sales.map((sale) => sale.txId));
      // The vaults each sold item was in at its sale
      const saleTokens = new Map<string, Set<string>>();
      for (const sale of sales) {
        const tokens = saleWraps
          .filter((row: any) => row.hashId === sale.hashId && DataService.inVaultAt(row, blocks.get(sale.txId)))
          .map((row: any) => DataService.wrapToken(row));
        if (tokens.length) saleTokens.set(sale.txId, new Set(tokens));
      }
      if (!saleTokens.size) return events;

      const tokenIds = [...new Set(saleWraps.map((row: any) => row.wrapperTokenId))];
      const { data: vaultRows, error: matesError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('wrapperTokenId', tokenIds);
      if (matesError) throw matesError;

      // Each sale's vault-mates at the time of the sale
      const matesBySale = new Map<string, Set<string>>();
      for (const sale of sales) {
        const tokens = saleTokens.get(sale.txId);
        if (!tokens) continue;
        const mates = new Set<string>((vaultRows ?? [])
          .filter((row: any) => row.hashId !== sale.hashId && tokens.has(DataService.wrapToken(row)) && DataService.inVaultAt(row, blocks.get(sale.txId)))
          .map((row: any) => row.hashId));
        if (mates.size) matesBySale.set(sale.txId, mates);
      }
      if (!matesBySale.size) return events;

      const { data: moved, error: movedError } = await supabase
        .from('events' + this.suffix)
        .select(`hashId, txHash, ethscriptions${this.suffix}(tokenId, sha)`)
        .in('txHash', [...new Set(sales.filter((sale) => matesBySale.has(sale.txId)).map((sale) => sale.txHash))])
        .in('hashId', [...new Set([...matesBySale.values()].flatMap((mates) => [...mates]))])
        .eq('type', 'transfer');
      if (movedError) throw movedError;

      return events.map((event) => {
        const mates = matesBySale.get(event.txId);
        if (event.type !== 'HashBought' || !mates) return event;
        const bundleItems = (moved ?? [])
          .filter((row: any) => row.txHash === event.txHash && mates.has(row.hashId))
          .filter((row: any, i: number, all: any[]) => all.findIndex((other) => other.hashId === row.hashId) === i)
          .map((row: any) => {
            const item = row[`ethscriptions${this.suffix}`] ?? {};
            return { hashId: row.hashId, tokenId: item.tokenId ?? null, sha: item.sha };
          })
          .filter((item: { sha?: string }) => !!item.sha);
        return bundleItems.length ? { ...event, bundleItems } : event;
      });
    } catch (error) {
      console.warn('Failed to look up bundle sales in recent activity', error);
      return events;
    }
  }


  /**
   * Fires (at most every 3 seconds) when an auction bid is recorded or a listing changes. Neither
   * changes the item's owner, so watchEthscriptionsBySlug doesn't see them.
   */
  private bidsAndListings$?: Observable<void>;
  private watchBidsAndListings(): Observable<void> {
    if (!this.bidsAndListings$) {
      this.bidsAndListings$ = new Observable<void>((subscriber) => {
        const channel = this.openChannel('bids_and_listings')
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'auctionBids' + this.suffix }, () => subscriber.next())
          .on('postgres_changes', { event: '*', schema: 'public', table: 'listings' + this.suffix }, () => subscriber.next())
          .subscribe();

        return () => {
          channel.unsubscribe();
          this.bidsAndListings$ = undefined;
        };
      }).pipe(
        debounceTime(3000),
        share()
      );
    }
    return this.bidsAndListings$;
  }

  /**
   * Fetches events for a single token
   * @param hashId Token hash ID
   */
  fetchSingleTokenEvents(hashId: string): Observable<(Event & { [key: string]: string })[]> {
    const response = supabase
      .from('events' + this.suffix)
      .select(`
        *,
        ethscriptions${this.suffix}(tokenId,slug)
      `)
      .eq('hashId', hashId)
      .order('blockTimestamp', { ascending: false })
      .order('txIndex', { ascending: false });

    return from(response).pipe(
      switchMap((res: any) => {
        if (!res.data.length) return this.fetchUnsupportedTokenEvents(hashId);
        return from(this.addBundleSales(hashId, res.data)).pipe(
          map((events) => {
            // Newest first; within a transaction, the transfer a sale caused above the sale, so it
            // reads as bought, then transferred (like Recent Activity)
            const order = (tx: any) => [new Date(tx.blockTimestamp).getTime(), Number(tx.txIndex ?? -1), tx.type === 'HashBought' ? 1 : 0];
            return [...events].sort((a: any, b: any) => {
              const [ta, ia, sa] = order(a);
              const [tb, ib, sb] = order(b);
              return tb - ta || ib - ia || sa - sb || String(a.txId).localeCompare(String(b.txId));
            });
          }),
        );
      }),
      map((data: any) => {
        return data.map((tx: any) => {
          let type: EventType = this.normalizeEventType(tx.type);

          if (tx.type === 'transfer') {
            if (tx.to.toLowerCase() === environment.marketAddress) type = 'escrow';
            if (tx.to.toLowerCase() === environment.bridgeAddress) type = 'bridgeOut';
            if (tx.from.toLowerCase() === environment.bridgeAddress) type = 'bridgeIn';
          }

          return {
            ...tx,
            ...tx[`ethscriptions${this.suffix}`],
            type,
          };
        }) as (Event & { [key: string]: string })[];
      }),
    );
  }

  /**
   * Marks sales of a bundle (several items in one Emblem vault) this item was in. A bundle sale is
   * recorded once, on one of its items, so the others get a copy of it here, beside their vault
   * transfer. Only items in the same vault at the time of the sale count. If the lookup fails, the
   * history shows as recorded.
   */
  private async addBundleSales(hashId: string, events: any[]): Promise<any[]> {
    try {
      const { data: ownWraps, error: wrapsError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .eq('hashId', hashId);
      if (wrapsError) throw wrapsError;
      if (!ownWraps?.length) return events;

      const { data: vaultRows, error: matesError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('wrapperTokenId', [...new Set(ownWraps.map((row: any) => row.wrapperTokenId))])
        .neq('hashId', hashId);
      if (matesError) throw matesError;

      // This item's vault-mates at each of its transactions
      const onChain = events.filter((tx) => tx.blockNumber != null);
      const matesByTx = new Map<string, Set<string>>();
      for (const tx of onChain) {
        const tokens = new Set(ownWraps.filter((row: any) => DataService.inVaultAt(row, tx.blockNumber)).map((row: any) => DataService.wrapToken(row)));
        if (!tokens.size) continue;
        const mates = new Set<string>((vaultRows ?? [])
          .filter((row: any) => tokens.has(DataService.wrapToken(row)) && DataService.inVaultAt(row, tx.blockNumber))
          .map((row: any) => row.hashId));
        if (mates.size) matesByTx.set(tx.txHash, new Set([...(matesByTx.get(tx.txHash) ?? []), ...mates]));
      }
      if (!matesByTx.size) return events;

      const { data: mateEvents, error } = await supabase
        .from('events' + this.suffix)
        .select('*')
        .in('txHash', [...matesByTx.keys()])
        .in('hashId', [...new Set([...matesByTx.values()].flatMap((mates) => [...mates]))]);
      if (error) throw error;
      const together = (mateEvents ?? []).filter((tx: any) => matesByTx.get(tx.txHash)?.has(tx.hashId));
      if (!together.length) return events;

      const bundleTxs = new Set(together.map((tx: any) => tx.txHash));
      const ownSales = new Set(events.filter((tx) => tx.type === 'HashBought').map((tx) => tx.txHash));
      const details = events[0][`ethscriptions${this.suffix}`];
      const copies = together
        .filter((tx: any) => tx.type === 'HashBought' && !ownSales.has(tx.txHash))
        .filter((tx: any, i: number, all: any[]) => all.findIndex((other) => other.txHash === tx.txHash) === i)
        .map((tx: any) => ({ ...tx, hashId, txId: `${tx.txId}-bundle`, bundle: true, [`ethscriptions${this.suffix}`]: details }));

      return [
        ...events.map((tx) => tx.type === 'HashBought' && bundleTxs.has(tx.txHash) ? { ...tx, bundle: true } : tx),
        ...copies,
      ];
    } catch (error) {
      console.warn('Failed to look up bundle sales', { hashId, error });
      return events;
    }
  }


  /**
   * Fetches events for an unsupported token from Ethscriptions API
   * @param hashId Token hash ID
   */
  fetchUnsupportedTokenEvents(hashId: string): Observable<(Event & { [key: string]: string })[]> {
    const prefix = this.suffix.replace('_', '');

    // api-v2.ethscriptions.com
    // sepolia-api.ethscriptions.com
    return this.http.get<any>(`https://${prefix ? (prefix + '-') : ''}api.ethscriptions.com/api/ethscriptions/${hashId}`).pipe(
      map((res) => {

        const { valid_transfers } = res;
        // console.log('fetchUnsupportedTokenEvents', valid_transfers);

        const events = valid_transfers
        .sort((a: any, b: any) => a.timestamp > b.timestamp ? -1 : 1)
        .map((tx: any, i: number) => {
          const e: Event = {
            blockHash: tx.block_hash,
            blockNumber: tx.block_number,
            blockTimestamp: new Date(tx.timestamp).toISOString(),
            from: tx.from,
            to: tx.to,
            hashId,
            sha: tx.sha,
            id: tx.id,
            txHash: tx.transaction_hash,
            txId: tx.transaction_hash + '-' + tx.overall_order_number + '-' + tx.transaction_index,
            txIndex: tx.transaction_index,
            type: i === valid_transfers.length - 1 ? 'created' : 'transfer',
            venue: 'native-ethscriptions',
            value: tx.sale_price,
          };
          return { ...e, ...tx } as (Event & { [key: string]: string });
        });

        return events;
      }),
    );
  }

  normalizeEventType(type: EventType | string | null): EventType {
    const normalizedType = type?.toLowerCase();
    if (['itembought', 'sale'].includes(normalizedType || '')) return 'HashBought';
    if (['itemoffered', 'offered', 'itemlisted', 'listed'].includes(normalizedType || '')) return 'HashOffered';
    return type as EventType;
  }

  /**
   * Fetches events for a specific user
   * @param address User address
   * @param limit Number of events to fetch
   * @param fromBlock Starting block number
   */
  fetchUserEvents(
    address: string,
    limit: number,
    fromBlock?: number
  ): Observable<any> {

    const query = supabase
    .rpc(
      `fetch_user_events_sepolia`,
      { p_limit: limit, p_address: address.toLowerCase() }
    );

    return from(query).pipe(
      map((res: any) => res.data),
    );
  }

  ////////////////////////////////////////////////////////
  // TOP SALES ///////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches top sales
   * @param limit Number of sales to fetch
   */
  fetchTopSales(limit: number): Observable<any> {
    return of([]);
    // return this.apollo.watchQuery({
    //   query: GET_TOP_SALES,
    //   variables: {
    //     skip: 0,
    //     limit: limit,
    //   },
    //   pollInterval: 5000,
    // }).valueChanges.pipe(
    //   map((result: any) => result.data.events as any[]),
    // );
  }

  ////////////////////////////////////////////////////////
  // MARKET ITEMS ////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Gets hash ID from token ID
   * @param tokenId Token ID
   */
  async getHashIdFromTokenId(slug: string, tokenId: string): Promise<string | null> {
    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('hashId')
      .eq('slug', slug)
      .eq('tokenId', tokenId);

    const res = await query;
    if (res?.data?.length) return res.data[0]?.hashId;
    return null;
  }

  /**
   * Fetches SHA from hash ID
   * @param hashId Token hash ID
   */
  async fetchShaFromHashId(hashId: string): Promise<string | null> {
    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('sha')
      .eq('hashId', hashId);

    const res = await query;
    if (res?.data?.length) return res.data[0]?.sha;
    return null;
  }

  /**
   * Fetches data for a single market item
   * @param hashId Token hash ID
   */
  fetchSingleMarketItem(hashId: string): Observable<MarketItem> {
    if (!hashId) return of({} as MarketItem);

    function formatMarketItemFromResponse(data: any, prefix: string) {
      const collection = data[`collections${prefix}`];
      const collectionName = collection?.name;

      const nft = data[`nfts${prefix}`]?.[0];
      if (nft) delete nft?.hashId;

      // Wrapped (e.g. in an Emblem vault): only while the item is still at its vault's address
      const wrapRow = (data[`wrapped_ethscriptions${prefix}`] ?? []).find((w: any) =>
        w.active && w.vaultAddress && w.vaultAddress === data?.owner
      );
      const wrap: MarketItem['wrap'] = wrapRow
        ? { venue: wrapRow.wrapperVenue, owner: wrapRow.wrappedOwner ?? null, vaultAddress: wrapRow.vaultAddress, tokenId: wrapRow.wrapperTokenId, contract: wrapRow.wrapperContract }
        : null;

      delete data[`nfts${prefix}`];
      delete data[`collections${prefix}`];
      delete data[`wrapped_ethscriptions${prefix}`];

      const item = { ...data, collection, collectionName, nft, wrap } as MarketItem;
      item.isEscrowed = data?.owner === environment.marketAddress;
      item.escrowVenue = getExternalEscrow(data?.owner)?.venue ?? null;
      item.isBridged = data?.owner === environment.bridgeAddress;
      item.isAuctioned = data?.owner === environment.auctionHouseAddress;
      item.isSupported = !!collection;
      item.attributes = [];
      return item;
    }

    let query = supabase
      .from('ethscriptions' + this.suffix)
      .select(`
        *,
        collections${this.suffix}(singleName,slug,name,supply,hasBackgrounds),
        nfts${this.suffix}(hashId,tokenId,owner),
        wrapped_ethscriptions${this.suffix}(wrapperVenue,wrapperContract,wrapperTokenId,vaultAddress,wrappedOwner,active)
      `)
      .eq('hashId', hashId)
      .limit(1);

    const fetch$ = from(query).pipe(
      switchMap(({ data }: any) => {
        const item = data[0];
        if (!item) return this.fetchUnsupportedItem(hashId);
        return of(formatMarketItemFromResponse(item, this.suffix));
      }),
      switchMap((marketItem: MarketItem) => forkJoin([
        this.attributesSvc.addAttributes(marketItem.slug, [marketItem]),
        from(this.getListingFromHashId(marketItem.hashId, marketItem.prevOwner)),
        this.checkConsensus([marketItem]),
        from(this.getExternalListing(marketItem)),
        from(this.getWrapBundleSize(marketItem.wrap)),
      ])),
      map(([[marketItem], listing, [consensus], externalListing, bundleSize]) => ({
        ...consensus,
        ...marketItem,
        wrap: marketItem.wrap ? { ...marketItem.wrap, bundleSize } : marketItem.wrap,
        // Make sure the listing is from the previous owner and the item is escrowed.
        listing: (listing?.listedBy.toLowerCase() === marketItem.prevOwner?.toLowerCase() && marketItem.owner === environment.marketAddress) ? listing : null,
        externalListing: externalListing ? { ...externalListing, bundleSize } : null,
      })),
    );

        // Create a reactive polling system that starts/stops based on consensus
    const initialFetch$ = fetch$;

    // Create the polling observable that emits the latest item data
    const pollingWithConsensusControl$ = initialFetch$.pipe(
      switchMap((initialItem) => {
        // console.log('Initial fetch - consensus:', initialItem?.consensus);

        // Create a subject to track consensus state
        const consensusSubject = new BehaviorSubject(initialItem?.consensus);

        // Main data stream that includes both polling and real-time updates
        const dataStream$ = merge(
          // Periodic polling controlled by consensus state
          consensusSubject.pipe(
            distinctUntilChanged(),
            switchMap((consensus) => {
              if (consensus === true) {
                // console.log('Consensus is true - stopping polling');
                return EMPTY; // Stop polling when consensus is true
              } else {
                // console.log('Consensus is false/undefined - starting polling');
                return timer(0, 1000).pipe(
                  // tap(() => console.log('Polling tick at:', new Date().toISOString())),
                  switchMap(() => fetch$)
                );
              }
            })
          ),
          // Real-time updates for events
          this.watchEventsByHashId(hashId).pipe(
            debounceTime(300),
            switchMap(() => fetch$)
          ),
          // After this wallet's own transaction on the item completes, re-fetch every 3 seconds for
          // about 20 seconds while the indexer catches up, in case a realtime message was missed.
          this.actions$.pipe(
            ofType(upsertNotification),
            filter(({ notification }) => notification.type === 'complete'
              && (notification.hashId === hashId || !!notification.hashIds?.includes(hashId))),
            switchMap(() => timer(1000, 3000).pipe(take(7))),
            switchMap(() => fetch$),
          ),
        ).pipe(
          // Update consensus subject whenever we get new data
          tap((item) => {
            if (item?.consensus !== consensusSubject.value) {
              // console.log('Consensus changed from', consensusSubject.value, 'to', item?.consensus);
              consensusSubject.next(item?.consensus);
            }
          }),
          distinctUntilChanged((prev: MarketItem, curr: MarketItem) =>
            prev?.hashId === curr?.hashId &&
            prev?.consensus === curr?.consensus &&
            prev?.owner === curr?.owner &&
            prev?.listing?.minValue === curr?.listing?.minValue
          )
        );

        // Start with initial data, then continue with controlled stream
        return merge(of(initialItem), dataStream$);
      }),
      share()
    );

    return pollingWithConsensusControl$;
  }

  /**
   * Watches for changes to events
   * @param hashId Token hash ID
   */
  private watchEventsByHashId(hashId: string) {
    return new Observable<void>((subscriber) => {
      const channel = this.openChannel(`events_changes__${hashId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'events' + this.suffix,
            filter: `hashId=eq.${hashId}`
          },
          (payload: any) => {
            subscriber.next();
          }
        )
        .subscribe();

      return () => {
        channel.unsubscribe();
      };
    });
  }

  /**
   * Fetches data for an unsupported item
   * @param hashId Token hash ID
   */
  fetchUnsupportedItem(hashId: string): Observable<MarketItem> {
    const prefix = this.suffix.replace('_', '');

    const baseUrl = `https://ethscriptions-api${prefix ? ('-' + prefix) : ''}.flooredape.io`;

    return this.http.get<any>(`${baseUrl}/ethscriptions/${hashId}`).pipe(
      map((res: any) => {
        const { result } = res;
        const item: MarketItem = {
          slug: '',
          hashId: result.transaction_hash,
          tokenId: result.ethscription_number,
          createdAt: new Date(+result.block_timestamp * 1000).toISOString(),
          owner: result.current_owner,
          prevOwner: result.previous_owner,
          sha: result.content_sha?.replace('0x', ''),
          loading: false,

          imageUri: result.attachment_path ? `${baseUrl}${result.attachment_path}` : result.content_uri,
          creator: result.creator,
          externalHistory: externalHistory(result),

          collection: {
            singleName: 'Ethscription',
            name: 'Ethscriptions',
          },
        };

        // Held in escrow (ours or another market's), bridged or auctioned, as for our own items
        item.isSupported = false;
        item.isEscrowed = item.owner === environment.marketAddress;
        item.escrowVenue = getExternalEscrow(item.owner)?.venue ?? null;
        item.isBridged = item.owner === environment.bridgeAddress;
        item.isAuctioned = item.owner === environment.auctionHouseAddress;

        return item;
      }),
      catchError((err) => {
        return of({
          slug: '',
          hashId,
          tokenId: -1,
          createdAt: new Date().toISOString(),
          owner: '',
          prevOwner: '',
          sha: '',
          loading: false,
          collection: {
            singleName: 'Ethscription',
            name: 'Ethscriptions',
          }
        } as MarketItem);
      }),
    );
  }

  /**
   * Gets listing data for a token
   * @param hashId Token hash ID
   */
  /**
   * Which of `addresses` (lowercase) are wrapper vaults, e.g. Emblem's: each wrapped item has its
   * own vault address. Returns address → the wrapper's venue.
   */
  async fetchVaultVenues(addresses: string[]): Promise<Map<string, EventVenue>> {
    const venues = new Map<string, EventVenue>();
    if (!addresses.length) return venues;
    const { data, error } = await supabase
      .from('wrapped_ethscriptions' + this.suffix)
      .select('vaultAddress, wrapperVenue')
      .in('vaultAddress', addresses);
    if (error) throw error;
    for (const row of data ?? []) venues.set(row.vaultAddress, row.wrapperVenue as EventVenue);
    return venues;
  }

  /** How many items the wrapper token holding this item has right now (a vault can hold several) */
  async getWrapBundleSize(wrap: MarketItem['wrap']): Promise<number | undefined> {
    if (!wrap?.tokenId || !wrap.contract) return undefined;
    const { data, error } = await supabase.rpc('wrapped_bundle_size' + this.suffix, {
      p_wrapper_contract: wrap.contract,
      p_wrapper_token_id: wrap.tokenId,
    });
    if (error) {
      console.warn('Failed to fetch bundle size', { wrap, error });
      return undefined;
    }
    return Number(data) || undefined;
  }

  /**
   * The item's public listing at another market (if any): by the depositor, at the market holding
   * it in escrow, or for a wrapped item, by the wrapper's holder on OpenSea.
   */
  async getExternalListing(item: MarketItem): Promise<ExternalListing | null> {
    const venue = item.escrowVenue ?? (item.wrap?.owner ? 'opensea' : null);
    const seller = item.escrowVenue ? item.prevOwner : item.wrap?.owner;
    if (!venue || !seller) return null;
    const { data, error } = await supabase
      .from('listings' + this.suffix)
      .select('venue, createdAt, minValue')
      .eq('hashId', item.hashId)
      .eq('venue', venue)
      .eq('listedBy', seller.toLowerCase())
      .eq('toAddress', '0x0000000000000000000000000000000000000000')
      .limit(1);
    if (error) {
      console.warn('Failed to fetch external listing', { hashId: item.hashId, error });
      return null;
    }
    return (data?.[0] as ExternalListing) ?? null;
  }

  async getListingFromHashId(hashId: string | undefined, prevOwner: string | null | undefined): Promise<Listing | null> {
    if (!hashId || !prevOwner) return null;

    try {
      const [
        callL1,
        // callL2,
      ] = await Promise.all([
        this.web3Svc.readMarketContract('hashesOfferedForSale', [prevOwner, hashId]),
        // this.web3Svc.phunksOfferedForSaleL2(hashId),
      ]);

      const offer = callL1[0] ? callL1 : null;
      if (!offer?.[0]) return null;

      const listing = {
        createdAt: new Date().toISOString(),
        hashId: offer[1],
        minValue: offer[3].toString(),
        listedBy: offer[2],
        toAddress: offer[4],
        listed: offer[0],
      };

      return listing;
    } catch (error) {
      return null;
    }
  }

  /**
   * Checks consensus status for market items
   * @param marketItems Array of market items to check
   */
  async checkConsensus(marketItems: MarketItem[]): Promise<MarketItem[]> {
    if (!marketItems.length) return [];

    // Ethscriptions no longer runs a Sepolia indexer, so there's nothing to check against there.
    // Testnet only: mainnet always checks.
    if (environment.chainId === 11155111) {
      return marketItems.map((marketItem: MarketItem) => ({ ...marketItem, consensus: true }));
    }

    const apiBaseUrl = 'https://api.ethscriptions.com/v2';

    // One transaction_hash[] per item. Repeating plain transaction_hash returns only one of them,
    // so every other item looked "not found" and failed the check (bulk actions said they weren't
    // eligible).
    let params = new HttpParams().set('max_results', '100');
    marketItems.forEach((marketItem: MarketItem) => {
      params = params.append('transaction_hash[]', marketItem.hashId);
    });

    const fetchPage = (pageKey?: string): Observable<any> => {
      let pageParams = params;
      if (pageKey) {
        pageParams = pageParams.set('page_key', pageKey);
      }
      return this.http.get<any>(`${apiBaseUrl}/ethscriptions`, { params: pageParams });
    };

    return await firstValueFrom(
      fetchPage().pipe(
        expand((res: any) => res.pagination?.has_more ? fetchPage(res.pagination.page_key) : EMPTY),
        reduce((acc: any[], res) => res?.result ? [...acc, ...res.result] : acc, []),
        map((apiResults: any[]) => {
          // Map each item to check consensus against API results
          return marketItems.map((marketItem: MarketItem) => {
            const apiItem = apiResults.find((item: any) => 
              item.transaction_hash?.toLowerCase() === marketItem.hashId?.toLowerCase()
            );
            
            if (!apiItem) {
              console.log('checkConsensus: ethscription not found in API', marketItem.hashId);
              return { ...marketItem, consensus: false };
            }

            const consensus = 
              marketItem.owner?.toLowerCase() === apiItem.current_owner?.toLowerCase() && 
              (marketItem.prevOwner?.toLowerCase() === apiItem.previous_owner?.toLowerCase() || !marketItem.prevOwner);
            
            console.log('Consensus check:', {
              hashId: marketItem.hashId,
              localOwner: marketItem.owner,
              apiOwner: apiItem.current_owner,
              localPrevOwner: marketItem.prevOwner,
              apiPrevOwner: apiItem.previous_owner,
              consensus
            });

            return { ...marketItem, consensus, ethscriptionNumber: apiItem.ethscription_number ?? null };
          });
        }),
        catchError((err) => {
          console.log('checkConsensus error', err);
          return of(marketItems.map(p => ({ ...p, consensus: false })));
        })
      )
    );
  }

  ////////////////////////////////////////////////////////
  // CHECKS //////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Checks if addresses are holders
   * @param addresses Array of addresses to check
   */
  addressesAreHolders(addresses: string[]): Observable<any> {
    if (!addresses.length) return of([]);

    const query = supabase
      .rpc('addresses_are_holders' + this.suffix, { addresses });

    return from(query).pipe(
      map((res: any) => res.data),
    );
  }

  /**
   * Checks if an address is banned
   * @param address Address to check
   */
  async checkIsBanned(address: string): Promise<boolean> {
    if (environment.chainId === 1) return false;
    if (!address) return false;

    const { data, error } = await supabase
      .from('buyBans' + this.suffix)
      .select('*')
      .eq('id', address.toLowerCase());

    if (!data) return false;
    return data?.length > 0;
  }

  ////////////////////////////////////////////////////////
  // COLLECTIONS /////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches collections with preview data
   * @param previewLimit Number of preview items per collection
   */
  fetchCollections(onlyDisabled = false): Observable<Collection[]> {
    let params: any = {
      preview_limit: 20,
      show_inactive: onlyDisabled,
    };

    // Initial fetch
    const rpcFetch$: Observable<Collection[]> = defer(() => from(
      supabase.rpc(
        'fetch_collections_with_previews' + this.suffix,
        params
      )
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        if (!res.data) return [];
        return res.data
          .map((item: any) => ({
            ...item.ethscription,
            previews: item.ethscription?.previews || [],
          }))
          .sort((a: Collection, b: Collection) => a.id - b.id)
          .filter((item: Collection) => {
            if (environment.standalone) {
              return item.slug === environment.defaultCollection;
            }
            return true;
          });
      }),
      retry({
        count: 2,
        delay: (_err, retryCount) => timer(retryCount * 500),
      }),
      catchError((err) => {
        console.warn('Failed to fetch collections', { onlyDisabled, err });
        return of([]);
      }),
      // tap((res) => console.log('fetchCollections', res)),
    );

    // Realtime changes
    const changes$ = new Observable<Collection[]>(subscriber => {
      const channel = this.openChannel('collections_changes')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'collections' + this.suffix
          },
          (payload) => {
            subscriber.next(payload.new as Collection[]);
          }
        )
        .subscribe();

      return () => {
        channel.unsubscribe();
      };
    }).pipe(switchMap(() => rpcFetch$));

    return merge(rpcFetch$, changes$);
  }

  /**
   * Fetches disabled collections
   */
  fetchDisabledCollections(): Observable<any[]> {
    return this.fetchCollections(true);
  }

  /**
   * Fetches stats for a collection
   * @param slug Collection slug
   * @param days Number of days to fetch stats for
   */
  fetchStats(slug: string, days: number = 1000): Observable<any> {
    const endDate = new Date();
    const startDate = new Date();
    startDate.setDate(startDate.getDate() - days);

    const query = supabase
      .rpc(
        `get_total_volume${this.suffix}`,
        { start_date: startDate, end_date: endDate, slug_filter: slug }
      );

    const queryTopSales = supabase
      .rpc(
        `fetch_top_sales${this.suffix}`,
        { p_slug: slug, p_limit: 100 }
      );

    return forkJoin([from(query), from(queryTopSales)]).pipe(
      map(([res, topSales]) => ({
        totalVolume: res.data[0],
        topSales: topSales.data,
      })),
      // tap((res) => console.log('fetchStats', res)),
    );
  }

  /**
   * Fetches paginated data with filters
   * @param slug Collection slug
   * @param fromNum Starting number
   * @param toNum Ending number
   * @param filters Optional filters
   */
  fetchAllWithPagination(
    slug: string,
    fromNum: number,
    toNum: number,
    filters?: any,
    sortBy?: SortOption,
  ): Observable<MarketState['activeMarketRouteData']> {

    // A failed request (e.g. a statement timeout while the database is cold) is tried twice more
    return defer(() => from(
      supabase.rpc(`fetch_all_with_pagination${this.suffix}`, {
        p_slug: slug,
        p_from_num: fromNum,
        p_to_num: toNum,
        p_filters: filters,
        p_sort_by: sortBy,
      })
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return res;
      }),
      retry({ count: 2, delay: 1000 }),
      switchMap((res: any) => {
        return this.attributesSvc.getAttributes(slug).pipe(
          map((attributes) => {
            const data = res.data;
            return {
              data: data.data.map((item: MarketItem) => ({
                ...item,
                attributes: attributes?.[item.sha] || [],
              } as MarketItem)),
              total: data.total_count
            }
          }),
        )
      }),
      catchError((err) => {
        return of({ data: [], total: 0 });
      })
    );
  }

  /**
   * Fetches mint progress for a collection
   * @param slug Collection slug
   */
  fetchMintProgress(slug: string): Observable<number> {
    if (!slug) return of(0);

    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('*', { count: 'exact', head: true })
      .eq('slug', slug);

    const fetch$ = from(query).pipe(
      // tap((res: any) => console.log('fetchMintProgress', res)),
      map((res: any) => res.count || 0),
    );

    return merge(
      fetch$,
      this.watchEthscriptionsBySlug(slug).pipe(
        switchMap(() => fetch$)
      )
    );
  }

  ////////////////////////////////////////////////////////
  // AUCTIONS ////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  auctionChannels = new Map<number, Observable<any>>();
  watchAuctionBids(auctionId: number): Observable<any[]> {
    if (!auctionId) return of([]);

    if (this.auctionChannels.has(auctionId)) {
      return this.auctionChannels.get(auctionId)!;
    }

    const channel$ = new Observable<void>((subscriber) => {
      const channel = this.openChannel(`auctionBids_changes__${auctionId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'auctionBids' + this.suffix, filter: `auctionId=eq.${auctionId}` }, (payload: any) => {
          // Realtime filters take one column, so other auction houses' auction with this number are skipped here
          if (payload.new?.auctionHouse && payload.new.auctionHouse !== environment.auctionHouseAddress) return;
          subscriber.next();
        })
        .subscribe();

      return () => {
        channel.unsubscribe();
        this.auctionChannels.delete(auctionId);
      };
    }).pipe(
      share()
    );

    const watchStream$ = merge(
      this.fetchAuctionBids(auctionId),
      channel$.pipe(
        switchMap(() => this.fetchAuctionBids(auctionId))
      )
    );

    this.auctionChannels.set(auctionId, watchStream$);
    return watchStream$;
  }

  private fetchAuctionBids(auctionId: number): Observable<any[]> {
    if (!auctionId) return of([]);

    // Each auction house numbers its auctions from 1, so a number only means something with its house
    const query = supabase
      .from('auctionBids' + this.suffix)
      .select('*')
      .eq('auctionHouse', environment.auctionHouseAddress)
      .eq('auctionId', auctionId);

    return from(query).pipe(
      map((res: any) => res.data.sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()))
    );
  }

  ////////////////////////////////////////////////////////
  // USD /////////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches the current USD price of ETH from CoinGecko, or Coinbase if that fails. Neither needs
   * an API key. Returns 0 if both fail.
   */
  fetchUSDPrice(): Observable<number> {
    const coinbase = this.http.get('https://api.coinbase.com/v2/prices/ETH-USD/spot').pipe(
      map((res: any) => Number(res?.data?.amount) || 0),
      catchError(() => of(0)),
    );

    return this.http.get('https://api.coingecko.com/api/v3/simple/price', {
      params: { ids: 'ethereum', vs_currencies: 'usd' }
    }).pipe(
      map((res: any) => Number(res?.ethereum?.usd) || 0),
      catchError(() => of(0)),
      switchMap((price) => price ? of(price) : coinbase),
    );
  }

  /**
   * Fetches merkle proofs for a token
   * @param hashId Token hash ID
   */
  fetchProofs(hashId: string): Observable<any> {
    return this.http.get(`http://localhost:3000/merkle-proofs`, {
      params: {
        leaf: hashId
      },
      responseType: 'text'
    });
  }

  /**
   * Fetches leaderboard data
   */
  fetchLeaderboard(): Observable<any> {
    return from(from(supabase.rpc('fetch_leaderboard' + this.suffix))).pipe(
      map((res: any) => res.data),
    );
  }

  ////////////////////////////////////////////////////////
  // COMMENTS ////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches comments for a given topic
   * @param rootTopic Topic to fetch comments for
   */
  async fetchComments(rootTopic: string): Promise<CommentWithReplies[]> {
    if (!rootTopic) return [];

    // Helper function to fetch comments for a given topic
    const fetchReplies = async (topic: string): Promise<CommentWithReplies[]> => {
      const { data, error } = await supabase
        .from('comments' + this.suffix)
        .select('*')
        .eq('topic', topic.toLowerCase())
        // .eq('deleted', false)
        .order('createdAt', { ascending: false });

      if (error || !data) return [];

      // For each comment, recursively fetch its replies
      const commentsWithReplies = await Promise.all(
        data.map(async (comment) => {
          const replies = await fetchReplies(comment.id);
          return {
            ...comment,
            replies: replies.length > 0 ? replies : undefined
          };
        })
      );

      return commentsWithReplies;
    };

    // Start fetching from the root topic
    return await fetchReplies(rootTopic.toLowerCase());
  }

  /**
   * Fetches comment changes for a given topic
   * @param topics Array of topics to fetch changes for
   */
  getCommentChanges(topics: string[]): Observable<void> {
    // console.log('getCommentChanges', topics);
    const table = 'comments' + this.suffix;

    const isInserted = (payload: RealtimePostgresInsertPayload<{
      [key: string]: any;
    }>, topics: string[]) => {
      const topic = payload.new.topic || payload.new.id;
      return topics.includes(topic);
    };

    const isUpdated = (payload: RealtimePostgresUpdatePayload<{
      [key: string]: any;
    }>, topics: string[]) => {
      const topic = payload.new.topic || payload.new.id;
      return topics.includes(topic);
    };

    return new Observable(subscriber => {
      const subscription = this.openChannel('comments')
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table },
          (payload) => {
            if (isInserted(payload, topics)) subscriber.next();
          }
        )
        .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table },
          (payload) => {
            if (isUpdated(payload, topics)) subscriber.next();
          }
        )
        .subscribe();

      return () => subscription.unsubscribe();
    });
  }

  /**
   * Fetches user avatar for a given address
   * @param address User address
   */
  async getUserAvatar(address: string): Promise<string> {
    const { data, error } = await supabase
      .from('ethscriptions' + this.suffix)
      .select('*')
      .eq('owner', address.toLowerCase())
      .limit(1);

    if (error) return '';
    return data[0]?.sha || '';
  }
}

/**
 * An ethscription's creation and transfers from the ethscriptions API, newest first, as transaction
 * history rows. Its first transfer (in its own creation transaction) is the creation. The API
 * doesn't say what ETH changed hands, so there are no amounts.
 */
function externalHistory(result: any): Event[] | null {
  const transfers: any[] = Array.isArray(result?.ethscription_transfers) ? result.ethscription_transfers : [];
  if (!transfers.length) return null;

  const order = (t: any) => [Number(t.block_number), Number(t.transaction_index), Number(t.transfer_index ?? 0)];
  const sorted = [...transfers].sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });

  return sorted.map((t) => {
    const created = t.transaction_hash === result.transaction_hash && Number(t.transfer_index ?? 0) === 0;
    return {
      blockHash: t.block_blockhash ?? '',
      blockNumber: t.block_number != null ? Number(t.block_number) : null,
      blockTimestamp: t.block_timestamp ? new Date(Number(t.block_timestamp) * 1000).toISOString() : null,
      from: (t.from_address ?? '').toLowerCase(),
      to: (t.to_address ?? '').toLowerCase(),
      hashId: result.transaction_hash,
      sha: (result.content_sha ?? '').replace('0x', ''),
      id: 0,
      txHash: t.transaction_hash,
      txId: `${t.transaction_hash}-${t.transfer_index ?? 0}`,
      txIndex: t.transaction_index != null ? String(t.transaction_index) : null,
      value: null,
      type: created ? 'created' : 'transfer',
      venue: 'native-ethscriptions',
    } as Event;
  });
}
