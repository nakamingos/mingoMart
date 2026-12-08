import { parseAbi } from 'viem';

// Kept free of app imports so scripts can use the exact ABIs the frontend sends.

/**
 * EtherPhunks' market (behind a proxy). Since Dec 2026 it runs EtherPhunksMarketV2_2 (0xd627…3f19,
 * verified on Sourcify; not this repo's V2_2.sol): listings are kept per seller, Floored-style. The
 * older withdraw and delist functions still work (they run the per-seller versions); the old
 * batchBuyPhunk reverts with LegacyPurchasesDisabled, so purchases name the seller.
 */
export const etherPhunksMarketAbi = parseAbi([
  'function withdrawPhunk(bytes32 phunkId)',
  'function withdrawBatchPhunks(bytes32[] phunkIds)',
  'function phunkNoLongerForSale(bytes32 phunkId)',
  // Buying: the price must equal the seller's listing, paid exactly; the item goes to the buyer
  'function buyPhunkFromOwner(address seller, bytes32 phunkId, uint256 minSalePriceInWei) payable',
  'function batchBuyPhunksFromOwners(address[] sellers, bytes32[] phunkIds, uint256[] minSalePricesInWei) payable',
  'function phunksOfferedForSaleByOwner(address owner_, bytes32 id_) view returns (bool isForSale, bytes32 phunkId, address seller, uint256 minValue, address onlySellTo)',
]);

/** Floored's market (implementation unverified). It has the same functions as Mingo Mart's market. */
export const flooredMarketAbi = parseAbi([
  'function withdrawHash(bytes32 hashId)',
  'function withdrawBatchHashes(bytes32[] hashIds)',
  'function hashNoLongerForSale(bytes32 hashId)',
]);

/** For markets that hold sale proceeds until the seller claims them. */
export const venueProceedsAbi = parseAbi([
  'function withdraw()',
  'function pendingWithdrawals(address) view returns (uint256)',
]);

/**
 * Etch's market (implementation unverified). With Etch's backend gone, expiration 0 and an empty
 * signature are accepted. The contract does not check the caller: it emits an ESIP-2 transfer back
 * to msg.sender, which only takes effect when msg.sender really deposited the item, so only offer
 * this to the item's previous owner.
 */
export const etchMarketAbi = parseAbi([
  'function withdrawEthscription(bytes32 ethscriptionId, uint64 expiration, bytes trustedSign)',
  'function withdrawMultipleEthscriptions(bytes32[] ethscriptionIds, uint64 expiration, bytes trustedSign)',
]);

/** ethscriptions.com's EthscriptionsMarketV3. Withdrawals are behind its 'withdraw' feature flag. */
export const ethscriptionsMarketAbi = parseAbi([
  'function withdrawEthscription(bytes32 ethscriptionId)',
  'function featureIsEnabled(string feature) view returns (bool)',
  'function userEthscriptionPossiblyStored(address owner, bytes32 ethscriptionId) view returns (bool)',
]);
