import { AfterViewInit, Component, computed, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, QueryList, signal, SimpleChanges, ViewChildren, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { NgxPaginationModule } from 'ngx-pagination';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { WaIntersectionObserver } from '@ng-web-apis/intersection-observer';

import { GlobalState, TraitFilter } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { GridDisplay, ViewType } from '@/models/view-types';
import { MarketItem } from '@/models/db';

import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';

import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';
import { FormatCashPipe } from '@/pipes/format-cash.pipe';
import { SortPipe } from '@/pipes/sort.pipe';
import { AttributeFilterPipe } from '@/pipes/attribute-filter';
import { ImageUrlPipe } from '@/pipes/image-url.pipe';
import { RankPipe } from '@/pipes/rank.pipe';
import { SortOption } from '@/models/sorts.model';

import { environment } from '@environments/environment';

import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as marketStateActions from '@/state/market/market-state.actions';

@Component({
  selector: 'app-market-item-grid',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    NgxPaginationModule,
    WaIntersectionObserver,

    VenueLogoComponent,

    WeiToEthPipe,
    FormatCashPipe,
    SortPipe,
    AttributeFilterPipe,
    ImageUrlPipe,
    RankPipe,
  ],
  host:  {
    '[class.selectable]': 'selectable',
    '[class]': 'viewType',
    '[class.narrow]': 'narrow',
    '[class.hide-prices]': '!showPrices',
    '[class.hide-details]': '!showDetails',
    '[attr.data-display]': 'display',
    '[style.--fit-columns]': 'fitColumns',
    '[style.--fit-columns-mobile]': 'fitColumnsMobile',
    '[style.grid-template-columns]': 'screenColumnsTemplate()',
  },
  templateUrl: './market-item-grid.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-item-grid.component.scss']
})

export class MarketItemGridComponent implements OnChanges, AfterViewInit, OnDestroy {

  @ViewChildren('marketItemCheck') marketItemCheck!: QueryList<ElementRef<HTMLInputElement>>;

  escrowAddress = environment.marketAddress;

  @Input() marketType!: MarketType;
  @Input() activeSort!: SortOption;
  @Input() narrow: boolean = false;

  @Input() viewType: ViewType = 'market';
  @Input() slug!: string;
  @Input() marketItemData!: MarketItem[] | null;
  @Input() total: number = 0;
  @Input() limit: number = 0;

  /**
   * How many items a compact grid's item size is based on. Set it to match another grid's size.
   * Defaults to this grid's own items.
   */
  @Input() fitCount?: number;

  /**
   * Market grids: how many items the item size is based on (the collection's size, so every grid
   * page of a collection matches). A collection that fits on the screen gets fewer, larger columns,
   * as large as fit without making the page longer. Unset keeps the stylesheet's columns.
   */
  @Input() screenFitCount?: number;

  @Input() defaultBackground?: string | null;

  /**
   * Market page grids: the layout picked in the toolbar. Unset is the stylesheet's grid, the same
   * as 'grid'.
   */
  @Input() display: GridDisplay | null = null;
  @Input() showPrices: boolean = true;
  /** Everything under each item: number, venue logo, price */
  @Input() showDetails: boolean = true;

  @Input() showLabels: boolean = true;
  @Input() traitFilters!: TraitFilter | null;
  @Input() observe: boolean = false;

  @Input() selectable: boolean = false;
  @Input() selectAll: boolean = false;

  @Input() walletAddress!: string | null | undefined;

  @Output() selectedChange = new EventEmitter<{ [string: MarketItem['hashId']]: MarketItem }>();
  @Input() selected: { [string: MarketItem['hashId']]: MarketItem } = {};

  limitArr: number[] = [];

  /**
   * Compact grids are sized for `limit` items (22 columns on desktop, 10 on mobile). If `fitCount`
   * is lower, use fewer, larger columns, so that many items would fill the same area. Null keeps
   * the stylesheet's column count.
   */
  fitColumns: number | null = null;
  fitColumnsMobile: number | null = null;

  usd$ = this.store.select(dataStateSelectors.selectUsd);
  collections$ = this.store.select(dataStateSelectors.selectCollections);

  showLoadMore: boolean = false;
  ranksActive = signal(false);

  /** Columns set by screenFitCount, or null for the stylesheet's */
  screenColumns = signal<number | null>(null);
  screenColumnsTemplate = computed(() => {
    const columns = this.screenColumns();
    return columns ? `repeat(${columns}, calc(100% / ${columns}))` : null;
  });
  private resizeObserver?: ResizeObserver;
  private lastWidth = 0;
  private onWindowResize = () => this.updateScreenColumns();

  ngAfterViewInit(): void {
    if (typeof ResizeObserver === 'undefined') return;
    // Only width matters: reacting to the grid's own height change could flip back and forth
    this.resizeObserver = new ResizeObserver(([entry]) => {
      if (Math.abs(entry.contentRect.width - this.lastWidth) < 1) return;
      this.lastWidth = entry.contentRect.width;
      this.updateScreenColumns();
    });
    this.resizeObserver.observe(this.el.nativeElement);
    window.addEventListener('resize', this.onWindowResize);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
  }

  /**
   * The stylesheet's column count for market grids at this screen width (keep in step with the
   * .scss): the grid (and grids without a layout), or the large grid
   */
  private normalMarketColumns(): number {
    const width = window.innerWidth;
    if (this.display === 'large-grid') {
      if (width <= 800) return 3;
      if (width <= 1000) return this.narrow ? 4 : 6;
      if (width <= 1200) return this.narrow ? 5 : 7;
      return this.narrow ? 6 : 9;
    }
    if (width <= 800) return 4;
    if (width <= 1000) return this.narrow ? 7 : 10;
    if (width <= 1200) return this.narrow ? 9 : 12;
    return this.narrow ? 11 : 16;
  }

  /** Works out screenColumns from the grid's width and the room left above the footer */
  private updateScreenColumns(): void {
    const count = this.screenFitCount ?? 0;
    const host = this.el.nativeElement as HTMLElement;
    const main = host.closest('main');
    // Only the two gapless grids grow their items to fit the screen; the other layouts are set sizes
    const fits = !this.display || this.display === 'grid' || this.display === 'large-grid';
    if (this.viewType !== 'market' || !fits || count <= 0 || !main) {
      this.screenColumns.set(null);
      return;
    }

    // Item height beyond its square image (labels), measured from items on the page
    const items = Array.from(host.querySelectorAll<HTMLElement>(':scope > .item:not(.more)')).slice(0, 50);
    if (!items.length) return; // wait for items to measure
    const labelHeight = Math.max(0, ...items.map((item) => item.getBoundingClientRect().height - item.getBoundingClientRect().width));

    // The page's main area is at least a set height (the footer starts below it): the grid can
    // grow down to there, less the padding and wrappers below it, without making the page longer
    const scrollY = window.scrollY;
    const mainStyle = getComputedStyle(main);
    const mainTop = main.getBoundingClientRect().top + scrollY;
    const minHeight = parseFloat(mainStyle.minHeight) || 0;
    const borderBox = mainStyle.boxSizing === 'border-box';
    const contentBottom = borderBox
      ? mainTop + minHeight - parseFloat(mainStyle.paddingBottom) - parseFloat(mainStyle.borderBottomWidth)
      : mainTop + parseFloat(mainStyle.paddingTop) + minHeight;
    let below = parseFloat(getComputedStyle(host).marginBottom) || 0;
    for (let el = host.parentElement; el && el !== main; el = el.parentElement) {
      const style = getComputedStyle(el);
      below += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.marginBottom) || 0);
    }
    const available = contentBottom - below - (host.getBoundingClientRect().top + scrollY);

    this.screenColumns.set(screenFitColumns({
      count,
      normalColumns: this.normalMarketColumns(),
      width: host.clientWidth,
      available,
      labelHeight,
      rowGap: parseFloat(getComputedStyle(host).rowGap) || 0,
    }));
  }

  private updateFitColumns(): void {
    const count = Math.min(this.fitCount ?? this.marketItemData?.length ?? 0, this.limit);
    const fit = this.viewType === 'compact' && count > 0 && this.limit > 0;
    this.fitColumns = fit ? fitColumnCount(count, 22, Math.ceil(this.limit / 22)) : null;
    this.fitColumnsMobile = fit ? fitColumnCount(count, 10, Math.ceil(this.limit / 10)) : null;
  }

  constructor(
    private store: Store<GlobalState>,
    private el: ElementRef,
    public dataSvc: DataService,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.limit) {
      this.limitArr = Array.from({length: this.limit}, (_, i) => i);
    }

    if (changes.limit || changes.marketItemData || changes.viewType || changes.fitCount) {
      this.updateFitColumns();
    }

    if (changes.screenFitCount || changes.narrow || changes.viewType || changes.marketItemData || changes.display || changes.showPrices || changes.showDetails) {
      // After the items render, so they can be measured
      setTimeout(() => this.updateScreenColumns());
    }

    if (changes.selected && !changes.selected.firstChange) {
      this.marketItemCheck?.forEach((checkbox) => {
        const hashId = checkbox.nativeElement.dataset.hashId;
        if (!hashId) return;
        checkbox.nativeElement.checked = !!this.selected[hashId];
      });
    }

    if (changes.selectAll) {
      this.marketItemCheck?.forEach((checkbox) => {
        if (!this.marketItemData) return;
        checkbox.nativeElement.checked = this.selectAll;

        const hashId = checkbox.nativeElement.dataset.hashId;
        if (!hashId) return;

        const marketItem = this.marketItemData.find((marketItem) => marketItem.hashId === hashId);
        if (!marketItem) return;
        this.selectMarketItem(marketItem, true, !this.selectAll);
      });
    }

    if (changes.traitFilters && !changes.traitFilters.firstChange) {
      this.limit = 250;
    }

    if (changes.total && this.childrenLength() === this.total) {
      this.showLoadMore = false;
    }
  }

  selectMarketItem(
    marketItem: MarketItem,
    upsert: boolean = false,
    remove: boolean = false
  ) {
    if (remove) {
      const selected = { ...this.selected };
      delete selected[marketItem.hashId];
      this.selected = selected;
      this.selectedChange.emit(this.selected);
      return;
    }

    if (upsert) {
      if (!this.selected[marketItem.hashId]) this.selected[marketItem.hashId] = marketItem;
    } else {
      if (this.selected[marketItem.hashId]) {
        const selected = { ...this.selected };
        delete selected[marketItem.hashId];
        this.selected = selected;
      } else {
        this.selected[marketItem.hashId] = marketItem;
      }
    }

    this.selectedChange.emit(this.selected);
  }

  onIntersection($event: IntersectionObserverEntry[]): void {
    if (!this.observe || !this.marketItemData) return;

    $event.forEach((entry) => {
      if (entry.isIntersecting) {

        const target = entry.target as HTMLElement;
        const index = Number(target.dataset.index) + 1;
        const limit = this.limit;

        // console.log({
        //   children: this.childrenLength(),
        //   index,
        //   limit,
        //   total: this.total,
        // });

        if (index >= (this.childrenLength() - 50)) {
          this.limit = this.limit >= this.total ? this.total : this.childrenLength() + 250;
        }

        this.showLoadMore = this.childrenLength() < this.limit || this.childrenLength() !== this.total;
      }
    });
  }

  loadMore() {
    if (this.marketType === 'all') {
      this.store.dispatch(
        marketStateActions.setPagination({
          pagination: {
            fromIndex: this.childrenLength() || 0,
            toIndex: this.limit >= this.total ? this.total : this.limit,
          }
        })
      );
    }
  }

  childrenLength() {
    return [...this.el.nativeElement.children].filter((child: HTMLElement) => !child.classList.contains('more')).length;
  }

  private getDefaultBackground(marketItem?: MarketItem): string | null | undefined {
    return marketItem?.collection && 'defaultBackground' in marketItem.collection
      ? marketItem.collection.defaultBackground
      : this.defaultBackground;
  }

  baseImageBackgroundColor(marketItem?: MarketItem): string | null {
    return normalizeDefaultBackground(this.getDefaultBackground(marketItem));
  }

  hasTransparentBackground(marketItem?: MarketItem): boolean {
    return this.getDefaultBackground(marketItem) === null;
  }
}

/**
 * Columns for a market grid of `count` items, as large as fit in `available` height (null: keep
 * the normal columns). Never more columns than normal, so items are never smaller than usual.
 * Fewer items than a row fill one row; more get the fewest columns whose rows all fit.
 */
export function screenFitColumns(args: {
  count: number;
  normalColumns: number;
  width: number;
  available: number;
  /** An item's height beyond its square image */
  labelHeight: number;
  rowGap: number;
}): number | null {
  const { count, normalColumns, width, available, labelHeight, rowGap } = args;
  if (count <= 0 || width <= 0 || available <= 0) return null;

  const height = (columns: number) => {
    const rows = Math.ceil(count / columns);
    return rows * (width / columns + labelHeight) + (rows - 1) * rowGap;
  };
  // Fewer items than a row: one row, as wide as fits
  const first = count < normalColumns ? count : 1;
  for (let columns = first; columns < normalColumns; columns++) {
    if (height(columns) <= available) return columns;
  }
  return null;
}

/**
 * The fewest columns (so the largest square items) that fit `count` items in the area a full grid
 * of `baseColumns` x `baseRows` takes: rows used x item size must not exceed that area's height.
 */
export function fitColumnCount(count: number, baseColumns: number, baseRows: number): number {
  for (let columns = 1; columns < baseColumns; columns++) {
    if (Math.ceil(count / columns) * baseColumns <= baseRows * columns) return columns;
  }
  return baseColumns;
}
