import { Pipe, PipeTransform } from '@angular/core';

import { AddressLabelService } from '@/services/address-label.service';

/** An address as people should read it: a market's or vault's name, ENS name, or 0x123...12345 */
@Pipe({
  name: 'address',
  standalone: true
})
export class AddressPipe implements PipeTransform {

  constructor(
    private addressLabelSvc: AddressLabelService
  ) {}

  transform(address: string, ens: boolean = true): Promise<string | null> {
    if (!address) return Promise.resolve(null);
    return this.addressLabelSvc.getDisplayName(address, ens);
  }
}
