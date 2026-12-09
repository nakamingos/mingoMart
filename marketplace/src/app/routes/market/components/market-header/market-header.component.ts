import { Component, computed, input, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, DecimalPipe, LowerCasePipe, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { combineLatest, from, map, of, switchMap, tap } from 'rxjs';
import { Store } from '@ngrx/store';

import { selectConfig, selectWalletAddress } from '@/state/app/app-state.selectors';
import { setCreateConversationWithAddress } from '@/state/chat/chat.actions';

import { GlobalState } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { Collection } from '@/models/data.state';
import { MarketItem } from '@/models/db';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';

import { ChatService } from '@/services/chat.service';
import { Web3Service } from '@/services/web3.service';

import { environment } from '@environments/environment';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    DecimalPipe,
    LowerCasePipe,
    NgTemplateOutlet,

    RouterModule,
    WalletAddressDirective,
    AddressVenueLogoComponent,
  ],
  selector: 'app-market-header',
  templateUrl: './market-header.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-header.component.scss']
})
export class MarketHeaderComponent {

  env = environment;

  marketTitles: { [key in MarketType]: string } = {
    all: 'All %collectionName%',
    listings: ' %collectionName% for Sale',
    owned: ' %collectionName% Owned',
    activity: 'Activity',
    auctions: 'Auctions',
    // user: 'Owned Inscriptions',
  };

  marketType = input.required<MarketType>();
  /** None on the wallet page (wallet/:address), which has every collection's items */
  collection = input<Collection | null>(null);
  marketItemData = input.required<{ data: MarketItem[]; total: number; }>();

  /** The wallet page: how many collections its items are from */
  collectionCount = computed(() => new Set(this.marketItemData().data.map((item) => item.slug)).size);

  config$ = this.store.select(selectConfig);
  walletAddress$ = this.store.select(selectWalletAddress).pipe(
    tap((address) => console.log('walletAddress$', address))
  );

  // ?address= on a collection's Owned page; the path on the wallet page, where it can be an ENS name
  routeParamAddress$ = combineLatest([this.route.paramMap, this.route.queryParams]).pipe(
    map(([params, queryParams]) => queryParams['address'] ?? params.get('address') ?? null),
    switchMap((address) => address ? from(this.web3Svc.resolveAddress(address)) : of(null)),
    map((address) => address ?? undefined),
  );

  isChattable$ = this.routeParamAddress$.pipe(
    switchMap((address) => address ? from(this.chatSvc.checkIfUserIsOnNetwork(address)) : of(false)),
  )

  constructor(
    private store: Store<GlobalState>,
    private route: ActivatedRoute,
    private chatSvc: ChatService,
    private web3Svc: Web3Service,
  ) {}

  /**
   * Initiates the creation of a chat conversation with a specific address
   * @param address - The wallet address to start a conversation with
   */
  async createConversation(address: string) {
    this.store.dispatch(setCreateConversationWithAddress({ address }));
  }
}
