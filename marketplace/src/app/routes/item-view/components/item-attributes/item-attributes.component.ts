import { Component, computed, input, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';

import { MarketItem } from '@/models/db';
import { Collection } from '@/models/data.state';

import { TraitRarityPipe } from '@/pipes/trait-rarity.pipe';
import { IsNumberPipe } from '@/pipes/is-number.pipe';
import { QueryParamsPipe } from '@/pipes/query-params.pipe';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,

    TraitRarityPipe,
    IsNumberPipe,
    QueryParamsPipe
  ],
  selector: 'app-item-attributes',
  templateUrl: './item-attributes.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./item-attributes.component.scss']
})
export class ItemAttributesComponent {

  item = input.required<MarketItem>();
  collection = input<Collection | null | undefined>(undefined);
  attributes = computed(() => {
    // console.log(this.item().attributes);
    // filter out attributes that are in ignoredTraitFilters
    return this.item().attributes?.filter(item => !this.collection()?.ignoredTraitFilters?.includes(item.k));
    // return this.item().attributes;
  });

}
