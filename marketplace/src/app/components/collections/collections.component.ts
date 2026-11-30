import { Component, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';

import { Store } from '@ngrx/store';
import { GlobalState } from '@/models/global-state';

import { DataService } from '@/services/data.service';
import { SortOption } from '@/models/sorts.model';
import { normalizeDefaultBackground } from '@/constants/background-color';

import { MarketItemGridComponent } from '../market-item-grid/market-item-grid.component';
import { selectCollections } from '@/state/data/data-state.selectors';
import { filter, map } from 'rxjs';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    NgTemplateOutlet,
    RouterLink,

    MarketItemGridComponent
  ],
  selector: 'app-collections',
  templateUrl: './collections.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './collections.component.scss'
})
export class CollectionsComponent {

  collections$ = this.store.select(selectCollections).pipe(
    filter(collections => !!collections),
    map(collections => {
      // remove first item in array
      return collections.slice(1);
    })
  )

  SortOption = SortOption;

  imageBackgroundColor(collection: { defaultBackground?: string | null }): string | null {
    return normalizeDefaultBackground(collection.defaultBackground);
  }

  constructor(
    private dataSvc: DataService,
    private store: Store<GlobalState>
  ) {

  }

}
