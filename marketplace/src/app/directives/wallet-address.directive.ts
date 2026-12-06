import { Directive, ElementRef, HostListener, input, effect, untracked, output } from '@angular/core';

import { AddressLabelService } from '@/services/address-label.service';

@Directive({
  standalone: true,
  selector: 'app-address'
})

export class WalletAddressDirective {

  address = input<string | null>(null);
  ens = input<boolean>(true);
  /** Show markets' and vaults' names (off where the real address or ENS name is wanted) */
  labels = input<boolean>(true);

  clicked = output<void>();

  constructor(
    private el: ElementRef,
    private addressLabelSvc: AddressLabelService,
  ) {
    effect(() => {
      const address = this.address();
      const ens = this.ens();
      const labels = this.labels();
      if (address) {
        untracked(() => this.setAddress(address, ens, labels));
      }
    });
  }

  @HostListener('click') onClick(): void {
    this.clicked.emit();
  }

  /**
   * Shows the short address at once, then a better name when there is one: a market's or vault's
   * name (see AddressLabelService), otherwise the ENS name. Also used for transaction hashes, which
   * just stay short.
   */
  async setAddress(address: string, ens: boolean, labels = true) {
    const el = this.el.nativeElement as HTMLElement;

    const fixed = labels ? this.addressLabelSvc.getFixedLabel(address) : null;
    if (fixed) {
      el.innerText = fixed;
      return;
    }

    el.innerText = address.slice(0, 5) + '...' + address.slice(-5);

    const name = await this.addressLabelSvc.getDisplayName(address, ens, labels);
    // The address may have changed while we waited
    if (this.address() === address) el.innerText = name;
  }

  async copyToClipboard(): Promise<void> {
    // if (!navigator.clipboard) return;
    // if (!this.address) return;
    // await navigator.clipboard.writeText(this.address);
  }

}
