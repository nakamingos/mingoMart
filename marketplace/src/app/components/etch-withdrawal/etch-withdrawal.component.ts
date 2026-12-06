import { Component, signal, computed, ChangeDetectionStrategy } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';

import { Store } from '@ngrx/store';
import { catchError, distinctUntilChanged, EMPTY, expand, map, Observable, of, reduce, switchMap, tap } from 'rxjs';

import { GlobalState } from '@/models/global-state';
import { Web3Service } from '@/services/web3.service';
import { getExternalEscrowByVenue } from '@/constants/escrow-venues';
import { txErrorMessage } from '@/utils/tx-error-message';

import { selectWalletAddress } from '@/state/app/app-state.selectors';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

interface EthscriptionsApiPage {
  result?: { transaction_hash: string }[];
  pagination?: { page_key: string | null; has_more: boolean };
}

/** Items per transaction. About 4,500 gas an item on Etch, so a full batch is under 0.5M gas */
const BATCH_SIZE = 100;
/** A dismissed banner stays hidden this long for that wallet */
const DISMISS_MS = 60 * 60 * 1000;
const DISMISS_KEY = 'etch-withdrawal-dismissed:';

/**
 * Etch Market's site is gone but its contract still holds what people deposited. This finds
 * everything the connected wallet left there, in any collection (Mingo Mart's own data only
 * covers the collections it lists), and withdraws it all.
 *
 * Etch's contract doesn't check who is withdrawing: it always succeeds, and indexers only honour
 * the withdrawal when the sender really is the item's previous owner. So the list comes from
 * api.ethscriptions.com filtered on previous_owner = this wallet, and the withdrawal is only
 * sent from that same wallet.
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

  private readonly etch = getExternalEscrowByVenue('etch-market');

  /** The wallet the list below belongs to */
  address = signal<string | null>(null);
  escrowedIds = signal<string[]>([]);
  dismissed = signal(false);

  transactionPending = signal(false);
  transactionError = signal<string | null>(null);
  transactionComplete = signal(false);
  transactionHash = signal<string | null>(null);
  /** Which transaction of how many, when the items need more than one */
  progress = signal<{ current: number; total: number } | null>(null);

  transactionCount = computed(() => Math.ceil(this.escrowedIds().length / BATCH_SIZE));
  visible = computed(() => !this.dismissed() && (this.escrowedIds().length > 0 || this.transactionComplete()));

  constructor(
    private store: Store<GlobalState>,
    private http: HttpClient,
    private web3Svc: Web3Service
  ) {
    if (!this.etch) return; // Etch is mainnet only

    this.store.select(selectWalletAddress).pipe(
      map((address) => address?.toLowerCase() || null),
      distinctUntilChanged(),
      tap((address) => {
        this.address.set(address);
        this.escrowedIds.set([]);
        this.dismissed.set(!!address && this.isDismissed(address));
        this.transactionError.set(null);
        this.transactionComplete.set(false);
        this.transactionHash.set(null);
        this.progress.set(null);
      }),
      switchMap((address) => address && !this.dismissed() ? this.getEscrowedIds(address) : of([])),
    ).subscribe((ids) => this.escrowedIds.set(ids));
  }

  /** Every ethscription Etch holds that `address` deposited, from api.ethscriptions.com */
  getEscrowedIds(address: string): Observable<string[]> {
    const url = 'https://api.ethscriptions.com/v2/ethscriptions';
    const params = new HttpParams()
      .set('current_owner', this.etch!.address)
      .set('previous_owner', address)
      .set('max_results', '100');
    const fetchPage = (pageKey?: string) =>
      this.http.get<EthscriptionsApiPage>(url, { params: pageKey ? params.set('page_key', pageKey) : params });

    return fetchPage().pipe(
      expand((res) => res.pagination?.has_more && res.pagination.page_key ? fetchPage(res.pagination.page_key) : EMPTY),
      reduce((ids, res) => [...ids, ...(res.result ?? []).map((e) => e.transaction_hash.toLowerCase())], [] as string[]),
      map((ids) => [...new Set(ids)]),
      catchError((err) => {
        console.error(err);
        return of([]);
      })
    );
  }

  async withdraw() {
    const address = this.address();
    const ids = this.escrowedIds();
    if (!address || !ids.length || this.transactionPending()) return;

    this.transactionPending.set(true);
    this.transactionError.set(null);
    this.transactionComplete.set(false);
    this.transactionHash.set(null);

    const batches = Array.from({ length: Math.ceil(ids.length / BATCH_SIZE) }, (_, i) =>
      ids.slice(i * BATCH_SIZE, (i + 1) * BATCH_SIZE)
    );

    try {
      for (const [i, batch] of batches.entries()) {
        // A withdrawal from any other wallet costs gas and does nothing
        if (this.web3Svc.getCurrentAddress()?.toLowerCase() !== address) {
          throw new Error('Your wallet changed. Switch back to the wallet that deposited these items.');
        }
        this.progress.set(batches.length > 1 ? { current: i + 1, total: batches.length } : null);

        const hash = await this.web3Svc.withdrawFromVenue('etch-market', batch);
        if (!hash) throw new Error('Transaction failed');
        this.transactionHash.set(hash);

        const receipt = await this.web3Svc.pollReceipt(hash);
        if (receipt.status !== 'success') throw new Error('The transaction failed on-chain');

        const withdrawn = new Set(batch);
        this.escrowedIds.update((current) => current.filter((id) => !withdrawn.has(id)));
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
