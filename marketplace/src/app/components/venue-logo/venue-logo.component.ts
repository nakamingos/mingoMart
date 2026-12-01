import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { EventVenue } from '@/models/global-state';
import { getEventVenueLabel, getEventVenueLogo } from '@/constants/event-venues';

/**
 * A market's logo, with its name as the tooltip. Takes the same space, but stays empty, if there
 * isn't one.
 */
@Component({
  selector: 'app-venue-logo',
  standalone: true,
  template: '',
  host: {
    '[class.has-logo]': '!!logo()',
    '[style.background-image]': 'backgroundImage()',
    '[attr.role]': 'logo() ? "img" : null',
    '[attr.aria-label]': 'label()',
    '[attr.title]': 'label()',
  },
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./venue-logo.component.scss'],
})
export class VenueLogoComponent {

  venue = input<EventVenue | null>();

  logo = computed(() => getEventVenueLogo(this.venue()));
  label = computed(() => this.logo() ? getEventVenueLabel(this.venue()) : null);
  backgroundImage = computed(() => this.logo() ? `url("${this.logo()}")` : null);
}
