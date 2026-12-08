/**
 * Mainnet-fork test for buying another market's listing (EtherPhunks) with the exact ABI the
 * frontend sends (src/app/constants/escrow-venue-abis.ts). Nothing touches mainnet: it needs an
 * Anvil fork, and the buyer is an impersonated, funded test address.
 *
 *   anvil --fork-url <mainnet RPC> --port 8546
 *   npx esbuild scripts/fork-test-venue-buy.ts --bundle --platform=node --format=esm --outfile=/tmp/fork-buy.mjs
 *   node /tmp/fork-buy.mjs <hashId> <seller>      # a current EtherPhunks listing, e.g. from the listings table
 */
import { createPublicClient, createTestClient, encodeFunctionData, http, keccak256, parseEther, toBytes, type Hex } from 'viem';
import { mainnet } from 'viem/chains';
import { etherPhunksMarketAbi } from '../src/app/constants/escrow-venue-abis';

const RPC = 'http://127.0.0.1:8546';
const EP = '0xd3418772623be1a3cc6b6d45cb46420cedd9154a' as Hex;
const ESIP2 = keccak256(toBytes('ethscriptions_protocol_TransferEthscriptionForPreviousOwner(address,address,bytes32)'));
const [id, seller] = process.argv.slice(2) as [Hex, Hex];
const buyer = '0x00000000000000000000000000000000b0b0b0b0' as Hex;

const pub = createPublicClient({ chain: mainnet, transport: http(RPC) });
const test = createTestClient({ chain: mainnet, mode: 'anvil', transport: http(RPC) });

const offer = await pub.readContract({ address: EP, abi: etherPhunksMarketAbi, functionName: 'phunksOfferedForSaleByOwner', args: [seller, id] });
console.log('offer:', { isForSale: offer[0], seller: offer[2], minValue: offer[3].toString(), onlySellTo: offer[4] });
if (!offer[0] || offer[2].toLowerCase() !== seller.toLowerCase()) throw new Error('listing not as expected on the fork');

await test.setBalance({ address: buyer, value: parseEther('10') });
await test.impersonateAccount({ address: buyer });

// The site's pre-check rejects a changed price; the contract rejects one too
try {
  await pub.simulateContract({ address: EP, abi: etherPhunksMarketAbi, functionName: 'buyPhunkFromOwner', args: [seller, id, offer[3] - 1n], value: offer[3] - 1n, account: buyer });
  console.log('FAIL: wrong price was accepted');
} catch { console.log('ok: wrong price rejected by the contract'); }

// What the site sends: buyPhunkFromOwner(seller, id, price) paying exactly the price
await pub.simulateContract({ address: EP, abi: etherPhunksMarketAbi, functionName: 'buyPhunkFromOwner', args: [seller, id, offer[3]], value: offer[3], account: buyer });
const data = encodeFunctionData({ abi: etherPhunksMarketAbi, functionName: 'buyPhunkFromOwner', args: [seller, id, offer[3]] });
const hash = await test.request({ method: 'eth_sendTransaction', params: [{ from: buyer, to: EP, data, value: `0x${offer[3].toString(16)}` }] } as any);
const receipt = await pub.waitForTransactionReceipt({ hash: hash as Hex });
console.log('status:', receipt.status, 'gas:', receipt.gasUsed.toString());
const esip2 = receipt.logs.find((l) => l.topics[0] === ESIP2);
const from = esip2 && ('0x' + esip2.topics[1]!.slice(26));
const to = esip2 && ('0x' + esip2.topics[2]!.slice(26));
console.log('ESIP-2 transfer:', { previousOwner: from, recipient: to, id: esip2?.topics[3] });
console.log(from === seller.toLowerCase() && to === buyer.toLowerCase() && esip2?.topics[3] === id ? 'ok: item transferred from the seller to the buyer' : 'FAIL: transfer not as expected');
const after = await pub.readContract({ address: EP, abi: etherPhunksMarketAbi, functionName: 'phunksOfferedForSaleByOwner', args: [seller, id] });
console.log(after[0] ? 'FAIL: still listed' : 'ok: listing closed');
