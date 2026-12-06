import { Injectable } from '@angular/core';

import { environment } from '@environments/environment';
import { EventVenue } from '@/models/global-state';
import { externalEscrows } from '@/constants/escrow-venues';
import { getEventVenueLabel } from '@/constants/event-venues';

import { DataService } from '@/services/data.service';
import { Web3Service } from '@/services/web3.service';

const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
/** Lookups made within this long of each other go to the database together */
const BATCH_DELAY_MS = 30;
const BATCH_SIZE = 100;

/**
 * Names for addresses that aren't people: markets' escrow contracts (Mingo Mart's own included)
 * and Emblem vaults (each wrapped item has its own vault address). ENS doesn't name them, so
 * without this the site would show a bare 0x… wherever one owns or receives an item.
 */
@Injectable({
  providedIn: 'root'
})
export class AddressLabelService {

  /** Known contracts, by lowercase address */
  private readonly fixed = new Map<string, string>();
  /** Emblem vault lookups, cached for the session */
  private readonly vaults = new Map<string, Promise<string | null>>();
  private queue = new Map<string, (label: string | null) => void>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private dataSvc: DataService,
    private web3Svc: Web3Service,
  ) {
    const add = (address: string | undefined, venue: EventVenue) => {
      const key = address?.toLowerCase();
      if (key && ADDRESS_RE.test(key) && !/^0x0{40}$/.test(key)) this.fixed.set(key, getEventVenueLabel(venue)!);
    };
    for (const escrow of externalEscrows) add(escrow.address, escrow.venue);
    add(environment.marketAddress, 'mingomart-market');
    add(environment.auctionHouseAddress, 'mingomart-auction');
    if (environment.agent?.address) this.fixed.set(environment.agent.address.toLowerCase(), environment.agent.name);
  }

  /** The name for a known contract, straight away (no lookup) */
  getFixedLabel(address: string): string | null {
    return this.fixed.get(address.toLowerCase()) ?? null;
  }

  /** The name for `address` if it isn't a person's wallet: a known contract or an Emblem vault */
  async getLabel(address: string): Promise<string | null> {
    const key = address?.toLowerCase();
    if (!key || !ADDRESS_RE.test(key)) return null;
    const fixed = this.fixed.get(key);
    if (fixed) return fixed;

    let label = this.vaults.get(key);
    if (!label) {
      label = new Promise<string | null>((resolve) => this.queue.set(key, resolve));
      this.vaults.set(key, label);
      this.scheduleFlush();
    }
    return label;
  }

  /**
   * What to show for `address`: its name if it isn't a person's wallet, otherwise its ENS name
   * (when `ens`), otherwise the short form 0x123…12345.
   */
  async getDisplayName(address: string, ens = true): Promise<string> {
    const short = address.slice(0, 5) + '...' + address.slice(-5);
    if (!ADDRESS_RE.test(address.toLowerCase())) return short; // e.g. a transaction hash
    const [label, ensName] = await Promise.all([
      this.getLabel(address),
      ens && !this.getFixedLabel(address) ? this.web3Svc.getEnsFromAddress(address) : Promise.resolve(null),
    ]);
    return label || ensName || short;
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), BATCH_DELAY_MS);
  }

  private async flush() {
    this.flushTimer = null;
    const batch = [...this.queue.entries()].slice(0, BATCH_SIZE);
    for (const [address] of batch) this.queue.delete(address);
    if (this.queue.size) this.scheduleFlush();

    try {
      const vaults = await this.dataSvc.fetchVaultVenues(batch.map(([address]) => address));
      for (const [address, resolve] of batch) {
        const venue = vaults.get(address);
        resolve(venue ? getEventVenueLabel(venue) : null);
      }
    } catch (error) {
      console.warn('Vault address lookup failed', error);
      for (const [address, resolve] of batch) {
        this.vaults.delete(address); // try again next time
        resolve(null);
      }
    }
  }
}
