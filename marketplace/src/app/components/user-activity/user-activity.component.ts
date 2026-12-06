import { Component, effect, input, ChangeDetectionStrategy } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { TimeagoModule } from 'ngx-timeago';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { switchMap } from 'rxjs';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';

import { DataService } from '@/services/data.service';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { GlobalState } from '@/models/global-state';
import { getEventVenueLabel } from '@/constants/event-venues';

import * as dataStateSelectors from '@/state/data/data-state.selectors';

@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    TimeagoModule,

    WalletAddressDirective,
    AddressVenueLogoComponent,

    WeiToEthPipe,
  ],
  selector: 'app-user-activity',
  templateUrl: './user-activity.component.html',
  styleUrls: ['./user-activity.component.scss']
})
export class UserActivityComponent {

  address = input.required<string>();
  events$ = toObservable(this.address).pipe(
    switchMap((address: string) => this.dataSvc.fetchUserEvents(address, 10))
  )

  labels: any = {
    HashBidEntered: 'New bid of',
    HashBidWithdrawn: 'Bid withdrawn',
    HashOffered: 'Offered for',
    HashBought: 'Bought for',
    transfer: 'Transferred to',
    created: 'Created by',
    bridgeOut: 'Bridged by',
    bridgeIn: 'Bridged (Unlocked) by',
    wrapped: 'Wrapped by',
    unwrapped: 'Unwrapped by',
    // escrow: 'Escrowed by',
    // HashNoLongerForSale: 'Offer withdrawn',
  };

  getVenueLabel = getEventVenueLabel;

  usd$ = this.store.select(dataStateSelectors.selectUsd);

  constructor(
    private store: Store<GlobalState>,
    public dataSvc: DataService
  ) {}
}
