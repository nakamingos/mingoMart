
import { Component, OnInit, ChangeDetectionStrategy } from '@angular/core';

import { environment } from '@environments/environment';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

@Component({
  standalone: true,
  imports: [WalletAddressDirective],
  selector: 'app-footer',
  templateUrl: './footer.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./footer.component.scss']
})

export class FooterComponent implements OnInit {

  explorerUrl = environment.explorerUrl;

  version = __APP_VERSION__;
  marketAddress = environment.marketAddress;
  points = environment.pointsAddress;
  contributions = environment.donationsAddress;
  auctionHouseAddress = environment.auctionHouseAddress;
  layer1Bridge = environment.bridgeAddress;
  layer2Bridge = environment.bridgeAddressL2;
  layer2Market = environment.marketAddressL2;

  // layer2ExplorerUrl = magma.blockExplorers.default.url;

  constructor() { }

  ngOnInit(): void {
  }
}
