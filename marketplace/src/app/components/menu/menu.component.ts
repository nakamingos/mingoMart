import { Component, ElementRef, signal, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { WaIntersectionObserver } from '@ng-web-apis/intersection-observer';

import { MarketItem } from '@/models/db';
import { GlobalState, Notification } from '@/models/global-state';

import { Web3Service } from '@/services/web3.service';

import { ExternalEscrowVenue, externalEscrows } from '@/constants/escrow-venues';
import { getEventVenueLabel } from '@/constants/event-venues';

import { MarketItemGridComponent } from '@/components/market-item-grid/market-item-grid.component';
import { NotificationComponent } from '@/components/notifications/notification/notification.component';
import { LeaderboardComponent } from '@/components/leaderboard/leaderboard.component';
import { CollectionsComponent } from '@/components/collections/collections.component';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import * as appStateActions from '@/state/app/app-state.actions';
import { upsertNotification } from '@/state/notification/notification.actions';
import * as dataStateActions from '@/state/data/data-state.actions';

import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as notificationSelectors from '@/state/notification/notification.selectors';
import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as marketStateSelectors from '@/state/market/market-state.selectors';

import { FormatCashPipe } from '@/pipes/format-cash.pipe';

import { BehaviorSubject, combineLatest, from, map, of, switchMap, tap } from 'rxjs';

import { createTimeline, cubicBezier, Timeline } from 'animejs';

import { environment } from '@environments/environment';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    WaIntersectionObserver,
    RouterModule,

    MarketItemGridComponent,
    NotificationComponent,
    LeaderboardComponent,
    CollectionsComponent,
    FormatCashPipe,

    WalletAddressDirective
  ],
  host: {
    style: 'transform: translateX(100%);',
  },
  selector: 'app-menu',
  templateUrl: './menu.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./menu.component.scss']
})
export class MenuComponent {

  @ViewChild('menuMain') menuMain!: ElementRef;
  @ViewChild('menuLeaderboard') menuLeaderboard!: ElementRef;
  @ViewChild('menuCurated') menuCurated!: ElementRef;

  address$ = this.store.select(appStateSelectors.selectWalletAddress);
  menuActive$ = this.store.select(appStateSelectors.selectMenuActive).pipe(
    tap((active) => {
      active && this.store.dispatch(dataStateActions.fetchLeaderboard());
      !active && this.store.dispatch(appStateActions.setActiveMenuNav({ activeMenuNav: 'main' }));
    }),
  );
  activeMenuNav$ = this.store.select(appStateSelectors.selectActiveMenuNav);
  activeCollection$ = this.store.select(dataStateSelectors.selectActiveCollection);

  listedMarketItems$ = this.store.select(marketStateSelectors.selectOwned).pipe(
    tap((owned: MarketItem[] | null) => this.createOwnedStats(owned)),
    map((owned) => owned?.filter((item: MarketItem) => !!item.listing)),
  );

  // userOpenBids$ = this.store.select(dataStateSelectors.selectUserOpenBids).pipe(
  //   tap((bids: MarketItem[] | null) => this.createBidStats(bids))
  // );

  notifications$ = this.store.select(notificationSelectors.selectNotifications).pipe(
    map((txns: Notification[]) => [...txns].sort((a, b) => b.timestamp - a.timestamp))
  );

  isMobile$ = this.store.select(appStateSelectors.selectIsMobile);
  hasWithdrawal$ = this.store.select(appStateSelectors.selectHasWithdrawal);

  /** EIP-7702 smart accounts can't send Ethscriptions reliably: a standing note above the wallet's buttons */
  isSmartAccount$ = this.address$.pipe(
    switchMap((address) => address ? from(this.web3Svc.isSmartAccount(address)) : of(false)),
  );

  venueLabel = getEventVenueLabel;

  /** Other markets where the wallet has unclaimed sale proceeds, in ETH. */
  private refreshVenueProceeds$ = new BehaviorSubject<void>(undefined);
  venueProceeds$ = combineLatest([this.address$, this.refreshVenueProceeds$]).pipe(
    switchMap(([address]) => address ? from(this.getVenueProceeds(address)) : of([])),
  );

  leaderboard$ = this.store.select(dataStateSelectors.selectLeaderboard);

  stats: any = {
    owned: 0,
    escrowed: 0,
    listed: 0,
  };

  menuTimeline!: Timeline;
  menuSeen = signal(false);

  isStandaloneMarket = environment.standalone;

  constructor(
    private store: Store<GlobalState>,
    private web3Svc: Web3Service,
    private el: ElementRef,
  ) {
    this.menuActive$.pipe(
      switchMap((active) => {
        return this.activeMenuNav$.pipe(
          switchMap((menuNav) => {
            if (active) this.menuSeen.set(active);

            const timeline = createTimeline({
              defaults: { ease: cubicBezier(0.85, 0, 0.30, 1.01), duration: 400 },
            });
            this.menuTimeline = timeline;

            // The views may not exist yet, which animejs accepts as an empty target list
            timeline.add(this.el?.nativeElement ?? [], {
              translateX: active ? '0%' : '100%',
            });
            const panels = [
              { name: 'main', panel: this.menuMain },
              { name: 'leaderboard', panel: this.menuLeaderboard },
              { name: 'curated', panel: this.menuCurated },
            ];
            panels.forEach(({ name, panel }) => timeline.add(panel?.nativeElement ?? [], {
              opacity: menuNav === name ? 1 : 0,
              translateX: menuNav === name ? '0%' : '100%',
            }, '-=400'));

            return from(new Promise<void>((resolve) => timeline.then(() => resolve())));
          })
        );
      }),
    ).subscribe();
  }

  async disconnect(): Promise<void> {
    await this.web3Svc.disconnectWeb3();
    this.store.dispatch(appStateActions.setMenuActive({ menuActive: false }));
  }

  async withdraw(): Promise<void> {
    await this.web3Svc.withdraw();
    this.store.dispatch(appStateActions.checkHasWithdrawal());
  }

  private async getVenueProceeds(address: string): Promise<{ venue: ExternalEscrowVenue; eth: string }[]> {
    const proceeds = await Promise.all(
      externalEscrows
        .filter(({ canClaimProceeds }) => canClaimProceeds)
        .map(async ({ venue }) => ({ venue, wei: await this.web3Svc.getVenueProceeds(venue, address) }))
    );

    return proceeds
      .filter(({ wei }) => wei > BigInt(0))
      .map(({ venue, wei }) => ({ venue, eth: this.web3Svc.weiToEth(wei) }));
  }

  /** Claims the wallet's unclaimed sale proceeds from another market. */
  async claimVenueProceeds(venue: ExternalEscrowVenue): Promise<void> {
    let notification: Notification = {
      id: `claimVenueProceeds-${venue}-${Date.now()}`,
      timestamp: Date.now(),
      type: 'wallet',
      function: 'claimVenueProceeds',
      venue,
    };
    this.store.dispatch(upsertNotification({ notification }));

    try {
      const hash = await this.web3Svc.claimVenueProceeds(venue);
      if (!hash) throw new Error('Could not process transaction');
      notification = { ...notification, type: 'pending', hash };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash);
      notification = { ...notification, type: 'complete', hash: receipt.transactionHash };
      this.store.dispatch(upsertNotification({ notification }));
    } catch (err) {
      console.log(err);
      notification = { ...notification, type: 'error', detail: err };
      this.store.dispatch(upsertNotification({ notification }));
    } finally {
      this.refreshVenueProceeds$.next();
    }
  }

  createOwnedStats(owned: MarketItem[] | null) {
    if (!owned) return;

    // Get all the attributes
    const allTraits = owned?.map((item: MarketItem) => item.attributes);
    const traits = allTraits?.reduce((acc: any, val: any) => acc.concat(val), []);

    // Count the occurrences of each attribute
    const traitCounts = traits?.reduce((acc: {[key: string]: number}, trait: {k: string, v: string}) => {
      if (!trait) return acc;
      const key = `${trait.k}:${trait.v}`; // creates a unique key from the k:v pair
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {});

    const males = traitCounts?.['Sex:Male'] || 0;
    const females = traitCounts?.['Sex:Female'] || 0;

    // Remove the counts for "Male" and "Female" to get rare traits excluding "Sex"
    delete traitCounts?.['Sex:Male'];
    delete traitCounts?.['Sex:Female'];

    // Convert the frequency object to a sorted array of [key, count] pairs
    const sortedTraits = traitCounts ? Object.entries(traitCounts).sort((a: any, b: any) => a[1] - b[1]) : []; // Note: We sort in ascending order now to get the rarest

    // Get the top 3 most rare traits
    const top3RarestTraits = sortedTraits.slice(0, 3);

    // console.log(top3RarestTraits);

    const escrowed = owned?.filter((item: MarketItem) => item.isEscrowed)?.length;
    const listed = owned?.filter((item: MarketItem) => item.listing)?.length;

    this.stats = {
      ...this.stats,
      owned: owned?.length,
      escrowed,
      listed,
    };
  }

  createBidStats(bids: MarketItem[] | null) {
    if (!bids) return;

    const totalBidValue = bids.reduce((acc, item) => {
      const val = this.web3Svc.weiToEth(item.bid?.value) || '0';
      return acc + Number(val);
    }, 0);

    this.stats = {
      ...this.stats,
      bids: bids?.length,
      bidsValue: totalBidValue,
    };
  }

  navigateMenu(activeMenuNav: GlobalState['appState']['activeMenuNav']): void {
    this.store.dispatch(appStateActions.setActiveMenuNav({ activeMenuNav }));
  }
}
