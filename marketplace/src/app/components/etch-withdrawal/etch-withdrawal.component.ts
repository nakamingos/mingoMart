import { Component, signal, computed, ChangeDetectionStrategy } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';

import { Store } from '@ngrx/store';
import { catchError, distinctUntilChanged, EMPTY, expand, forkJoin, from, map, Observable, of, reduce, switchMap, tap } from 'rxjs';

import { GlobalState } from '@/models/global-state';
import { Web3Service } from '@/services/web3.service';
import { ExternalEscrowVenue, getExternalEscrowByVenue } from '@/constants/escrow-venues';
import { getEventVenueLabel } from '@/constants/event-venues';
import { txErrorMessage } from '@/utils/tx-error-message';

import { selectWalletAddress } from '@/state/app/app-state.selectors';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

interface EthscriptionsApiPage {
  result?: { transaction_hash: string }[];
  pagination?: { page_key: string | null; has_more: boolean };
}

interface ClosedVenue {
  venue: ExternalEscrowVenue;
  /** Items per transaction */
  batchSize: number;
}

interface VenueItems {
  venue: ExternalEscrowVenue;
  label: string;
  batchSize: number;
  ids: string[];
}

/**
 * Markets that stopped trading but whose contracts still hold deposits.
 * Etch: about 4,500 gas an item, so a full batch is under 0.5M gas.
 * ethscriptions.com: its contract only withdraws one item per transaction.
 */
const CLOSED_VENUES: ClosedVenue[] = [
  { venue: 'etch-market', batchSize: 100 },
  { venue: 'ethscriptions-market', batchSize: 1 },
];

/** A dismissed banner stays hidden this long for that wallet */
const DISMISS_MS = 60 * 60 * 1000;
const DISMISS_KEY = 'etch-withdrawal-dismissed:';

/**
 * Finds everything the connected wallet left at markets that have closed (Etch, ethscriptions.com),
 * in any collection (Mingo Mart's own data only covers the collections it lists), and withdraws it
 * all.
 *
 * The list comes from api.ethscriptions.com, filtered on previous_owner = this wallet, and every
 * withdrawal is sent from that same wallet. Etch's contract doesn't check who is withdrawing (it
 * always succeeds, and indexers only honour it from the item's previous owner); ethscriptions.com's
 * checks its own deposit record, so items it has no record of are left out.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.Eager,
  standalone: true,
  imports: [WalletAddressDirective],
  selector: 'app-etch-withdrawal',
  templateUrl: './etch-withdrawal.component.html',
  styleUrl: './etch-withdrawal.component.scss'
})
export class EtchWithdrawalComponent {

  private readonly venues = CLOSED_VENUES.filter(({ venue }) => getExternalEscrowByVenue(venue)); // mainnet only

  /** The wallet the lists below belong to */
  address = signal<string | null>(null);
  escrowed = signal<VenueItems[]>([]);
  dismissed = signal(false);

  transactionPending = signal(false);
  transactionError = signal<string | null>(null);
  transactionComplete = signal(false);
  transactionHash = signal<string | null>(null);
  /** Which transaction of how many, when the items need more than one */
  progress = signal<{ current: number; total: number } | null>(null);

  /** Only the venues still holding something */
  heldAt = computed(() => this.escrowed().filter((v) => v.ids.length));
  itemCount = computed(() => this.heldAt().reduce((n, v) => n + v.ids.length, 0));
  transactionCount = computed(() => this.heldAt().reduce((n, v) => n + Math.ceil(v.ids.length / v.batchSize), 0));
  venueNames = computed(() => this.heldAt().map((v) => v.label).join(' and '));
  /** e.g. "3 at Etch, 2 at Ethscriptions.com" */
  breakdown = computed(() => this.heldAt().map((v) => `${v.ids.length} at ${v.label}`).join(', '));
  visible = computed(() => !this.dismissed() && (this.itemCount() > 0 || this.transactionComplete()));

  constructor(
    private store: Store<GlobalState>,
    private http: HttpClient,
    private web3Svc: Web3Service
  ) {
    if (!this.venues.length) return;

    this.store.select(selectWalletAddress).pipe(
      map((address) => address?.toLowerCase() || null),
      distinctUntilChanged(),
      tap((address) => {
        this.address.set(address);
        this.escrowed.set([]);
        this.dismissed.set(!!address && this.isDismissed(address));
        this.transactionError.set(null);
        this.transactionComplete.set(false);
        this.transactionHash.set(null);
        this.progress.set(null);
      }),
      switchMap((address) => address && !this.dismissed()
        ? forkJoin(this.venues.map((venue) => this.getVenueItems(venue, address)))
        : of([])),
    ).subscribe((items) => this.escrowed.set(items));
  }

  /** What `address` can withdraw from one venue; nothing if the lookup fails */
  getVenueItems({ venue, batchSize }: ClosedVenue, address: string): Observable<VenueItems> {
    const label = getEventVenueLabel(venue) ?? venue;
    const none: VenueItems = { venue, label, batchSize, ids: [] };

    return from(this.web3Svc.isVenueWithdrawEnabled(venue)).pipe(
      switchMap((enabled) => enabled ? this.getDepositedIds(venue, address) : of([])),
      switchMap((ids) => this.web3Svc.filterVenueDepositsOnRecord(venue, address, ids)),
      map((ids) => ({ ...none, ids })),
      catchError((err) => {
        console.error(err);
        return of(none);
      })
    );
  }

  /** Every ethscription `venue` holds that `address` deposited, from api.ethscriptions.com */
  getDepositedIds(venue: ExternalEscrowVenue, address: string): Observable<string[]> {
    const url = 'https://api.ethscriptions.com/v2/ethscriptions';
    const params = new HttpParams()
      .set('current_owner', getExternalEscrowByVenue(venue)!.address)
      .set('previous_owner', address)
      .set('max_results', '100');
    const fetchPage = (pageKey?: string) =>
      this.http.get<EthscriptionsApiPage>(url, { params: pageKey ? params.set('page_key', pageKey) : params });

    return fetchPage().pipe(
      expand((res) => res.pagination?.has_more && res.pagination.page_key ? fetchPage(res.pagination.page_key) : EMPTY),
      reduce((ids, res) => [...ids, ...(res.result ?? []).map((e) => e.transaction_hash.toLowerCase())], [] as string[]),
      map((ids) => [...new Set(ids)]),
    );
  }

  async withdraw() {
    const address = this.address();
    if (!address || !this.itemCount() || this.transactionPending()) return;

    this.transactionPending.set(true);
    this.transactionError.set(null);
    this.transactionComplete.set(false);
    this.transactionHash.set(null);

    const batches = this.heldAt().flatMap(({ venue, batchSize, ids }) =>
      Array.from({ length: Math.ceil(ids.length / batchSize) }, (_, i) => ({
        venue,
        ids: ids.slice(i * batchSize, (i + 1) * batchSize),
      }))
    );

    try {
      for (const [i, { venue, ids }] of batches.entries()) {
        // Sent from any other wallet, a withdrawal fails or does nothing
        if (this.web3Svc.getCurrentAddress()?.toLowerCase() !== address) {
          throw new Error('Your wallet changed. Switch back to the wallet that deposited these items.');
        }
        this.progress.set(batches.length > 1 ? { current: i + 1, total: batches.length } : null);

        const hash = await this.web3Svc.withdrawFromVenue(venue, ids);
        if (!hash) throw new Error('Transaction failed');
        this.transactionHash.set(hash);

        const receipt = await this.web3Svc.pollReceipt(hash);
        if (receipt.status !== 'success') throw new Error('The transaction failed on-chain');

        const withdrawn = new Set(ids);
        this.escrowed.update((current) => current.map((v) =>
          v.venue === venue ? { ...v, ids: v.ids.filter((id) => !withdrawn.has(id)) } : v
        ));
      }
      this.transactionComplete.set(true);
    } catch (err: any) {
      console.error(err);
      this.transactionError.set(txErrorMessage(err));
    } finally {
      this.transactionPending.set(false);
      this.progress.set(null);
    }
  }

  close() {
    const address = this.address();
    if (address && !this.transactionComplete()) {
      localStorage.setItem(DISMISS_KEY + address, String(Date.now()));
    }
    this.dismissed.set(true);
  }

  private isDismissed(address: string): boolean {
    const at = Number(localStorage.getItem(DISMISS_KEY + address));
    return !!at && Date.now() - at < DISMISS_MS;
  }
}
