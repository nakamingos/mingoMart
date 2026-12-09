
import { Component, effect, input, signal, untracked, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { NgSelectModule } from '@ng-select/ng-select';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';

import { SortOption } from '@/models/sorts.model';;
import { GlobalState } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { marketSorts, sortLabels } from '@/constants/sorts';
import { setActiveSort } from '@/state/market/market-state.actions';

@Component({
  standalone: true,
  imports: [
    NgSelectModule,
    FormsModule,

    FitDropdownDirective,
],
  selector: 'app-market-sorts',
  templateUrl: './market-sorts.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-sorts.component.scss']
})
export class MarketSortsComponent {

  marketType = input.required<MarketType>();
  activeSort = input.required<SortOption>();
  /** Off for collections without ranks: no rank sorts */
  hasRanks = input<boolean>(true);
  /** In place of the market type's usual sorts (the wallet page's) */
  sortOptions = input<SortOption[] | null>(null);

  sorts = signal<SortOption[]>([]);
  activeSortOption = signal<SortOption | null>(null);

  sortLabels = sortLabels;

  constructor(
    private store: Store<GlobalState>,
  ) {
    effect(() => {
      const marketType = this.marketType();
      const activeSort = this.activeSort();
      const hasRanks = this.hasRanks();
      const sortOptions = this.sortOptions();

      untracked(() => {
        const rankSorts = [SortOption.RANK_LOW, SortOption.RANK_HIGH];
        this.sorts.set((sortOptions ?? marketSorts[marketType]).filter((sort) => hasRanks || !rankSorts.includes(sort)));
        this.activeSortOption.set(activeSort || null);
      });
    });
  }

  /**
   * Sets the active sort option for the market view
   * @param $event - The sort option selected by the user
   */
  setSort($event: SortOption): void {
    this.store.dispatch(setActiveSort({ activeSort: $event }));
  }
}
