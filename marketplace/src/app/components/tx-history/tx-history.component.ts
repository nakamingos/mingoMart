import { Component, Input, OnChanges, SimpleChanges, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { TimeagoModule } from 'ngx-timeago';
import { LazyImageModule } from '@/modules/lazy-image.module';

import { Store } from '@ngrx/store';
import { BehaviorSubject, catchError, filter, of, switchMap } from 'rxjs';
import { zeroAddress } from 'viem';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { DataService } from '@/services/data.service';

import { EventType, GlobalState } from '@/models/global-state';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';
import { Event, MarketItem } from '@/models/db';
import { getOpenSeaItemUrl } from '@/constants/event-venues';

import { environment } from '@environments/environment';

type EventLabels = {
  [type in EventType]: string;
};

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    TimeagoModule,
    LazyImageModule,

    VenueLogoComponent,
    AddressVenueLogoComponent,

    WalletAddressDirective,

    WeiToEthPipe,
  ],
  selector: 'app-tx-history',
  templateUrl: './tx-history.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./tx-history.component.scss']
})

export class TxHistoryComponent implements OnChanges {

  ZERO_ADDRESS = zeroAddress;
  explorerUrl = environment.explorerUrl;

  @Input() item!: MarketItem;

  private fetchTxHistory = new BehaviorSubject<MarketItem | null>(null);
  fetchTxHistory$ = this.fetchTxHistory.asObservable();

  tokenSales$ = this.fetchTxHistory$.pipe(
    filter((item) => !!item?.hashId),
    // An ethscription outside our collections brings its own history (from the ethscriptions API)
    switchMap((item) => item!.externalHistory
      ? of(item!.externalHistory)
      : this.dataSvc.fetchSingleTokenEvents(item!.hashId)),
    catchError(error => {
      console.error('Error fetching transaction history', error);
      return of(null);
    })
  );

  eventLabels: Partial<EventLabels> = {
    created: 'Created',
    transfer: 'Transfer',
    escrow: 'Escrow',
    HashOffered: 'Offered',
    HashBidEntered: 'Bid Entered',
    HashBidWithdrawn: 'Bid Withdrawn',
    HashBought: 'Bought',
    HashNoLongerForSale: 'Offer Withdrawn',
    bridgeOut: 'Lock',
    bridgeIn: 'Unlock',
    AuctionCreated: 'Auction Created',
    AuctionBid: 'Auction Bid',
    AuctionExtended: 'Auction Extended',
    AuctionSettled: 'Auction Settled',
    wrapped: 'Wrapped',
    unwrapped: 'Unwrapped',
  };

  constructor(
    private store: Store<GlobalState>,
    private dataSvc: DataService,
  ) {}

  /**
   * Where an event's time links to: its transaction, or for an OpenSea listing (an off-chain
   * order, so no block) the wrapper's page on OpenSea.
   */
  txUrl(event: Event): string | null {
    if (event.blockNumber == null && event.venue === 'opensea') {
      const tokenId = this.item?.wrap?.tokenId;
      return tokenId ? getOpenSeaItemUrl(tokenId) : null;
    }
    return `${this.explorerUrl}/tx/${event.txHash}`;
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.item && changes.item.currentValue) {
      this.fetchTxHistory.next(this.item);
    }
  }
}
