import { Component, input, ChangeDetectionStrategy } from '@angular/core';


import { Collection } from '@/models/data.state';
import { normalizeDefaultBackground } from '@/constants/background-color';

@Component({
  standalone: true,
  imports: [],
  selector: 'app-collection-info',
  templateUrl: './collection-info.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./collection-info.component.scss']
})
export class CollectionInfoComponent {

  collection = input<Collection | null>();

  imageBackgroundColor(): string | null {
    return normalizeDefaultBackground(this.collection()?.defaultBackground);
  }

}
