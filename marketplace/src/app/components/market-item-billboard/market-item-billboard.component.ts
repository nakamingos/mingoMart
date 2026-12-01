import { Component, effect, input, signal, untracked, ChangeDetectionStrategy } from '@angular/core';

import { RouterModule } from '@angular/router';

import { LazyImageModule } from '@/modules/lazy-image.module';

import { MarketItem } from '@/models/db';
import { DecodedData } from '@/models/ethscriptions';

import { EthscriptionService } from '@/services/ethscription.service';

@Component({
  selector: 'app-market-item-billboard',
  standalone: true,
  imports: [
    LazyImageModule,
    RouterModule
],
  templateUrl: './market-item-billboard.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-item-billboard.component.scss']
})
export class MarketItemBillboardComponent {

  marketItem = input.required<MarketItem | null>();
  contentData = signal<DecodedData | null>(null);

  constructor(
    private ethscriptionSvc: EthscriptionService
  ) {
    effect(() => {
      const marketItem = this.marketItem();
      if (!marketItem) return;

      untracked(async () => {
        const data = await this.ethscriptionSvc.fetchImage(marketItem, false);
        this.contentData.set(data);
      });
    });
  }
}
