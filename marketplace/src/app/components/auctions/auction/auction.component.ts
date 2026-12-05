import { Component, input, output, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { toObservable } from '@angular/core/rxjs-interop';
import { combineLatest, delay, distinctUntilChanged, filter, firstValueFrom, map, of, shareReplay, switchMap, tap } from 'rxjs';
import { formatEther, zeroAddress } from 'viem';

import { Collection } from '@/models/data.state';
import { Auction, MarketItem } from '@/models/db';
import { getMinimumBid } from '@/models/auctions';
import { GlobalState, Notification } from '@/models/global-state';

import { Web3Service } from '@/services/web3.service';
import { DataService } from '@/services/data.service';
import { UtilService } from '@/services/util.service';

import { TimerComponent } from './timer/timer.component';
import { BidHistoryComponent } from './bid-history/bid-history.component';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { upsertNotification } from '@/state/notification/notification.actions';
import * as appStateSelectors from '@/state/app/app-state.selectors';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    ReactiveFormsModule,

    TimerComponent,
    BidHistoryComponent,

    WalletAddressDirective,

    WeiToEthPipe
  ],
  selector: 'app-auction',
  templateUrl: './auction.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./auction.component.scss']
})

export class AuctionComponent {

  zeroAddr = zeroAddress;

  item = input.required<MarketItem>();
  item$ = toObservable(this.item);

  collection = input<Collection | undefined>();
  collection$ = toObservable(this.collection);

  navButtons = input<boolean>(false);
  nextClicked = output<void>();
  prevClicked = output<void>();

  itemWithAuction$ = combineLatest([this.item$, this.collection$]).pipe(
    filter(([item]) => !!item?.auction || !!item?.isAuctioned),
    map(([item, collection]) => {
      const hasCollection = !!item.collection;
      if (hasCollection) return item;
      return { ...item, collection };
    }),
    switchMap((item) => this.web3Svc.watchAuctionByPrevOwnerAndHashId({
      prevOwner: item!.prevOwner!,
      hashId: item!.hashId
    }).pipe(
      map((auction): MarketItem | null => ({ ...item, auction })),
    )),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  // Follows the auction read from the contract: the item page's item doesn't carry its auction
  auctionBids$ = this.itemWithAuction$.pipe(
    map((item) => item?.auction?.auctionId),
    distinctUntilChanged(),
    switchMap((auctionId) => auctionId ? this.dataSvc.watchAuctionBids(auctionId) : of([])),
  );

  name$ = this.item$.pipe(
    map((item: MarketItem) => item.attributes?.filter(attribute => attribute.k === 'Name')[0]?.v),
  );

  bidValue = new FormControl<number | null>(null);

  auctionComplete = signal(false);
  /** Why the last bid wasn't sent, shown under the bid form */
  bidError = signal<string | null>(null);

  walletAddress$ = this.store.select(appStateSelectors.selectWalletAddress);

  constructor(
    private store: Store<GlobalState>,
    public web3Svc: Web3Service,
    public dataSvc: DataService,
    public utilSvc: UtilService,
  ) {}

  /** The lowest bid the contract will accept, in ETH, for the bid box */
  minimumBidEth(auction: Auction): string {
    return formatEther(getMinimumBid(auction));
  }

  /** Whether `address` has the highest bid, so a new bid from it tops that bid up */
  isTopBidder(auction: Auction, address: string | null | undefined): boolean {
    return !!address && BigInt(auction.amount || 0) > BigInt(0)
      && address.toLowerCase() === auction.bidder?.toLowerCase();
  }

  /** For the highest bidder: what a bid of the amount typed in would add to their current bid, in ETH */
  topUpEth(auction: Auction): string | null {
    const value = this.bidValue.value;
    if (!value || value <= 0) return null;
    try {
      const difference = this.web3Svc.ethToWei(value) - BigInt(auction.amount);
      return difference > BigInt(0) ? formatEther(difference) : null;
    } catch {
      return null;
    }
  }

  hasReserve(auction: Auction): boolean {
    return BigInt(auction.reservePrice || 0) > BigInt(0);
  }

  /**
   * Checks a bid against the contract's rules, so the wallet isn't asked to send one that would
   * fail. Returns why it would fail, or null.
   */
  private checkBid(auction: Auction, bidValue: number | null, address: string | null | undefined): string | null {
    if (!address) return 'Connect a wallet to bid';
    if (auction.settled || this.auctionComplete()) return 'This auction has ended';
    if (address.toLowerCase() === auction.prevOwner?.toLowerCase()) return 'You can\'t bid on your own auction';
    if (!bidValue || bidValue <= 0) return 'Enter a bid';

    let wei: bigint;
    try {
      wei = this.web3Svc.ethToWei(bidValue); // the same conversion createBid sends
    } catch {
      return 'Enter a valid amount';
    }

    const minimum = getMinimumBid(auction);
    if (wei < minimum) return `The lowest bid is ${formatEther(minimum)} ETH`;
    return null;
  }

  async submitBid(auction: Auction): Promise<void> {
    // Get the item
    const item = this.item();
    if (!item) throw new Error('MarketItem not found');

    // Get the bid value
    const bidValue: number | null = this.bidValue.value;
    const address = await firstValueFrom(this.walletAddress$);

    const problem = this.checkBid(auction, bidValue, address);
    this.bidError.set(problem);
    if (problem || !bidValue) return;

    // Create the notification
    let notification: Notification = {
      id: this.utilSvc.createIdFromString('createBid' + item.hashId),
      timestamp: Date.now(),
      slug: item.slug,
      type: 'wallet',
      function: 'createBid',
      hashId: item.hashId,
      tokenId: item.tokenId,
      value: bidValue,
    };

    // Dispatch the notification
    this.store.dispatch(upsertNotification({ notification }));

    try {
      // Get the current active auction
      // const currentAuction = await this.web3Svc.getAuctionByPrevOwnerAndHashId({
      //   prevOwner: item.prevOwner!,
      //   hashId: item.hashId
      // });

      // Send the tx: the highest bidder raising their own bid only sends the difference
      const bidWei = this.web3Svc.ethToWei(bidValue);
      const sendWei = this.isTopBidder(auction, address) ? bidWei - BigInt(auction.amount) : bidWei;
      const hash = await this.web3Svc.createBid(sendWei, item.hashId, auction.prevOwner!);
      if (!hash) throw new Error('Transaction failed');

      // Reset the bid value
      this.resetBid();

      // Update the notification
      notification = {
        ...notification,
        type: 'pending',
        hash,
      };

      // Dispatch the notification
      this.store.dispatch(upsertNotification({ notification }));

      // Poll the receipt
      const receipt = await this.web3Svc.pollReceipt(hash!);

      // Update the notification
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };

    } catch (err) {
      console.log(err);

      // Update the notification
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
    } finally {
      // Dispatch the notification
      this.store.dispatch(upsertNotification({ notification }));
    }
  }

  async settleAuction(auction: Auction): Promise<void> {
    const item = this.item();
    if (!item) throw new Error('MarketItem not found');
    if (auction.settled) return;

    // Create the notification
    let notification: Notification = {
      id: this.utilSvc.createIdFromString('settleAuction' + item.hashId),
      timestamp: Date.now(),
      slug: item.slug,
      type: 'wallet',
      function: 'settleAuction',
      hashId: item.hashId,
      tokenId: item.tokenId,
    };

    // Dispatch the notification
    this.store.dispatch(upsertNotification({ notification }));

    try {
      // Get the current active auction
      // const currentAuction = await this.web3Svc.getAuctionByPrevOwnerAndHashId({
      //   prevOwner: item.prevOwner!,
      //   hashId: item.hashId
      // });

      // Send the tx
      const hash = await this.web3Svc.settleAuction(item.hashId, auction.prevOwner!);
      if (!hash) throw new Error('Transaction failed');

      // Reset the bid value
      this.resetBid();

      // Update the notification
      notification = {
        ...notification,
        type: 'pending',
        hash,
      };

      // Dispatch the notification
      this.store.dispatch(upsertNotification({ notification }));

      // Poll the receipt
      const receipt = await this.web3Svc.pollReceipt(hash!);

      // Update the notification
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };

    } catch (err) {
      console.log(err);

      // Update the notification
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
    } finally {
      // Dispatch the notification
      this.store.dispatch(upsertNotification({ notification }));
    }
  }

  resetBid(): void {
    this.bidValue.reset();
    this.bidError.set(null);
  }

  handleTimeLeft(timeLeft: any): void {
    this.auctionComplete.set(timeLeft.left <= 0);
  }

  nextAuction(): void {
    this.nextClicked.emit();
  }

  prevAuction(): void {
    this.prevClicked.emit();
  }
}
