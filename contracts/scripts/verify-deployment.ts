/**
 * Verifies a Mingo Mart deployment's contracts on Etherscan, Sourcify and Blockscout, reading the
 * addresses from deployments/mingomart-market.<network>.json (written by the deploy scripts).
 * It only talks to the explorers, so it can't affect the contracts, and it's safe to run again:
 * contracts an explorer has already verified are skipped.
 *
 * Usage:
 *   yarn hardhat run scripts/verify-deployment.ts --network <network>
 *
 * Env (optional):
 *   VERIFY_EXPLORERS  Comma-separated subset of etherscan,sourcify,blockscout (default: all three).
 *
 * It asks for the keystore password once: connecting to the network loads its account from the
 * keystore, although verifying never signs anything.
 *
 * Each contract is verified one explorer at a time: plain `hardhat verify` on the market proxy's
 * address is taken over by the OpenZeppelin upgrades plugin, which fails. Right after a deploy an
 * explorer may not have indexed a contract yet, and Blockscout limits how fast it can be asked, so
 * those cases are retried after a pause.
 */
import fs from 'fs';
import path from 'path';
import hre from 'hardhat';
import { verifyContract } from '@nomicfoundation/hardhat-verify/verify';

const POINTS = 'contracts/V1MingoMart/Points.sol:Points';
const MARKET = 'contracts/V1MingoMart/MingoMartMarket.sol:MingoMartMarket';
const PROXY = 'contracts/V1MingoMart/MingoMartProxy.sol:MingoMartMarketProxy';
const AUCTION_HOUSE = 'contracts/V1MingoMart/MingoMartAuctionHouse.sol:MingoMartAuctionHouse';

const ALL_EXPLORERS = ['etherscan', 'sourcify', 'blockscout'] as const;
type Explorer = (typeof ALL_EXPLORERS)[number];

const ATTEMPTS = 6;
/** Between Blockscout requests, which it rate-limits */
const BLOCKSCOUT_PAUSE_MS = 15_000;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An explorer that hasn't indexed the contract yet, or is limiting requests: worth another try */
function isRetryable(error: unknown): boolean {
  const text = String((error as any)?.message ?? error).toLowerCase();
  return [
    'does not have bytecode',
    'unable to locate contractcode',
    'not found',
    'no contract',
    'too many requests',
    '429',
    'rate limit',
    'try again later',
    'timeout',
    'econnreset',
  ].some((needle) => text.includes(needle));
}

async function main() {
  const { networkName } = await hre.network.create();
  const file = path.join(import.meta.dirname, '..', 'deployments', `mingomart-market.${networkName}.json`);
  if (!fs.existsSync(file)) throw new Error(`No deployment record for ${networkName}: ${file}`);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (record.status) throw new Error(`The ${networkName} deployment record says "${record.status}": finish the deploy first`);

  const explorers = (process.env.VERIFY_EXPLORERS === undefined
    ? [...ALL_EXPLORERS]
    : process.env.VERIFY_EXPLORERS.split(',').map((e) => e.trim()).filter(Boolean)) as Explorer[];
  if (!explorers.length) throw new Error('VERIFY_EXPLORERS is empty: name at least one explorer, or unset it for all three');
  for (const explorer of explorers) {
    if (!ALL_EXPLORERS.includes(explorer)) throw new Error(`Unknown explorer "${explorer}"`);
  }

  // A record from deploy-auction-house.ts alone may have no market or Points entry, and a replacement
  // auction house records its own Points address, which may differ from the market's.
  const contracts: { label: string; address: string; contract: string; constructorArgs: string[] }[] = [];
  if (record.points?.deployedHere) {
    contracts.push({ label: 'Points', address: record.points.address, contract: POINTS, constructorArgs: [] });
  }
  if (record.market) {
    contracts.push(
      { label: 'Market implementation', address: record.market.implementation, contract: MARKET, constructorArgs: [] },
      {
        label: 'Market proxy',
        address: record.market.proxy,
        contract: PROXY,
        constructorArgs: [record.market.implementation, String(record.contractVersion), record.points.address],
      },
    );
  }
  if (record.auctionHouse) {
    const housePoints = record.auctionHouse.points ?? record.points?.address;
    if (!housePoints) throw new Error('The auction house entry has no Points address to verify its constructor with');
    contracts.push({ label: 'Auction house', address: record.auctionHouse.address, contract: AUCTION_HOUSE, constructorArgs: [housePoints] });
  }
  if (!contracts.length) throw new Error(`The ${networkName} deployment record lists no contracts`);

  console.log(`Verifying the ${networkName} deployment on ${explorers.join(', ')}\n`);
  const results: { explorer: Explorer; label: string; ok: boolean; note?: string }[] = [];

  for (const explorer of explorers) {
    for (const { label, address, contract, constructorArgs } of contracts) {
      console.log(`--- ${explorer}: ${label} (${address})`);
      let done = false;
      for (let attempt = 1; attempt <= ATTEMPTS && !done; attempt++) {
        try {
          await verifyContract({ address, contract, constructorArgs, provider: explorer }, hre);
          results.push({ explorer, label, ok: true });
          done = true;
        } catch (error: any) {
          const message = String(error?.message ?? error).split('\n')[0];
          // Without the keystore (the network's account is read from it) nothing else can work either
          if (message.includes('hardhat-keystore')) throw error;
          if (attempt < ATTEMPTS && isRetryable(error)) {
            const wait = 20_000 * attempt;
            console.log(`  ${message}\n  Trying again in ${wait / 1000}s (attempt ${attempt + 1} of ${ATTEMPTS})`);
            await delay(wait);
          } else {
            console.log(`  FAILED: ${message}`);
            results.push({ explorer, label, ok: false, note: message });
            done = true;
          }
        }
      }
      if (explorer === 'blockscout') await delay(BLOCKSCOUT_PAUSE_MS);
    }
  }

  console.log('\nSummary:');
  for (const { explorer, label, ok, note } of results) {
    console.log(`  ${ok ? '✓' : '✗'} ${explorer.padEnd(10)} ${label}${ok ? '' : ` — ${note}`}`);
  }
  console.log('  (The ProxyAdmin is created by the proxy; Etherscan usually matches it to OpenZeppelin\'s source.)');
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
