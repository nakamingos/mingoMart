import { ChangeDetectionStrategy, Component, effect, input, signal } from '@angular/core';

import { EventVenue } from '@/models/global-state';
import { AddressLabelService } from '@/services/address-label.service';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';

/**
 * The logo of the market or vault `address` belongs to (see AddressLabelService), so those stand
 * out from people's addresses and ENS names. Nothing for anyone else's address.
 */
@Component({
  selector: 'app-address-venue-logo',
  standalone: true,
  imports: [VenueLogoComponent],
  template: `
    @if (venue(); as venue) {
      <app-venue-logo [venue]="venue" [withMingoMart]="true" />
    }
  `,
  styles: `
    :host { display: contents; }
    /* Sized to the text around it: a table cell, a sentence or the footer */
    app-venue-logo {
      display: inline-block;
      width: 1.1em;
      height: 1.1em;
      margin-left: .5em;
      vertical-align: -.15em;
    }
  `,
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class AddressVenueLogoComponent {

  address = input<string | null>(null);

  venue = signal<EventVenue | null>(null);

  constructor(private addressLabelSvc: AddressLabelService) {
    effect(() => {
      const address = this.address();
      this.venue.set(null);
      if (!address) return;
      this.addressLabelSvc.getVenue(address).then((venue) => {
        if (this.address() === address) this.venue.set(venue);
      });
    });
  }
}
