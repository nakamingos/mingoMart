/**
 * Mainnet-fork test for Buy Selected's other-market halves: several listings, from different
 * sellers, bought in one transaction with the ABI the frontend sends
 * (src/app/constants/escrow-venue-abis.ts): EtherPhunks' batchBuyPhunksFromOwners, or Floored's
 * batchBuyHash. Nothing touches mainnet: it needs an Anvil fork, and the buyer is an impersonated,
 * funded test address.
 *
 *   anvil --fork-url <mainnet RPC> --port 8546
 *   npx esbuild scripts/fork-test-venue-batch-buy.ts --bundle --platform=node --format=esm --outfile=/tmp/fork-batch-buy.mjs
 *   node /tmp/fork-batch-buy.mjs <etherphunks|floored> <hashId>:<seller> <hashId>:<seller> ...   # current listings, 3 or more
 *
 * The last listing given is delisted by its seller first, to show that one changed listing makes
 * the whole batch fail, and that the site's pre-check (leaving it out) gets the rest bought.
 */
import { createPublicClient, createTestClient, encodeFunctionData, http, keccak256, parseAbi, parseEther, toBytes, zeroAddress, type Hex } from 'viem';
import { mainnet } from 'viem/chains';
import { etherPhunksMarketAbi, flooredMarketAbi } from '../src/app/constants/escrow-venue-abis';

const RPC = 'http://127.0.0.1:8546';
const VENUES = {
  etherphunks: {
    address: '0xd3418772623be1a3cc6b6d45cb46420cedd9154a' as Hex, abi: etherPhunksMarketAbi as any,
    read: 'phunksOfferedForSaleByOwner', buy: 'batchBuyPhunksFromOwners', delist: 'phunkNoLongerForSale',
  },
  floored: {
    address: '0x690d2bba571b9765e44951aca58aba44ca890af3' as Hex, abi: flooredMarketAbi as any,
    read: 'hashesOfferedForSale', buy: 'batchBuyHash', delist: 'hashNoLongerForSale',
  },
};
const venueName = process.argv[2] as keyof typeof VENUES;
const venue = VENUES[venueName];
if (!venue) throw new Error('first argument: etherphunks or floored');
const EP = venue.address;
const ESIP2 = keccak256(toBytes('ethscriptions_protocol_TransferEthscriptionForPreviousOwner(address,address,bytes32)'));
const pendingAbi = parseAbi(['function pendingWithdrawals(address) view returns (uint256)']);
const buyer = '0x00000000000000000000000000000000b0b0b0b0' as Hex;

const items = process.argv.slice(3).map((arg) => {
  const [hashId, seller] = arg.split(':') as [Hex, Hex];
  return { hashId, seller: seller.toLowerCase() as Hex };
});
if (items.length < 3) throw new Error('give 3 or more <hashId>:<seller> listings');

const pub = createPublicClient({ chain: mainnet, transport: http(RPC) });
const test = createTestClient({ chain: mainnet, mode: 'anvil', transport: http(RPC) });

let failed = false;
const check = (ok: boolean, message: string) => {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${message}`);
  if (!ok) failed = true;
};

/** The site's pre-check (Web3Service.checkVenueListings): each listing as the contract has it now */
async function readListings(list: typeof items) {
  const results = await pub.multicall({
    contracts: list.map(({ hashId, seller }) => ({
      address: EP, abi: venue.abi, functionName: venue.read, args: [seller, hashId],
    })),
    allowFailure: false,
  });
  return list.map((item, i) => {
    const [isForSale, , listedBy, minValue, onlySellTo] = results[i] as unknown as [boolean, Hex, Hex, bigint, Hex];
    const buyable = isForSale && listedBy.toLowerCase() === item.seller && onlySellTo === zeroAddress;
    return { ...item, price: minValue, buyable };
  });
}

const listings = await readListings(items);
for (const l of listings) console.log('listing:', l.hashId.slice(0, 10), 'seller', l.seller.slice(0, 8), 'price', l.price.toString(), 'buyable', l.buyable);
check(listings.every((l) => l.buyable), 'all listings for sale and public on the fork');
check(new Set(items.map((i) => i.seller)).size > 1, 'listings from more than one seller');

await test.setBalance({ address: buyer, value: parseEther('10') });
await test.impersonateAccount({ address: buyer });

const batchArgs = (list: typeof listings) => [list.map((l) => l.seller), list.map((l) => l.hashId), list.map((l) => l.price)] as const;
const total = (list: typeof listings) => list.reduce((sum, l) => sum + l.price, 0n);

// Paying less than the total is rejected
try {
  await pub.simulateContract({ address: EP, abi: venue.abi, functionName: venue.buy, args: batchArgs(listings), value: total(listings) - 1n, account: buyer });
  check(false, 'underpaid batch was rejected');
} catch { check(true, 'underpaid batch was rejected'); }

// The last seller delists after the page loaded
const changed = listings[listings.length - 1];
await test.setBalance({ address: changed.seller, value: parseEther('1') });
await test.impersonateAccount({ address: changed.seller });
const delistHash = await test.request({
  method: 'eth_sendTransaction',
  params: [{ from: changed.seller, to: EP, data: encodeFunctionData({ abi: venue.abi, functionName: venue.delist, args: [changed.hashId] }) }],
} as any);
await pub.waitForTransactionReceipt({ hash: delistHash as Hex });

// Without the pre-check, the stale batch fails whole
try {
  await pub.simulateContract({ address: EP, abi: venue.abi, functionName: venue.buy, args: batchArgs(listings), value: total(listings), account: buyer });
  check(false, 'a batch with an ended listing fails whole');
} catch { check(true, 'a batch with an ended listing fails whole'); }

// The pre-check leaves the ended listing out; the rest go in one transaction
const buyable = (await readListings(items)).filter((l) => l.buyable);
check(buyable.length === listings.length - 1 && !buyable.some((l) => l.hashId === changed.hashId), 'pre-check leaves out only the ended listing');

const pendingBefore = await Promise.all(buyable.map((l) => pub.readContract({ address: EP, abi: pendingAbi, functionName: 'pendingWithdrawals', args: [l.seller] })));

await pub.simulateContract({ address: EP, abi: venue.abi, functionName: venue.buy, args: batchArgs(buyable), value: total(buyable), account: buyer });
const data = encodeFunctionData({ abi: venue.abi, functionName: venue.buy, args: batchArgs(buyable) });
const hash = await test.request({ method: 'eth_sendTransaction', params: [{ from: buyer, to: EP, data, value: `0x${total(buyable).toString(16)}` }] } as any);
const receipt = await pub.waitForTransactionReceipt({ hash: hash as Hex });
console.log('batch of', buyable.length, 'status:', receipt.status, 'gas:', receipt.gasUsed.toString(), `(${(receipt.gasUsed / BigInt(buyable.length)).toString()} per item)`);
check(receipt.status === 'success', 'batch buy went through');

const transfers = receipt.logs.filter((l) => l.topics[0] === ESIP2);
for (const [i, l] of buyable.entries()) {
  const t = transfers.find((log) => log.topics[3] === l.hashId);
  const from = t && ('0x' + t.topics[1]!.slice(26));
  const to = t && ('0x' + t.topics[2]!.slice(26));
  check(from === l.seller && to === buyer.toLowerCase(), `${l.hashId.slice(0, 10)} transferred from its seller to the buyer`);
  const pending = await pub.readContract({ address: EP, abi: pendingAbi, functionName: 'pendingWithdrawals', args: [l.seller] });
  // A seller with several items in the batch is credited for each; compare against all of theirs
  const owed = buyable.filter((b) => b.seller === l.seller).reduce((sum, b) => sum + b.price, 0n);
  check(pending - pendingBefore[i] === owed, `${l.seller.slice(0, 8)} credited ${owed} wei`);
}
check(transfers.length === buyable.length, `exactly ${buyable.length} transfers`);

const after = await readListings(buyable);
check(after.every((l) => !l.buyable), 'bought listings closed');

console.log(failed ? '\nSOME CHECKS FAILED' : '\nall checks passed');
process.exit(failed ? 1 : 0);
