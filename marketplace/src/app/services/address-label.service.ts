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

  /** Known contracts' names, by lowercase address */
  private readonly fixed = new Map<string, string>();
  /** Known contracts' venues, by lowercase address */
  private readonly fixedVenues = new Map<string, EventVenue>();
  /** Vault lookups (e.g. Emblem's), cached for the session */
  private readonly vaults = new Map<string, Promise<EventVenue | null>>();
  private queue = new Map<string, (venue: EventVenue | null) => void>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private dataSvc: DataService,
    private web3Svc: Web3Service,
  ) {
    const add = (address: string | undefined, venue: EventVenue) => {
      const key = address?.toLowerCase();
      if (!key || !ADDRESS_RE.test(key) || /^0x0{40}$/.test(key)) return;
      this.fixed.set(key, getEventVenueLabel(venue)!);
      this.fixedVenues.set(key, venue);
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
    const fixed = address && this.getFixedLabel(address);
    if (fixed) return fixed;
    return getEventVenueLabel(await this.getVenue(address));
  }

  /** The market or wrapper `address` belongs to, if it's one of their contracts or vaults */
  async getVenue(address: string): Promise<EventVenue | null> {
    const key = address?.toLowerCase();
    if (!key || !ADDRESS_RE.test(key)) return null;
    if (this.fixed.has(key)) return this.fixedVenues.get(key) ?? null;

    let venue = this.vaults.get(key);
    if (!venue) {
      venue = new Promise<EventVenue | null>((resolve) => this.queue.set(key, resolve));
      this.vaults.set(key, venue);
      this.scheduleFlush();
    }
    return venue;
  }

  /**
   * What to show for `address`: its name if it isn't a person's wallet (unless `labels` is off),
   * otherwise its ENS name (when `ens`), otherwise the short form 0x123…12345.
   */
  async getDisplayName(address: string, ens = true, labels = true): Promise<string> {
    const short = address.slice(0, 5) + '...' + address.slice(-5);
    if (!ADDRESS_RE.test(address.toLowerCase())) return short; // e.g. a transaction hash
    const [label, ensName] = await Promise.all([
      labels ? this.getLabel(address) : Promise.resolve(null),
      ens && !(labels && this.getFixedLabel(address)) ? this.web3Svc.getEnsFromAddress(address) : Promise.resolve(null),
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
      for (const [address, resolve] of batch) resolve(vaults.get(address) ?? null);
    } catch (error) {
      console.warn('Vault address lookup failed', error);
      for (const [address, resolve] of batch) {
        this.vaults.delete(address); // try again next time
        resolve(null);
      }
    }
  }
}
