import { Injectable, NgZone } from '@angular/core';

import { Store } from '@ngrx/store';

import { GlobalState } from '@/models/global-state';
import { Auction, MarketItem } from '@/models/db';
import { AuctionRequest, formatAuction, isValidAuction } from '@/models/auctions';

import { Observable, catchError, firstValueFrom, interval, from, of, tap, switchMap, merge, BehaviorSubject, shareReplay } from 'rxjs';

import { AppKit, createAppKit } from '@reown/appkit'
import { WagmiAdapter } from '@reown/appkit-adapter-wagmi'
import { AppKitNetwork, localhost, mainnet, sepolia } from '@reown/appkit/networks'

import { getBlockNumber, getCode, getEnsAddress, getEnsAvatar, getEnsName, getTransaction, getTransactionReceipt, multicall, readContract, simulateContract, watchBlockNumber, watchContractEvent } from 'viem/actions';
import { Client, TransactionReceipt, WatchBlockNumberReturnType, WatchContractEventReturnType, bytesToHex, decodeFunctionData, formatEther, isAddress, keccak256, numberToBytes, parseEther, stringToBytes, toHex, zeroAddress, http } from 'viem';

import { reconnect, Config, watchAccount, getPublicClient, getAccount, disconnect, getChainId, getWalletClient, GetWalletClientReturnType, GetAccountReturnType, signTypedData } from '@wagmi/core';

// L1
import { MingoMartMarketABI } from '@/abi/MingoMartMarket';
import { PointsABI } from '@/abi/Points';
import { auctionHouseL1 } from '@/abi/AuctionHouseL1';

// L2
import { EtherPhunksNftMarketABI } from '@/abi/EtherPhunksNftMarket';
import { EtherPhunksBridgeL2ABI } from '@/abi/EtherPhunksBridgeL2';
import {
  ExternalEscrow,
  ExternalEscrowVenue,
  etchMarketAbi,
  etherPhunksMarketAbi,
  ethscriptionsMarketAbi,
  flooredMarketAbi,
  venueProceedsAbi,
  getExternalEscrowByVenue,
} from '@/constants/escrow-venues';

import * as appStateActions from '@/state/app/app-state.actions';

import { selectIsBanned } from '@/state/app/app-state.selectors';

import { environment } from '@environments/environment';

/**
 * The wallet routed a transfer by calldata through its own contract, so Ethscriptions won't count
 * it (see Web3Service.ensureSentDirectly). `hash` is the transaction it sent.
 */
export class WalletRoutedTransactionError extends Error {
  constructor(readonly hash: `0x${string}`) {
    super(
      'Your wallet sent this through its own smart-account contract, so Ethscriptions won\'t count it ' +
      'and the item stays in your wallet. If MetaMask shows "Added protection", untick it and try again ' +
      'once the cooldown ends.'
    );
  }
}

const marketAddress = environment.marketAddress;
const marketAddressL2 = environment.marketAddressL2;
const pointsAddress = environment.pointsAddress;
const bridgeAddressL2 = environment.bridgeAddressL2;
const auctionHouseAddress = environment.auctionHouseAddress;

/** Set in this build's environment: not blank, not the zero address */
const isConfiguredAddress = (address: string) => !!address && !/^0x0{40}$/i.test(address);

const projectId = '75afbc114c2285cb55ce9619befb0ea9';
const appUrl = window.location.origin;

const metadata = {
  name: 'Mingo Mart 🦩',
  description: 'A decentralized marketplace for Nakamingos🦩 & Curated Ethscription Collections',
  url: appUrl,
  icons: [`${appUrl}/favicon.ico`]
};

const themeVariables = {
  '--w3m-font-family': 'Montserrat, sans-serif',
  '--w3m-accent': 'rgba(var(--highlight), 1)',
  '--w3m-z-index': 9999999999999,
  '--w3m-border-radius-master': '0',
};

@Injectable({
  providedIn: 'root'
})
export class Web3Service {

  /**
   * Blocks to wait after a transaction on an item before acting on it again. Matches the market's
   * ETHSCRIPTION_TRANSFER_COOLDOWN_BLOCKS: a deposit can't leave the market (withdraw or sale)
   * until 5 blocks after it was made.
   */
  minCooldown = 5;
  connectedState$!: Observable<GetAccountReturnType<Config>>;

  l1Client!: Client;
  l2Client!: Client;

  config!: Config;
  modal!: AppKit;
  wagmiAdapter!: WagmiAdapter;
  networks: [AppKitNetwork, ...AppKitNetwork[]] =
    environment.chainId === 1 ? [mainnet] : environment.chainId === localhost.id ? [localhost] : [sepolia];

  globalConfig$ = this.store.select(state => state.appState.config);

  constructor(
    private store: Store<GlobalState>,
    private ngZone: NgZone
  ) {

    this.wagmiAdapter = new WagmiAdapter({
      projectId,
      networks: this.networks,
      transports: {
        [mainnet.id]: http(environment.rpcHttpProvider),
        [sepolia.id]: http(environment.rpcHttpProvider),
        [localhost.id]: http(environment.rpcHttpProvider),
      }
    });

    this.modal = createAppKit({
      adapters: [this.wagmiAdapter],
      networks: this.networks,
      metadata,
      themeVariables,
      projectId,
      enableNetworkSwitch: false,
      enableWalletGuide: false,
      allWallets: "ONLY_MOBILE",
      // Both load Coinbase telemetry. Also blocked in vite-plugins/coinbase-exclusion.js.
      enableCoinbase: false,
      enableBaseAccount: false,
      // Wallets only: no Reown-hosted email/social wallets, swaps or buying crypto. AppKit uses
      // these only when it can't load the project's settings from dashboard.reown.com, which
      // override them, so they're switched off there too.
      features: {
        analytics: false,
        email: false,
        socials: false,
        swaps: false,
        onramp: false,
      }
    });

    this.config = this.wagmiAdapter.wagmiConfig;
    this.l1Client = this.config.getClient();
    this.l2Client = this.config.getClient();

    this.createListeners();
  }

  /**
   * Opens the Web3Modal for wallet connection
   * @throws Error if connection fails
   */
  async connect(): Promise<void> {
    try {
      await this.modal.open({ view: 'Connect' });
    } catch (error) {
      console.log(error);
      this.disconnectWeb3();
    }
  }

  /**
   * Disconnects the currently connected Web3 wallet
   * Clears wallet address and connection state from store
   */
  async disconnectWeb3(): Promise<void> {
    if (getAccount(this.config).isConnected) {
      await disconnect(this.config);
      this.store.dispatch(appStateActions.setWalletAddress({ walletAddress: undefined }));
      this.store.dispatch(appStateActions.setConnected({ connected: false }));
    }
  }

  /**
   * Creates and initializes Web3 event listeners for account changes and blockchain events
   * @returns Promise that resolves when listeners are set up
   */
  async createListeners(): Promise<void> {

    this.connectedState$ = new Observable((observer) => watchAccount(this.config, {
      onChange: (account) => this.ngZone.run(() => observer.next(account))
    }));

    this.connectedState$.pipe(
      tap((account: GetAccountReturnType) => {
        this.store.dispatch(appStateActions.setConnected({ connected: account.isConnected }));
        this.store.dispatch(appStateActions.setWalletAddress({ walletAddress: account.address?.toLowerCase() }));
        // if (account.chainId !== environment.chainId) this.switchNetwork();
      }),
      catchError((err) => {
        this.disconnectWeb3();
        return of(err);
      }),
    ).subscribe();

    await reconnect(this.config);
  }

  /**
   * Returns an observable that emits block numbers from the L1 chain
   * @returns Observable<number> that emits block numbers
   */
  blockWatcher$(): Observable<number> {
    return new Observable<number>(observer => {
      const blockWatcher = watchBlockNumber(this.l1Client, {
        emitOnBegin: true,
        onBlockNumber: (blockNumber) => {
          const currentBlock = Number(blockNumber);
          observer.next(currentBlock);
        }
      });

      // Return cleanup function
      return () => {
        blockWatcher();
      };
    }).pipe(
      shareReplay(1)
    );
  }

  /**
   * Returns an observable that emits points-related events from the Points contract
   * @returns Observable<any> that emits contract event logs
   */
  pointsWatcher$(): Observable<any> {
    return new Observable<any>(observer => {
      const pointsWatcher = watchContractEvent(this.l1Client, {
        address: pointsAddress as `0x${string}`,
        abi: PointsABI,
        onLogs: (logs) => {
          logs.forEach((log: any) => {
            observer.next(log);
          });
        }
      });

      // Return cleanup function
      return () => {
        pointsWatcher();
      };
    }).pipe(
      shareReplay(1)
    );
  }

  /**
   * Switches the connected wallet to the specified network
   * @param l Network to switch to - 'l1' for mainnet/testnet or 'l2' for Magma
   */
  async switchNetwork(l: 'l1' | 'l2' = 'l1'): Promise<void> {
    const walletClient = await getWalletClient(this.config);
    const chainId = getChainId(this.config);

    if (l === 'l1') {
      if (chainId === environment.chainId) return;
      console.log('switching chain', chainId, environment.chainId);
      return await walletClient?.switchChain({ id: environment.chainId });
    } else if (l === 'l2') {
      // if (chainId === magma.id) return;
      // return await walletClient?.switchChain({ id: magma.id });
    }
  }

  /**
   * Gets the active wallet client
   * @returns Promise resolving to the wallet client instance
   */
  async getActiveWalletClient(): Promise<GetWalletClientReturnType> {
    return await getWalletClient(this.config);
  }

  /**
   * ETH waiting for an address to withdraw: sale proceeds or payments the market couldn't send,
   * and auction refunds or proceeds the auction house couldn't send.
   */
  async getPendingWithdrawals(address: string): Promise<{ market: bigint; auctionHouse: bigint }> {
    const [market, auctionHouse] = await Promise.all([
      this.readMarketContract('pendingWithdrawals', [address]),
      this.hasAuctionHouse ? this.readAuctionContract('pendingWithdrawals', [address]) : null,
    ]);
    return { market: market || BigInt(0), auctionHouse: auctionHouse || BigInt(0) };
  }

  /**
   * Checks if an address has any pending withdrawals
   * @param address The address to check for withdrawals
   * @returns Promise resolving to the total pending withdrawal amount as a bigint
   */
  async checkHasWithdrawal(address: string): Promise<bigint> {
    const { market, auctionHouse } = await this.getPendingWithdrawals(address);
    return market + auctionHouse;
  }

  /**
   * Checks if the marketplace contract is currently paused
   * @returns Promise resolving to true if paused, false otherwise
   */
  async checkContractPaused(): Promise<boolean> {
    const paused = await this.readMarketContract('paused', []);
    return paused;
  }

  //////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
  // L1 CONTRACT METHODS ///////////////////////////////////////////////////////////////////////////////////////////////
  //////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

  /**
   * Checks if a token is currently in escrow
   * @param tokenId The token ID to check
   * @returns Promise resolving to true if token is in escrow, false otherwise
   */
  async isInEscrow(tokenId: string): Promise<boolean> {
    const address = getAccount(this.config).address;
    if (!address) return false;

    const isInEscrow = await this.readMarketContract('userEthscriptionPossiblyStored', [address, tokenId]);
    return !!isInEscrow;
  }

  /**
   * Sends an ethscription to the marketplace contract
   * @param tokenId The token ID to send
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if token is already in escrow
   */
  async sendEthscriptionToContract(tokenId: string): Promise<string | undefined> {
    await this.ensureDeployed(marketAddress, 'The market');
    const escrowed = await this.isInEscrow(tokenId);
    if (escrowed) throw new Error('Item already in escrow');
    return await this.transferHash(tokenId, marketAddress as `0x${string}`);
  }

  /** Whether this build has a market to talk to. */
  get hasMarket(): boolean {
    return isConfiguredAddress(marketAddress);
  }

  /** Whether this build has an auction house to talk to. */
  get hasAuctionHouse(): boolean {
    return isConfiguredAddress(auctionHouseAddress);
  }

  /**
   * Deposits are plain transfers, which no contract call checks, so before sending an item to the
   * market or auction house make sure there's a contract at that address on this build's chain.
   * Sent anywhere else, the item would be gone.
   */
  private async ensureDeployed(address: string, name: string): Promise<void> {
    if (!isConfiguredAddress(address)) throw new Error(`${name} is not available`);
    const code = await getCode(this.l1Client, { address: address as `0x${string}` })
      .catch(() => { throw new Error(`Couldn't check ${name.toLowerCase()} contract, please try again`); });
    // A smart account (EIP-7702) has code too, but it's a wallet, not our contract
    if (!code || code === '0x' || code.toLowerCase().startsWith('0xef0100')) {
      throw new Error(`${name} is not available`);
    }
  }

  /**
   * Deposits an item into the auction house and starts its auction, in one transaction: the item's
   * hashId (a transfer to the auction house), the deposit-and-auction signature, then the settings.
   * @param duration Auction length in seconds (1 hour to 30 days)
   * @param minBidIncrementPercentage How much each bid must beat the last by (1 to 100)
   * @param timeBuffer A bid this close to the end (seconds) extends it to this long (5 to 60 minutes)
   * @param reservePrice The lowest first bid, in wei (0 for none)
   * @returns Promise resolving to the transaction hash if successful
   */
  async sendToAuction(
    hashId: string,
    duration: number,
    minBidIncrementPercentage: number,
    timeBuffer: number,
    reservePrice: bigint,
  ): Promise<string | undefined> {
    await this.ensureDeployed(auctionHouseAddress, 'The auction house');

    const sig = keccak256(stringToBytes('DEPOSIT_AND_AUCTION_SIGNATURE'));
    const words = [duration, minBidIncrementPercentage, timeBuffer, reservePrice]
      .map((value) => bytesToHex(numberToBytes(value, { size: 32 })));

    return await this.batchTransferHashes([hashId, sig, ...words], auctionHouseAddress);
  }

  /**
   * Creates a bid on an auction
   * @param sendWei What to send, in wei: the whole bid, or for the highest bidder raising their own
   *   bid, just the difference (the contract adds it to their current bid)
   * @param hashId The hash ID of the item to bid on
   * @param prevOwner The previous owner of the item
   * @returns Promise resolving to the transaction hash if successful
   */
  async createBid(
    sendWei: bigint,
    hashId: string,
    prevOwner: string
  ): Promise<string | undefined> {
    return await this.writeAuctionContract('createBid', [hashId, prevOwner], sendWei.toString());
  }

  /**
   * Settles an auction
   * @param hashId The hash ID of the item to settle
   * @param prevOwner The previous owner of the item
   * @returns Promise resolving to the transaction hash if successful
   */
  async settleAuction(
    hashId: string,
    prevOwner: string
  ): Promise<string | undefined> {
    return await this.writeAuctionContract('settleAuction', [hashId, prevOwner]);
  }

  /**
   * This wallet's unsettled auction of `hashId` on the auction house, if there is one. For an item
   * that's still in the wallet, that's one left by a deposit Ethscriptions didn't count (see
   * ensureSentDirectly): the contract won't start another auction of the item until it's settled,
   * which it only allows once the auction has ended.
   * @returns When it ends, in unix seconds, or null if there's none
   */
  async getUnsettledAuctionEnd(hashId: string): Promise<number | null> {
    const address = getAccount(this.config).address;
    if (!address || !this.hasAuctionHouse) return null;

    const auction = await this.readAuctionContract('getAuction', [address, hashId]);
    if (!auction || !auction.startTime || auction.settled) return null;
    return Number(auction.endTime);
  }

  /**
   * Watches an auction by previous owner and hash ID
   * @param prevOwner The previous owner of the item
   * @param hashId The hash ID of the item to watch
   * @returns Observable resolving to the auction result
   */
  watchAuctionByPrevOwnerAndHashId({
    prevOwner,
    hashId
  }: AuctionRequest): Observable<Auction | null> {
    const fetchAuction = () => from(this.getAuctionByPrevOwnerAndHashId({ prevOwner, hashId }));

    return merge(
      fetchAuction(), // Initial value
      interval(5000).pipe(
        switchMap(() => fetchAuction()) // Periodic updates
      )
    );
  }

  /**
   * Gets an auction by previous owner and hash ID
   * @param prevOwner The previous owner of the item
   * @param hashId The hash ID of the item to get
   * @returns Promise resolving to the auction result or null if not found
   */
  async getAuctionByPrevOwnerAndHashId({
    prevOwner,
    hashId
  }: AuctionRequest): Promise<Auction | null> {
    const result = await this.readAuctionContract('getAuction', [prevOwner, hashId]);
    if (!result) return null;

    const formatted = formatAuction(result);
    const isValid = isValidAuction(formatted);
    if (!isValid) return null;

    return formatted;
  }

  /**
   * Withdraws an item from escrow
   * @param hashId The hash ID of the item to withdraw
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if item is not in escrow
   */
  async withdrawHash(hashId: string): Promise<string | undefined> {
    const escrowed = await this.isInEscrow(hashId);
    if (!escrowed) throw new Error('Item not in escrow');
    return await this.writeMarketContract('withdrawHash', [hashId]);
  }

  /**
   * Withdraws multiple items from escrow in a single transaction
   * @param hashIds Array of hash IDs to withdraw
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if no items are selected
   */
  async withdrawBatchHashes(hashIds: string[]): Promise<string | undefined> {
    if (!hashIds.length) throw new Error('No items selected');
    return await this.writeMarketContract('withdrawBatchHashes', [hashIds]);
  }

  ////////////////////////////////////////////////////////
  // OTHER MARKETS' ESCROW ///////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Whether `venue`'s contract currently allows withdrawals. Only ethscriptions.com can switch
   * them off (its 'withdraw' feature flag).
   */
  async isVenueWithdrawEnabled(venue: ExternalEscrowVenue): Promise<boolean> {
    const escrow = getExternalEscrowByVenue(venue);
    if (!escrow?.canWithdraw) return false;
    if (venue !== 'ethscriptions-market') return true;
    try {
      return await readContract(this.l1Client, {
        address: escrow.address,
        abi: ethscriptionsMarketAbi,
        functionName: 'featureIsEnabled',
        args: ['withdraw'],
      }) as boolean;
    } catch (error) {
      console.log({ venue, error });
      return false;
    }
  }

  /**
   * The hashIds among `hashIds` that `depositor` can withdraw from `venue`. ethscriptions.com keeps
   * its own record of each deposit and refuses withdrawals it has no record of (an item that
   * reached it some other way); the other venues don't keep one, so all of them are returned.
   */
  async filterVenueDepositsOnRecord(venue: ExternalEscrowVenue, depositor: string, hashIds: string[]): Promise<string[]> {
    if (venue !== 'ethscriptions-market' || !hashIds.length) return hashIds;
    const escrow = getExternalEscrowByVenue(venue);
    if (!escrow) return [];
    const results = await multicall(this.l1Client, {
      contracts: hashIds.map((hashId) => ({
        address: escrow.address,
        abi: ethscriptionsMarketAbi,
        functionName: 'userEthscriptionPossiblyStored',
        args: [depositor as `0x${string}`, hashId as `0x${string}`],
      })),
    });
    // A failed read keeps the item: the wallet's simulation still stops a withdrawal that would fail
    return hashIds.filter((_, i) => results[i].status !== 'success' || results[i].result === true);
  }

  /**
   * Withdraws items the connected wallet deposited at another market, in one transaction when
   * the venue supports batches. All hashIds must be held by that venue for this wallet: Etch's
   * contract cannot check this itself, so callers only offer it for the item's previous owner.
   */
  async withdrawFromVenue(venue: ExternalEscrowVenue, hashIds: string[]): Promise<string | undefined> {
    const escrow = this.requireEscrow(venue, 'canWithdraw');
    if (!hashIds.length) throw new Error('No items selected');
    if (hashIds.length > 1 && !escrow.canBatchWithdraw) throw new Error(`Withdraw from ${venue} one item at a time`);

    const ids = hashIds as `0x${string}`[];
    switch (venue) {
      case 'etherphunks-market':
        return ids.length === 1
          ? this.writeVenueContract(escrow, etherPhunksMarketAbi, 'withdrawPhunk', [ids[0]])
          : this.writeVenueContract(escrow, etherPhunksMarketAbi, 'withdrawBatchPhunks', [ids]);
      case 'floored-market':
        return ids.length === 1
          ? this.writeVenueContract(escrow, flooredMarketAbi, 'withdrawHash', [ids[0]])
          : this.writeVenueContract(escrow, flooredMarketAbi, 'withdrawBatchHashes', [ids]);
      case 'etch-market':
        return ids.length === 1
          ? this.writeVenueContract(escrow, etchMarketAbi, 'withdrawEthscription', [ids[0], BigInt(0), '0x'])
          : this.writeVenueContract(escrow, etchMarketAbi, 'withdrawMultipleEthscriptions', [ids, BigInt(0), '0x']);
      case 'ethscriptions-market':
        if (!(await this.isVenueWithdrawEnabled(venue))) throw new Error('Ethscriptions.com has withdrawals switched off');
        return this.writeVenueContract(escrow, ethscriptionsMarketAbi, 'withdrawEthscription', [ids[0]]);
      default:
        throw new Error(`Withdrawing from ${venue} is not supported`);
    }
  }

  /**
   * Buys another market's listing (EtherPhunks, Floored) from the connected wallet; the item goes
   * straight to the buyer. EtherPhunks' contract doesn't check that the item is still deposited for
   * its seller, so callers confirm that first (consensus on owner and previous owner). This re-reads
   * the listing so the buyer pays what the page showed, to the seller it showed.
   */
  async buyOnVenue(venue: ExternalEscrowVenue, hashId: string, seller: string, price: string): Promise<string | undefined> {
    const [result] = await this.checkVenueListings(venue, [{ hashId, seller, price }]);
    if (result.problem) throw new Error(result.problem);
    return this.writeVenueBuy(venue, [result]);
  }

  /**
   * Buys several of another market's listings in one transaction. Listings that ended or changed
   * since the page loaded are left out (the market's batch buy would otherwise fail whole). As with
   * buyOnVenue, callers confirm first that the market still holds each item for its seller.
   * Returns the transaction hash and the hashIds it buys.
   */
  async batchBuyOnVenue(
    venue: ExternalEscrowVenue,
    items: { hashId: string; seller: string; price: string }[],
  ): Promise<{ hash: string | undefined; hashIds: string[] }> {
    const buyable = (await this.checkVenueListings(venue, items)).filter((item) => !item.problem);
    if (!buyable.length) throw new Error('None of these listings are still for sale at that price');
    const hash = await this.writeVenueBuy(venue, buyable);
    return { hash, hashIds: buyable.map((item) => item.hashId) };
  }

  /** Each listing as the market's contract has it now, with why the connected wallet can't buy it, if so */
  private async checkVenueListings(
    venue: ExternalEscrowVenue,
    items: { hashId: string; seller: string; price: string }[],
  ): Promise<{ hashId: `0x${string}`; seller: `0x${string}`; price: bigint; problem: string | null }[]> {
    const escrow = this.requireEscrow(venue, 'canBuy');
    const buyer = getAccount(this.config).address?.toLowerCase();
    if (!buyer) throw new Error('Connect a wallet');

    switch (venue) {
      case 'etherphunks-market': {
        const results = await multicall(this.l1Client, {
          contracts: items.map(({ hashId, seller }) => ({
            address: escrow.address,
            abi: etherPhunksMarketAbi,
            functionName: 'phunksOfferedForSaleByOwner',
            args: [seller as `0x${string}`, hashId as `0x${string}`],
          } as const)),
          allowFailure: false,
        });
        return items.map(({ hashId, seller, price }, i) => {
          const [isForSale, , listedBy, minValue, onlySellTo] = results[i];
          let problem: string | null = null;
          if (!isForSale) problem = 'This listing has ended';
          else if (listedBy.toLowerCase() !== seller.toLowerCase() || minValue !== BigInt(price)) {
            problem = 'This listing has changed. Reload the page.';
          } else if (listedBy.toLowerCase() === buyer) problem = 'This is your own listing';
          else if (onlySellTo !== zeroAddress && onlySellTo.toLowerCase() !== buyer) {
            problem = 'This listing is reserved for someone else';
          }
          return { hashId: hashId as `0x${string}`, seller: listedBy, price: minValue, problem };
        });
      }
      case 'floored-market': {
        // Floored's contract does check deposits, but a batch fails whole on one bad item, so the
        // deposit and the post-deposit wait are checked here too.
        const reads = await multicall(this.l1Client, {
          contracts: items.flatMap(({ hashId, seller }) => {
            const args = [seller as `0x${string}`, hashId as `0x${string}`] as const;
            return [
              { address: escrow.address, abi: flooredMarketAbi, functionName: 'hashesOfferedForSale', args },
              { address: escrow.address, abi: flooredMarketAbi, functionName: 'userEthscriptionPossiblyStored', args },
              { address: escrow.address, abi: flooredMarketAbi, functionName: 'blocksRemainingUntilValidTransfer', args },
            ] as const;
          }),
          allowFailure: false,
        });
        return items.map(({ hashId, seller, price }, i) => {
          const [isForSale, , listedBy, minValue, onlySellTo] = reads[i * 3] as readonly [boolean, `0x${string}`, `0x${string}`, bigint, `0x${string}`];
          const stored = reads[i * 3 + 1] as boolean;
          const blocksToWait = reads[i * 3 + 2] as bigint;
          let problem: string | null = null;
          if (!isForSale || !stored) problem = 'This listing has ended';
          else if (listedBy.toLowerCase() !== seller.toLowerCase() || minValue !== BigInt(price)) {
            problem = 'This listing has changed. Reload the page.';
          } else if (listedBy.toLowerCase() === buyer) problem = 'This is your own listing';
          else if (onlySellTo !== zeroAddress && onlySellTo.toLowerCase() !== buyer) {
            problem = 'This listing is reserved for someone else';
          } else if (blocksToWait > BigInt(0)) {
            problem = 'This item was just deposited. Try again in a minute.';
          }
          return { hashId: hashId as `0x${string}`, seller: seller.toLowerCase() as `0x${string}`, price: minValue, problem };
        });
      }
      default:
        throw new Error(`Buying on ${venue} is not supported`);
    }
  }

  /** Sends the market's buy for checked listings (EtherPhunks: its single buy for one, its batch buy for more) */
  private async writeVenueBuy(
    venue: ExternalEscrowVenue,
    listings: { hashId: `0x${string}`; seller: `0x${string}`; price: bigint }[],
  ): Promise<string | undefined> {
    const escrow = this.requireEscrow(venue, 'canBuy');
    switch (venue) {
      case 'etherphunks-market': {
        if (listings.length === 1) {
          const [{ seller, hashId, price }] = listings;
          return this.writeVenueContract(escrow, etherPhunksMarketAbi, 'buyPhunkFromOwner', [seller, hashId, price], price);
        }
        const total = listings.reduce((sum, { price }) => sum + price, BigInt(0));
        return this.writeVenueContract(escrow, etherPhunksMarketAbi, 'batchBuyPhunksFromOwners', [
          listings.map(({ seller }) => seller),
          listings.map(({ hashId }) => hashId),
          listings.map(({ price }) => price),
        ], total);
      }
      case 'floored-market': {
        const total = listings.reduce((sum, { price }) => sum + price, BigInt(0));
        return this.writeVenueContract(escrow, flooredMarketAbi, 'batchBuyHash', [
          listings.map(({ seller }) => seller),
          listings.map(({ hashId }) => hashId),
          listings.map(({ price }) => price),
        ], total);
      }
      default:
        throw new Error(`Buying on ${venue} is not supported`);
    }
  }

  /** Cancels the connected wallet's listing at another market, leaving the item in its escrow. */
  async delistOnVenue(venue: ExternalEscrowVenue, hashId: string): Promise<string | undefined> {
    const escrow = this.requireEscrow(venue, 'canDelist');
    const id = hashId as `0x${string}`;
    switch (venue) {
      case 'etherphunks-market':
        return this.writeVenueContract(escrow, etherPhunksMarketAbi, 'phunkNoLongerForSale', [id]);
      case 'floored-market':
        return this.writeVenueContract(escrow, flooredMarketAbi, 'hashNoLongerForSale', [id]);
      default:
        throw new Error(`Delisting on ${venue} is not supported`);
    }
  }

  /** Sale proceeds `address` can still claim from another market (0 if none or unsupported). */
  async getVenueProceeds(venue: ExternalEscrowVenue, address: string): Promise<bigint> {
    const escrow = getExternalEscrowByVenue(venue);
    if (!escrow?.canClaimProceeds || !address) return BigInt(0);
    try {
      return await readContract(this.l1Client, {
        address: escrow.address,
        abi: venueProceedsAbi,
        functionName: 'pendingWithdrawals',
        args: [address as `0x${string}`],
      }) as bigint;
    } catch (error) {
      console.log({ venue, error });
      return BigInt(0);
    }
  }

  /** Claims the connected wallet's sale proceeds from another market. */
  async claimVenueProceeds(venue: ExternalEscrowVenue): Promise<string | undefined> {
    const escrow = this.requireEscrow(venue, 'canClaimProceeds');
    return this.writeVenueContract(escrow, venueProceedsAbi, 'withdraw', []);
  }

  private requireEscrow(venue: ExternalEscrowVenue, capability: keyof ExternalEscrow): ExternalEscrow {
    const escrow = getExternalEscrowByVenue(venue);
    if (!escrow || !escrow[capability]) throw new Error(`${venue} does not support this action here`);
    return escrow;
  }

  /** Simulates, then sends, a call to another market's contract from the connected wallet. */
  private async writeVenueContract(
    escrow: ExternalEscrow,
    abi: readonly unknown[],
    functionName: string,
    args: unknown[],
    value?: bigint,
  ): Promise<string | undefined> {
    await this.switchNetwork();

    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });
    const publicClient = getPublicClient(this.config, { chainId });
    if (!publicClient) throw new Error('No public client');

    const tx: any = {
      address: escrow.address,
      abi,
      functionName,
      args,
      account: walletClient?.account?.address as `0x${string}`,
      ...(value !== undefined ? { value } : {}),
    };

    const { request } = await publicClient.simulateContract(tx);
    return await walletClient?.writeContract(request);
  }

  /**
   * Decodes input data from a transaction
   * @param data The transaction input data to decode
   * @returns Promise resolving to the decoded function data
   */
  async decodeInputData(data: string): Promise<any> {
    const decoded = decodeFunctionData({
      abi: MingoMartMarketABI,
      data: data as `0x${string}`,
    });
    return decoded;
  }

  /**
   * Executes a write operation on the marketplace contract
   * @param functionName The name of the function to call
   * @param args The arguments to pass to the function
   * @param value Optional value in wei to send with the transaction
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if no public client or in maintenance mode
   */
  async writeMarketContract(
    functionName: string,
    args: any[],
    value?: string
  ): Promise<string | undefined> {
    if (!functionName) return;
    await this.switchNetwork();

    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });
    const publicClient = getPublicClient(this.config, { chainId });

    if (!publicClient) throw new Error('No public client');

    const { maintenance } = await firstValueFrom(this.globalConfig$);
    if (maintenance && environment.production) throw new Error('In maintenance mode');

    const tx: any = {
      address: marketAddress as `0x${string}`,
      abi: MingoMartMarketABI,
      functionName,
      args,
      account: walletClient?.account?.address as `0x${string}`,
    };
    if (value) tx.value = value;

    const { request, result } = await publicClient.simulateContract(tx);
    return await walletClient?.writeContract(request);
  }

  /**
   * Reads data from the marketplace contract
   * @param functionName The name of the function to call
   * @param args The arguments to pass to the function
   * @returns Promise resolving to the function result or null if error
   */
  async readMarketContract(functionName: any, args: (string | undefined)[]): Promise<any | null> {
    try {
      const call: any = await readContract(this.l1Client, {
        address: marketAddress as `0x${string}`,
        abi: MingoMartMarketABI,
        functionName,
        args: args as any,
      });
      return call;
    } catch (error) {
      console.log({functionName, args, error});
      return null;
    }
  }

  async writeAuctionContract(
    functionName: any,
    args: (string | undefined)[],
    value?: string
  ): Promise<any | null> {
    if (!functionName) return;
    await this.switchNetwork();

    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });
    const publicClient = getPublicClient(this.config, { chainId });

    if (!publicClient) throw new Error('No public client');

    const { maintenance } = await firstValueFrom(this.globalConfig$);
    if (maintenance && environment.production) throw new Error('In maintenance mode');

    const tx: any = {
      address: auctionHouseAddress as `0x${string}`,
      abi: auctionHouseL1,
      functionName,
      args,
      account: walletClient?.account?.address as `0x${string}`,
      value: value || '0',
    };

    const { request, result } = await publicClient.simulateContract(tx);
    return await walletClient?.writeContract(request);
  }

  async readAuctionContract(functionName: any, args: (string | undefined)[]): Promise<any | null> {
    try {
      const call = await readContract(this.l1Client, {
        address: auctionHouseAddress as `0x${string}`,
        abi: auctionHouseL1,
        functionName,
        args: args as any,
      });
      return call;
    } catch (error) {
      console.log({functionName, args, error});
      return null;
    }
  }

  /**
   * Waits for a transaction to be mined and returns the receipt
   * @param hash The transaction hash to wait for
   * @returns Promise resolving to the transaction receipt
   * @throws Error if no public client
   */
  async waitForTransaction(hash: string): Promise<TransactionReceipt> {
    const chainId = getChainId(this.config);
    const publicClient = getPublicClient(this.config, { chainId });
    if (!publicClient) throw new Error('No public client');
    const transaction = await publicClient.waitForTransactionReceipt({ hash: hash as `0x${string}` });
    return transaction;
  }

  /**
   * Lists an item for sale
   * @param hashId The hash ID of the item to list
   * @param value The price in ETH
   * @param toAddress Optional specific address that can buy the item
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if toAddress is invalid
   */
  async offerHashForSale(
    hashId: string,
    value: number,
    toAddress?: string | null,
    // revShare = 0
  ): Promise<string | undefined> {
    const weiValue = value * 1e18;
    if (toAddress) {
      if (!isAddress(toAddress)) throw new Error('Invalid address');
      return this.writeMarketContract(
        'offerHashForSaleToAddress',
        [hashId, weiValue, toAddress]
      );
    }

    return this.writeMarketContract(
      'offerHashForSale',
      [hashId, weiValue]
    );
  }

  /**
   * Escrows and lists an item for sale in one transaction
   * @param hashId The hash ID of the item
   * @param value The price in ETH
   * @param toAddress The address that can buy the item (defaults to zero address)
   * @returns Promise resolving to the transaction hash if successful
   */
  async escrowAndOfferHashForSale(
    hashId: string,
    value: number,
    toAddress: string = zeroAddress,
    // revShare = 0
  ): Promise<string | undefined> {
    await this.ensureDeployed(marketAddress, 'The market');
    const weiValue = this.ethToWei(value);

    const sig = keccak256(stringToBytes('DEPOSIT_AND_LIST_SIGNATURE'));
    const bytes32Value = weiValue.toString(16).padStart(64, '0');
    toAddress = toAddress.toLowerCase().replace('0x', '').padStart(64, '0');
    // const revShareHex = numberToHex(revShare).replace('0x', '').padStart(64, '0');

    return await this.batchTransferHashes([hashId, sig, bytes32Value, toAddress], marketAddress);
  }

  /**
   * Lists multiple items for sale in one transaction
   * @param hashIds Array of hash IDs to list
   * @param listPrices Array of prices in ETH corresponding to each hash ID
   * @returns Promise resolving to the transaction hash if successful
   */
  async batchOfferHashForSale(hashIds: string[], listPrices: number[]): Promise<string | undefined> {
    const weiValues = listPrices.map((price) => this.ethToWei(price));
    return this.writeMarketContract('batchOfferHashForSale', [hashIds, weiValues]);
  }

  /**
   * Buys multiple items in one transaction
   * @param marketItems Array of market item objects to buy
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if user is banned or no items are selected
   */
  async batchBuyHashes(
    marketItems: MarketItem[]
  ): Promise<string | undefined> {
    const address = getAccount(this.config).address;
    const escrowAndListing = await this.fetchMultipleEscrowAndListing(marketItems);

    const previousOwners = [];
    const hashIds = [];
    const minSalePricesInWei = [];

    let total = BigInt(0);

    if (environment.chainId === 11155111) {
      const isBanned = await firstValueFrom(this.store.select(selectIsBanned));
      if (isBanned) throw new Error('User is banned from buying');
    }

    for (const marketItem of marketItems) {
      const hashId = marketItem.hashId;
      const stored = escrowAndListing[hashId].stored;
      const listed = escrowAndListing[hashId][0];
      const listedBy = escrowAndListing[hashId][2];

      if (
        !marketItem.listing ||
        !listed ||
        !stored ||
        listedBy.toLowerCase() !== marketItem.prevOwner?.toLowerCase() ||
        marketItem.prevOwner?.toLowerCase() === address?.toLowerCase()
      ) continue;

      previousOwners.push(marketItem.prevOwner);
      hashIds.push(marketItem.hashId);
      minSalePricesInWei.push(BigInt(marketItem.listing.minValue));
      total += BigInt(marketItem.listing.minValue);
    }

    if (!previousOwners.length || !hashIds.length || !minSalePricesInWei.length) throw new Error('No items selected');

    return this.writeMarketContract(
      'batchBuyHash',
      [previousOwners, hashIds, minSalePricesInWei],
      total as any
    );
  }

  /**
   * Cancels an item listing
   * @param hashId The hash ID of the item to delist
   * @returns Promise resolving to the transaction hash if successful
   */
  async hashNoLongerForSale(hashId: string): Promise<string | undefined> {
    return this.writeMarketContract('hashNoLongerForSale', [hashId]);
  }

  /**
   * Transfers an ethscription to another address
   * @param hashId The hash ID of the ethscription to transfer
   * @param toAddress The recipient address
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if no item selected or no address provided
   */
  async transferHash(hashId: string, toAddress: string): Promise<string | undefined> {
    if (!hashId) throw new Error('No item selected');
    if (!toAddress) throw new Error('No address provided');

    await this.switchNetwork();

    const wallet = await getWalletClient(this.config);
    const req = await wallet.prepareTransactionRequest({
      chain: wallet.chain,
      account: getAccount(this.config).address as `0x${string}`,
      to: toAddress as `0x${string}`,
      value: BigInt(0),
      data: hashId as `0x${string}`,
    });

    const hash = await wallet.sendTransaction(req);
    await this.ensureSentDirectly(hash, toAddress);
    return hash;
  }

  /**
   * Ethscriptions only counts a transfer by calldata when the transaction itself goes from the
   * owner to the recipient. Some smart-account wallets route it through their own contract
   * instead (MetaMask does when "Added protection" is ticked). The call still reaches the market
   * or auction house, which records a deposit, but the item never leaves the wallet.
   * Throws if the transaction went anywhere other than `to`.
   */
  private async ensureSentDirectly(hash: `0x${string}`, to: string): Promise<void> {
    const publicClient = getPublicClient(this.config, { chainId: getChainId(this.config) });
    if (!publicClient) return;

    let sentTo: string | null | undefined;
    for (let attempt = 0; attempt < 8 && sentTo === undefined; attempt++) {
      try {
        sentTo = (await publicClient.getTransaction({ hash })).to;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
    // Still not visible to our RPC: wait for it to be mined instead
    if (sentTo === undefined) sentTo = (await this.waitForTransaction(hash)).to;

    if (sentTo?.toLowerCase() !== to.toLowerCase()) throw new WalletRoutedTransactionError(hash);
  }

  /**
   * Transfers multiple ethscription hashes in one transaction
   * @param hashIds Array of hash IDs to transfer
   * @param toAddress The recipient address
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if no items selected or no address provided
   */
  async batchTransferHashes(hashIds: string[], toAddress: string | null): Promise<string | undefined> {
    if (!hashIds.length) throw new Error('No items selected');
    if (!toAddress) throw new Error('No address provided');
    const hash = hashIds.map((res) => res.replace('0x', '')).join('');
    return await this.transferHash(`0x${hash}`, toAddress);
  }

  /**
   * Locks an item in the bridge contract
   * @param hexArr Array of hex values for the lock transaction
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if no item selected
   */
  async lockHash(hexArr: string[]): Promise<string | undefined> {
    if (!hexArr.length) throw new Error('No item selected');
    await this.switchNetwork();

    const data = hexArr.map((res) => res.replace('0x', '')).join('');

    const wallet = await getWalletClient(this.config);

    const req = await wallet.prepareTransactionRequest({
      chain: wallet.chain,
      account: getAccount(this.config).address as `0x${string}`,
      to: environment.bridgeAddress as `0x${string}`,
      value: BigInt(1000000000000000),
      data: `0x${data}` as `0x${string}`,
    });

    // console.log({req});

    const hash = await wallet.sendTransaction(req);
    await this.ensureSentDirectly(hash, environment.bridgeAddress);
    return hash;
  }

  /**
   * Withdraws accumulated ETH from sales
   * @returns Promise resolving to the remaining withdrawal balance
   */
  async withdraw(): Promise<any> {
    const address = getAccount(this.config).address;
    if (!address) throw new Error('No wallet connected');

    // One transaction for each contract holding something for this wallet
    const { market, auctionHouse } = await this.getPendingWithdrawals(address);
    if (market > BigInt(0)) {
      await this.waitForTransaction((await this.writeMarketContract('withdraw', []))!);
    }
    if (auctionHouse > BigInt(0)) {
      await this.waitForTransaction((await this.writeAuctionContract('withdraw', []))!);
    }
    return await this.checkHasWithdrawal(address);
  }

  /**
   * Gets the points balance for a user
   * @param address The address to check points for
   * @returns Promise resolving to the points balance as a number
   */
  async getUserPoints(address: string): Promise<number> {
    const points = await readContract(this.l1Client, {
      address: pointsAddress as `0x${string}`,
      abi: PointsABI,
      functionName: 'points',
      args: [address as `0x${string}`],
    });
    return Number(points);
  }

  /**
   * Gets the current points multiplier
   * @returns Promise resolving to the current multiplier value
   */
  async getMultiplier(): Promise<any> {
    const multiplier = await readContract(this.l1Client, {
      address: pointsAddress as `0x${string}`,
      abi: PointsABI,
      functionName: 'multiplier',
      args: [],
    });
    return multiplier;
  }

  /**
   * Fetches on-chain escrow and listing information for a given previous owner and hash ID.
   * @param prevOwner The previous owner's address.
   * @param hashId The hash ID of the item.
   * @returns Promise resolving to the escrow and listing information.
   */
  async fetchEscrowAndListing(prevOwner: string, hashId: string): Promise<any> {
    const contract = {
      address: marketAddress as `0x${string}`,
      abi: MingoMartMarketABI as any
    };

    const call = await multicall(this.l1Client, {
      contracts: [{
        ...contract,
        functionName: 'userEthscriptionPossiblyStored',
        args: [prevOwner as `0x${string}`, hashId as `0x${string}`],
      },
      {
        ...contract,
        functionName: 'hashesOfferedForSale',
        args: [prevOwner as `0x${string}`, hashId as `0x${string}`],
      }]
    });
    return call;
  }

  /**
   * Fetches multiple on-chain escrow and listing information for an array of market items.
   * @param marketItems - An array of market items for which to fetch the information.
   * @returns Promise resolving to an object containing the combined escrow and listing information.
   */
  async fetchMultipleEscrowAndListing(marketItems: MarketItem[]): Promise<any> {
    const contract = {
      address: marketAddress as `0x${string}`,
      abi: MingoMartMarketABI
    };

    const calls: any[] = [];
    for (const marketItem of marketItems) {
      calls.push({
        ...contract,
        functionName: 'userEthscriptionPossiblyStored',
        args: [marketItem.prevOwner as `0x${string}`, marketItem.hashId as `0x${string}`],
      });
      calls.push({
        ...contract,
        functionName: 'hashesOfferedForSale',
        args: [marketItem.prevOwner as `0x${string}`, marketItem.hashId as `0x${string}`],
      });
    }

    const res = await multicall(this.l1Client, { contracts: calls });

    // console.log({res})

    const combined: any = {};
    for (let i = 0; i < res.length; i += 2) {
      const hashId = (res[i + 1] as any).result[1];
      if (!hashId) continue;
      combined[hashId] = {
        stored: (res[i] as any).result,
        ...(res[i + 1] as any).result,
      };
    }
    return combined;
  }

  //////////////////////////////////////////////////////////////////////////////////////////////////////////////////////
  // L2 CONTRACT METHODS ///////////////////////////////////////////////////////////////////////////////////////////////
  //////////////////////////////////////////////////////////////////////////////////////////////////////////////////////

  /**
   * Fetches the sale offer details for a phunk on L2
   * @param hashId The hash ID of the phunk to check
   * @returns Promise resolving to the offer details, or null if error
   */
  async phunksOfferedForSaleL2(hashId: string): Promise<any> {
    try {
      const tokenId = await this.readTokenContractL2('hashToToken', [hashId]);
      const offer = await this.readMarketContractL2('phunksOfferedForSale', [tokenId]);
      return offer;
    } catch (error) {
      console.log('phunksOfferedForSaleL2', {hashId, error});
      return null;
    }
  }

  /**
   * Lists a phunk for sale on L2
   * @param hashId The hash ID of the phunk to list
   * @param value The sale price in ETH
   * @param address Optional specific address to sell to
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if address is invalid
   */
  async offerHashForSaleL2(
    hashId: string,
    value: number,
    address?: string,
    // revShare = 0
  ): Promise<string | undefined> {
    const tokenId = await this.readTokenContractL2('hashToToken', [hashId]);
    const weiValue = this.ethToWei(value);

    const isApproved = await this.readTokenContractL2(
      'isApprovedForAll',
      [getAccount(this.config).address, marketAddressL2]
    );

    if (!isApproved) {
      await this.writeTokenContractL2('setApprovalForAll', [marketAddressL2, true]);
    }

    if (address) {
      if (!isAddress(address)) throw new Error('Invalid address');
      return this.writeMarketContractL2('offerPhunkForSaleToAddress', [tokenId, weiValue, address]);
    } else {
      return this.writeMarketContractL2('offerPhunkForSale', [tokenId, weiValue]);
    }
  }

  /**
   * Purchases a phunk listed for sale on L2
   * @param hashId The hash ID of the phunk to buy
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if phunk is not for sale
   */
  async buyHashL2(hashId: string): Promise<string | undefined> {
    const tokenId = await this.readTokenContractL2('hashToToken', [hashId]);
    const offer = await this.readMarketContractL2('phunksOfferedForSale', [tokenId]);

    // console.log({tokenId, offer});
    if (!offer[0]) throw new Error('Item not for sale');

    const value = offer[3];
    await this.switchNetwork('l2');
    return this.writeMarketContractL2('buyPhunk', [tokenId], value);
  }

  /**
   * Cancels a phunk listing on L2
   * @param hashId The hash ID of the phunk listing to cancel
   * @returns Promise resolving to the transaction hash if successful
   */
  async hashNoLongerForSaleL2(hashId: string): Promise<string | undefined> {
    const tokenId = await this.readTokenContractL2('hashToToken', [hashId]);
    return this.writeMarketContractL2('phunkNoLongerForSale', [tokenId]);
  }

  /**
   * Executes a write operation on the L2 marketplace contract
   * @param functionName The name of the contract function to call
   * @param args The arguments to pass to the function
   * @param value Optional value in wei to send with the transaction
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if contract is paused or in maintenance mode
   */
  async writeMarketContractL2(
    functionName: string,
    args: any[],
    value?: string
  ): Promise<string | undefined> {
    if (!functionName) return;
    await this.switchNetwork('l2');

    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });

    const paused = await this.readMarketContractL2('paused', []);
    const { maintenance } = await firstValueFrom(this.globalConfig$);

    if (paused) throw new Error('Contract is paused');
    if (maintenance) throw new Error('In maintenance mode');

    const tx: any = {
      address: marketAddressL2 as `0x${string}`,
      abi: EtherPhunksNftMarketABI,
      functionName,
      args,
      account: walletClient?.account?.address as `0x${string}`,
    };
    if (value) tx.value = value;

    const { request, result } = await simulateContract(this.l2Client, tx);
    return await walletClient?.writeContract(request);
  }

  /**
   * Executes a write operation on the L2 token contract
   * @param functionName The name of the contract function to call
   * @param args The arguments to pass to the function
   * @param value Optional value in wei to send with the transaction
   * @returns Promise resolving to the transaction hash if successful
   * @throws Error if contract is paused or in maintenance mode
   */
  async writeTokenContractL2(
    functionName: string,
    args: any[],
    value?: string
  ): Promise<string | undefined> {
    if (!functionName) return;
    await this.switchNetwork('l2');

    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });

    const paused = await this.readMarketContractL2('paused', []);
    const { maintenance } = await firstValueFrom(this.globalConfig$);

    if (paused) throw new Error('Contract is paused');
    if (maintenance) throw new Error('In maintenance mode');

    const tx: any = {
      address: bridgeAddressL2 as `0x${string}`,
      abi: EtherPhunksBridgeL2ABI,
      functionName,
      args,
      account: walletClient?.account?.address as `0x${string}`,
    };
    if (value) tx.value = value;

    const { request, result } = await simulateContract(this.l2Client, tx);
    return await walletClient?.writeContract(request);
  }

  /**
   * Reads data from the L2 marketplace contract
   * @param functionName The name of the contract function to call
   * @param args The arguments to pass to the function
   * @returns Promise resolving to the function result
   */
  async readMarketContractL2(functionName: any, args: (string | undefined)[]): Promise<any> {
    // console.log('l2client', this.l2Client);
    if (!this.l2Client?.chain) return null;
    const call: any = await readContract(this.l2Client, {
      address: marketAddressL2 as `0x${string}`,
      abi: EtherPhunksNftMarketABI,
      functionName,
      args: args as any,
    });
    // console.log('readMarketContractL2', {functionName, args, call});
    return call;
  }

  /**
   * Reads data from the L2 token contract
   * @param functionName The name of the contract function to call
   * @param args The arguments to pass to the function
   * @returns Promise resolving to the function result
   */
  async readTokenContractL2(functionName: any, args: (string | undefined)[]): Promise<any> {
    // console.log('l2client', this.l2Client);
    if (!this.l2Client?.chain) return null;
    const call: any = await readContract(this.l2Client, {
      address: bridgeAddressL2 as `0x${string}`,
      abi: EtherPhunksBridgeL2ABI,
      functionName,
      args: args as any,
    });
    // console.log('readTokenContractL2', {functionName, args, call});
    return call;
  }

  //////////////////////////////////
  // TXNS //////////////////////////
  //////////////////////////////////

  /**
   * Gets transaction details for a transaction on L1
   * @param hash The transaction hash to look up
   * @returns Promise resolving to the transaction details
   */
  async getTransactionL1(hash: string): Promise<any> {
    const transaction = await getTransaction(this.l1Client, { hash: hash as `0x${string}` });
    return transaction;
  }

  /**
   * Gets the transaction receipt for a transaction on L1
   * @param hash The transaction hash to get the receipt for
   * @returns Promise resolving to the transaction receipt if found
   */
  async getTransactionReceiptL1(hash: string): Promise<TransactionReceipt | undefined> {
    const receipt = await getTransactionReceipt(this.l1Client, { hash: hash as `0x${string}` });
    return receipt;
  }

  /**
   * Continuously polls for a transaction receipt until it is found
   * @param hash The transaction hash to poll for
   * @returns Promise resolving to the transaction receipt once found
   */
  pollReceipt(hash: string): Promise<TransactionReceipt> {
    let resolved = false;
    return new Promise(async (resolve, reject) => {
      while (!resolved) {
        // console.log('polling');
        try {
          const receipt = await this.waitForTransaction(hash);
          if (receipt) {
            resolved = true;
            resolve(receipt);
          }
        } catch (err) {
          console.log(err);
        }
      }
    });
  }

  //////////////////////////////////
  // INSCRIPTION ///////////////////
  //////////////////////////////////

  /**
   * Inscribes a data URI on L1
   * @param dataUri The data URI to inscribe
   * @returns Promise resolving to the transaction hash if successful
   * @ISSUE: https://github.com/MetaMask/metamask-extension/issues/32495
   */
  async inscribe(dataUri: string): Promise<`0x${string}` | null> {
    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });

    const tx = await walletClient?.prepareTransactionRequest({
      to: walletClient.account.address,
      data: toHex(dataUri),
    });

    return await walletClient?.sendTransaction(tx);
  }

  //////////////////////////////////
  // UTILS /////////////////////////
  //////////////////////////////////

  async writeContract(args: any) {
    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });
    return await walletClient?.writeContract(args);
  }

  async signMessage(message: string): Promise<string> {
    const chainId = getChainId(this.config);
    const walletClient = await getWalletClient(this.config, { chainId });
    return await walletClient?.signMessage({
      account: walletClient?.account?.address as `0x${string}`,
      message
    });
  }

  /**
   * Gets the currently connected wallet address
   * @returns The connected address
   */
  private smartAccountChecks = new Map<string, Promise<boolean>>();

  /**
   * Whether `address` is an EIP-7702 smart account (a wallet MetaMask, for example, has upgraded):
   * its code is the delegation marker 0xef0100 followed by the contract it runs. Smart-account
   * wallets can wrap a transaction in their own contract, and then an Ethscription sent by it
   * doesn't move (see ensureSentDirectly). Cached per address for the session.
   */
  isSmartAccount(address: string): Promise<boolean> {
    const key = address.toLowerCase();
    if (!this.smartAccountChecks.has(key)) {
      const check = getCode(this.l1Client, { address: key as `0x${string}` })
        .then((code) => !!code?.toLowerCase().startsWith('0xef0100'))
        .catch(() => {
          this.smartAccountChecks.delete(key); // try again next time
          return false;
        });
      this.smartAccountChecks.set(key, check);
    }
    return this.smartAccountChecks.get(key)!;
  }

  getCurrentAddress(): `0x${string}` | undefined {
    const account = getAccount(this.config);
    return account.address;
  }

  /**
   * Gets the current block number on L1
   * @returns Promise resolving to the current block number
   */
  async getCurrentBlockL1(): Promise<number> {
    const blockNum = await getBlockNumber(this.l1Client);
    return Number(blockNum);
  }

  /**
   * Converts ETH amount to Wei
   * @param eth Amount in ETH to convert
   * @returns The amount in Wei as a bigint
   */
  ethToWei(eth: number): bigint {
    return parseEther(`${eth}`, 'wei');
  }

  /**
   * Converts Wei amount to ETH
   * @param wei Amount in Wei to convert
   * @returns The amount in ETH as a string
   */
  weiToEth(wei: any): string {
    return formatEther(wei);
  }

  private resolvedAddresses = new Map<string, Promise<string | null>>();

  /**
   * An address or ENS name from a URL (the wallet page, ?address=) as a lowercase address, or null
   * when it's neither or the name doesn't resolve. Names are looked up once per session.
   */
  resolveAddress(addressOrEns: string): Promise<string | null> {
    const key = addressOrEns.toLowerCase();
    if (!this.resolvedAddresses.has(key)) {
      this.resolvedAddresses.set(key, this.verifyAddressOrEns(key).then((address) => address?.toLowerCase() ?? null));
    }
    return this.resolvedAddresses.get(key)!;
  }

  /**
   * Verifies if a string is a valid Ethereum address or ENS name
   * @param address The address or ENS name to verify
   * @returns Promise resolving to the verified address or null if invalid
   */
  async verifyAddressOrEns(address: string | null): Promise<string | null> {
    try {
      if (!address) throw new Error('No address provided');

      address = address.toLowerCase();
      const isEns = address?.includes('.eth');
      const isAddress = this.verifyAddress(address);

      if (!isEns && !isAddress) throw new Error('Invalid Address');

      if (isEns) address = await this.getEnsOwner(address);
      else address = this.verifyAddress(address);

      if (!address) throw new Error('Invalid Address');
      return address;
    } catch (error) {
      console.log(error)
      return null;
    }
  }

  /**
   * Verifies if a string is a valid Ethereum address
   * @param address The address to verify
   * @returns The lowercase address if valid, null if invalid
   */
  verifyAddress(address: string | null): string | null {
    if (!address) return null;
    const valid = isAddress(address);
    if (valid) return address.toLowerCase();
    return null;
  }

  /**
   * Gets the Ethereum address associated with an ENS name
   * @param name The ENS name to lookup
   * @returns Promise resolving to the associated address
   */
  async getEnsOwner(name: string) {
    return await getEnsAddress(this.l1Client, { name });
  }

  /**
   * Gets the ENS name associated with an Ethereum address
   * @param address The address to lookup
   * @returns Promise resolving to the associated ENS name or null if not found
   */
  async getEnsFromAddress(address: string | null | undefined): Promise<string | null> {
    if (!address) return null;
    try {
      return await getEnsName(this.l1Client, { address: address as `0x${string}` });
    } catch (err) {
      return null;
    }
  }

  /**
   * Gets the avatar associated with an ENS name
   * @param name The ENS name to lookup
   * @returns Promise resolving to the avatar URL or null if not found
   */
  async getEnsAvatar(name: string): Promise<string | null> {
    if (!name) return null;
    return await getEnsAvatar(this.l1Client, { name });
  }

  /**
   * Signs a typed data message
   * @param typedData The typed data to sign
   * @returns Promise resolving to the signature and address
   */
  async signTypedMessage(typedData: any): Promise<{
    signature: `0x${string}`;
    address: `0x${string}`;
  }> {
    const account = getAccount(this.config);
    if (!account.isConnected) throw new Error('Wallet not connected');

    const signature = await signTypedData(this.config, typedData);

    return {
      signature,
      address: account.address as `0x${string}`,
    };
  }

  async remintItem(hashId: string, sha: string): Promise<string | undefined> {
    const hash = await this.inscribe(`data:application/phunky;rule=esip6,${sha}`);
    if (!hash) throw new Error('Could not remint item');

    return hash;
  }
}
