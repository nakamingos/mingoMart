
import { Component, input, output, signal, ChangeDetectionStrategy } from '@angular/core';

import { RouterLink } from '@angular/router';

import { Auction, AuctionBid } from '@/models/db';

import { DataService } from '@/services/data.service';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { environment } from '@environments/environment';

@Component({
  standalone: true,
  imports: [
    RouterLink,
    WalletAddressDirective,
    WeiToEthPipe
],
  selector: 'app-bid-history',
  templateUrl: './bid-history.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./bid-history.component.scss']
})

export class BidHistoryComponent {

  explorerUrl = environment.explorerUrl;

  auction = input<Auction | null>();
  auctionBids = input<AuctionBid[] | null>();
  /** The item's collection, to link each bidder to their items in it */
  slug = input<string | null>(null);

  bidsLength = output<number>();

  viewAllBids = signal(false);

  constructor(
    public dataSvc: DataService
  ) {}

}
