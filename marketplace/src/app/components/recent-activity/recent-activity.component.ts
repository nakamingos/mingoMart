import { Component, ElementRef, input, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { NgSelectModule } from '@ng-select/ng-select';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { TimeagoModule } from 'ngx-timeago';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';

import { DataService } from '@/services/data.service';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { EventType, GlobalState, TxFilterItem } from '@/models/global-state';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';

import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import * as appStateSelectors from '@/state/app/app-state.selectors';

import { Collection } from '@/models/data.state';
import { combineLatest, firstValueFrom, map } from 'rxjs';

import { ActivityGroup, visibleActivity } from './activity-groups';
import { normalizeDefaultBackground } from '@/constants/background-color';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    TimeagoModule,
    NgSelectModule,
    ReactiveFormsModule,
    FormsModule,

    VenueLogoComponent,

    FitDropdownDirective,
    WalletAddressDirective,
    AddressVenueLogoComponent,
    WeiToEthPipe,
  ],
  selector: 'app-recent-activity',
  templateUrl: './recent-activity.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./recent-activity.component.scss']
})
export class RecentActivityComponent {

  readonly pageSize = 24;

  @ViewChild('scroller') scroller!: ElementRef<HTMLDivElement>;

  collection = input.required<Collection | null>();

  txFilters: TxFilterItem[] = [
    { label: 'All', value: 'All' },
    { label: 'Offered', value: 'HashOffered' },
    { label: 'Sold', value: 'HashBought' },
    { label: 'Transferred', value: 'transfer' },
    { label: 'Created', value: 'created' },
    { label: 'Auction Created', value: 'AuctionCreated' },
    { label: 'Auction Bid', value: 'AuctionBid' },
    { label: 'Auction Settled', value: 'AuctionSettled' },
    { label: 'Wrapped', value: 'wrapped' },
    { label: 'Unwrapped', value: 'unwrapped' },
    // { label: 'Bid Entered', value: 'HashBidEntered' },
    // { label: 'Bid Withdrawn', value: 'HashBidWithdrawn' },
    // { label: 'Bridged', value: 'bridgeOut' },
    // { label: 'Bridged', value: 'bridgeIn' },

    // { label: 'Escrowed', value: 'escrow' },
    // { label: 'Offer Withdrawn', value: 'HashOfferWithdrawn' },
  ];

  _activeTxFilter: EventType = this.txFilters[0].value;

  labels: any = {
    HashOffered: 'Offered',
    HashBought: 'Bought',
    transfer: 'Transferred to',
    created: 'Created by',
    bridgeOut: 'Bridged (Locked) by',
    bridgeIn: 'Bridged (Unlocked) by',
    AuctionCreated: 'Auction Created by',
    AuctionBid: 'Auction Bid',
    AuctionSettled: 'Auction Settled',
    wrapped: 'Wrapped by',
    unwrapped: 'Unwrapped by',
    // escrow: 'Escrowed by',
    // HashBidEntered: 'Bid entered',
    // HashBidWithdrawn: 'Bid withdrawn',
    // HashNoLongerForSale: 'Offer withdrawn',
  };

  /** A bundle's cards (several items from one Emblem vault) */
  bundleLabels: any = {
    HashOffered: 'Offered Bundle',
    HashBought: 'Bought Bundle',
    transfer: 'Transferred Bundle to',
    wrapped: 'Wrapped Bundle by',
    unwrapped: 'Unwrapped Bundle by',
  };

  usd$ = this.store.select(dataStateSelectors.selectUsd);
  /** One card per event, except a bundle's events, which share cards (see groupActivity) */
  groups$ = combineLatest([
    this.store.select(dataStateSelectors.selectEvents),
    this.store.select(dataStateSelectors.selectEventsLookahead),
  ]).pipe(
    map(([events, lookahead]) => events ? visibleActivity(events, lookahead) : null),
  );
  showViewMore$ = this.store.select(dataStateSelectors.selectHasMoreEvents);

  constructor(
    private store: Store<GlobalState>,
    public dataSvc: DataService
  ) {
    this.store.dispatch(appStateActions.setEventTypeFilter({ eventTypeFilter: this._activeTxFilter }));
  }

  setActiveTxFilter(filter: TxFilterItem): void {
    this.store.dispatch(appStateActions.setEventTypeFilter({ eventTypeFilter: filter.value }));
    this.scroller?.nativeElement?.scrollTo({ left: 0, top: 0 });
  }

  async paginateEvents() {
    const page$ = this.store.select(appStateSelectors.selectEventPage);
    const page = await firstValueFrom(page$);
    // console.log('paginateEvents', page, page + 1);
    this.store.dispatch(appStateActions.setEventPage({ page: page + 1 }));
  }

  resetPagination() {
    this.store.dispatch(appStateActions.setEventPage({ page: 0 }));
    this.scroller?.nativeElement?.scrollTo({ left: 0, top: 0 });
  }

  label(group: ActivityGroup): string {
    const type = group.event.type!;
    return (group.items.length > 1 && this.bundleLabels[type]) || this.labels[type];
  }

  hasTransparentBackground(): boolean {
    return this.collection()?.defaultBackground === null;
  }

  imageBackgroundColor(): string | null {
    return normalizeDefaultBackground(this.collection()?.defaultBackground);
  }
}
