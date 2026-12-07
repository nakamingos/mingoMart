import { Component, input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';

import { MarketItem } from '@/models/db';
import { GlobalState } from '@/models/global-state';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';

import { FormatCashPipe } from '@/pipes/format-cash.pipe';
import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { environment } from '@environments/environment';
import { selectUsd } from '@/state/data/data-state.selectors';
import { getEventVenueLabel, getOpenSeaItemUrl } from '@/constants/event-venues';
import { getExternalEscrowByVenue } from '@/constants/escrow-venues';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,

    WalletAddressDirective,
    AddressVenueLogoComponent,

    WeiToEthPipe,
    FormatCashPipe,
  ],
  selector: 'app-item-status',
  templateUrl: './item-status.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./item-status.component.scss'],
})
export class ItemStatusComponent {

  escrowAddress = environment.marketAddress;
  explorerUrl = environment.explorerUrl;
  bridgeAddress = environment.bridgeAddress;

  item = input.required<MarketItem>();

  venueLabel = getEventVenueLabel;
  openSeaItemUrl = getOpenSeaItemUrl;
  venueEscrow = getExternalEscrowByVenue;

  usd$ = this.store.select(selectUsd);

  constructor(
    private store: Store<GlobalState>,
  ) {}
}
