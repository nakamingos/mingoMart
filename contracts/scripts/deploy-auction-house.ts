/**
 * Deploys a new MingoMartAuctionHouse on its own, next to an existing market and Points contract.
 * The auction house isn't upgradeable, so a change to it means a new one (deploy-mingomart-market.ts
 * deploys all three together).
 *
 * Usage:
 *   yarn hardhat run scripts/deploy-auction-house.ts --network <network>
 *
 * Env:
 *   POINTS_ADDRESS   Required. The Points contract the auction house awards points through.
 *                    (A dry run on the in-memory chain, with no --network, deploys a throwaway one.)
 *   NEW_OWNER        Optional. Hand the auction house to this address after deploying.
 *   AUCTION_HOUSE_ADDRESS  Optional. Finish setting up an auction house this script already deployed
 *                    (e.g. after a failed step) instead of deploying another one. Before anything is
 *                    sent, its code must match this build's MingoMartAuctionHouse exactly, and its
 *                    Points address and owner must be the expected ones.
 *   DEPLOY_CONFIRM   Required on any non-local network; must equal the network name.
 *
 * Afterwards:
 * - The auction house needs POINTS_MANAGER_ROLE before a fee is turned on, or every settlement with
 *   a fee reverts. If the deployer isn't a Points admin, a Points admin has to grant it (printed).
 * - Point the indexer (AUCTION_HOUSE_ADDRESS_L1), the site (auctionHouseAddress) and the
 *   escrow_contracts table at the new address. Auctions still open on the old auction house can
 *   only be bid on and settled there.
 */
import fs from 'fs';
import path from 'path';
import hre from 'hardhat';
import type { MingoMartAuctionHouse, Points as PointsContract } from '../typechain-types/index.js';

const connection = await hre.network.create();
const { ethers } = connection;

const POINTS = 'contracts/V1MingoMart/Points.sol:Points';
const AUCTION_HOUSE = 'contracts/V1MingoMart/MingoMartAuctionHouse.sol:MingoMartAuctionHouse';
const LOCAL_CHAIN_ID = 1337n;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function envAddress(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;
  if (!ethers.isAddress(value) || value === ethers.ZeroAddress) {
    throw new Error(`${name} is not a valid non-zero address: ${value}`);
  }
  return ethers.getAddress(value);
}

/** On live networks the RPC can answer from a node a block behind, so a check is retried before it fails. */
let checkAttempts = 1;

async function check(condition: () => Promise<boolean>, message: string) {
  for (let attempt = 1; ; attempt++) {
    if (await condition()) break;
    if (attempt >= checkAttempts) throw new Error(`Check failed: ${message}`);
    await delay(5_000);
  }
  console.log(`  ✓ ${message}`);
}

async function main() {
  const network = connection.networkName;
  const isInMemory = connection.networkConfig.type === 'edr-simulated';
  const { chainId } = await ethers.provider.getNetwork();
  const [deployer] = await ethers.getSigners();
  const startBalance = await ethers.provider.getBalance(deployer.address);
  const isLocal = isInMemory || (network === 'localhost' && chainId === LOCAL_CHAIN_ID);
  checkAttempts = isLocal ? 1 : 6;

  let pointsAddress = envAddress('POINTS_ADDRESS');
  if (!pointsAddress && isInMemory) {
    // Dry run on the in-memory chain: a throwaway Points to point at
    const dryRunPoints = await ethers.deployContract(POINTS);
    pointsAddress = await dryRunPoints.getAddress();
    console.log(`(dry run) Points deployed: ${pointsAddress}`);
  }
  if (!pointsAddress) throw new Error('POINTS_ADDRESS is required');
  if ((await ethers.provider.getCode(pointsAddress)) === '0x') {
    throw new Error(`POINTS_ADDRESS ${pointsAddress} has no contract on ${network}`);
  }
  const newOwner = envAddress('NEW_OWNER');
  const existingHouse = envAddress('AUCTION_HOUSE_ADDRESS');

  // A resumed auction house is about to be granted a Points role: make sure it's really ours first
  if (existingHouse) {
    const code = await ethers.provider.getCode(existingHouse);
    if (code === '0x') throw new Error(`No contract at ${existingHouse}`);
    // MingoMartAuctionHouse has no immutables, so a deployed one's code is the artifact's, byte for byte
    const { deployedBytecode } = await hre.artifacts.readArtifact(AUCTION_HOUSE);
    if (code.toLowerCase() !== deployedBytecode.toLowerCase()) {
      throw new Error(`${existingHouse} is not this build's MingoMartAuctionHouse (its code differs)`);
    }
    const house = (await ethers.getContractAt(AUCTION_HOUSE, existingHouse)) as unknown as MingoMartAuctionHouse;
    const housePoints = await house.pointsAddress();
    if (housePoints !== pointsAddress) {
      throw new Error(`${existingHouse} uses Points ${housePoints}, not POINTS_ADDRESS ${pointsAddress}`);
    }
    const houseOwner = await house.owner();
    if (houseOwner !== deployer.address && houseOwner !== newOwner) {
      throw new Error(`${existingHouse} is owned by ${houseOwner}, neither the deployer nor NEW_OWNER`);
    }
  }

  console.log('=====================================================================');
  console.log(`Network:   ${network} (chainId ${chainId})`);
  console.log(`Deployer:  ${deployer.address} (${ethers.formatEther(startBalance)} ETH)`);
  console.log(`Points:    ${pointsAddress}`);
  console.log(`New owner: ${newOwner ?? '(none — deployer keeps ownership)'}`);
  if (existingHouse) console.log(`Resuming:  ${existingHouse} (no new deploy)`);
  console.log('=====================================================================');

  if (!isLocal) {
    if (process.env.DEPLOY_CONFIRM !== network) {
      throw new Error(`Refusing to deploy to "${network}" without DEPLOY_CONFIRM=${network}`);
    }
    console.log('Deploying in 15 seconds — Ctrl+C to cancel.');
    await delay(15_000);
  }

  // 1. Auction house -----------------------------------------------------------------------------
  let auctionHouse: MingoMartAuctionHouse;
  let deployBlock: number | null = null;
  if (existingHouse) {
    auctionHouse = (await ethers.getContractAt(AUCTION_HOUSE, existingHouse)) as unknown as MingoMartAuctionHouse;
    console.log(`Using the auction house:  ${existingHouse}`);
  } else {
    const AuctionHouse = await ethers.getContractFactory(AUCTION_HOUSE);
    auctionHouse = (await AuctionHouse.deploy(pointsAddress)) as MingoMartAuctionHouse;
    await auctionHouse.waitForDeployment();
    // Wait for a second block so the RPC's nodes all know the contract: a node that doesn't yet
    // estimates the next call's gas as if calling an empty address, and it runs out of gas
    const receipt = await auctionHouse.deploymentTransaction()!.wait(isLocal ? 1 : 2);
    deployBlock = receipt?.blockNumber ?? null;
    console.log(`Auction house deployed:   ${await auctionHouse.getAddress()}`);
  }
  const auctionHouseAddress = await auctionHouse.getAddress();

  // 2. Points role -------------------------------------------------------------------------------
  const points = (await ethers.getContractAt(POINTS, pointsAddress)) as unknown as PointsContract;
  const MANAGER_ROLE = await points.POINTS_MANAGER_ROLE();
  const ADMIN_ROLE = await points.DEFAULT_ADMIN_ROLE();
  const canGrant = await points.hasRole(ADMIN_ROLE, deployer.address);
  if (await points.hasRole(MANAGER_ROLE, auctionHouseAddress)) {
    console.log('The auction house already holds POINTS_MANAGER_ROLE');
  } else if (canGrant) {
    await (await points.grantRole(MANAGER_ROLE, auctionHouseAddress)).wait();
    console.log('Granted POINTS_MANAGER_ROLE to the auction house');
  } else {
    console.log('\n!! The deployer is not a Points admin, so the role was NOT granted. A Points admin must call:');
    console.log(`   Points(${pointsAddress}).grantRole(${MANAGER_ROLE}, ${auctionHouseAddress})`);
    console.log('   Until then every auction settlement with a fee will revert (a 0% fee is fine).\n');
  }

  // 3. Hand over ownership -----------------------------------------------------------------------
  if (newOwner && (await auctionHouse.owner()) !== newOwner) {
    await (await auctionHouse.transferOwnership(newOwner)).wait();
    console.log(`Ownership handed to ${newOwner}`);
  }

  // 4. Checks ------------------------------------------------------------------------------------
  console.log('\nChecks:');
  const expectedOwner = newOwner ?? deployer.address;
  await check(async () => (await auctionHouse.owner()) === expectedOwner, `auction house owner is ${expectedOwner}`);
  await check(async () => (await auctionHouse.pointsAddress()) === pointsAddress, 'auction house points address is set');
  await check(async () => (await auctionHouse.marketplaceFeeBps()) === BigInt(0), 'auction house fee starts at 0 bps');
  await check(async () => !(await auctionHouse.paused()), 'auction house is not paused');
  if (canGrant) await check(async () => await points.hasRole(MANAGER_ROLE, auctionHouseAddress), 'auction house holds POINTS_MANAGER_ROLE');

  // 5. Record: update the network's deployment record, keeping the old auction house's address ------
  if (!isInMemory) {
    const file = path.join(import.meta.dirname, '..', 'deployments', `mingomart-market.${network}.json`);
    const record = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { network, chainId: Number(chainId) };
    if (record.auctionHouse?.address && record.auctionHouse.address !== auctionHouseAddress) {
      record.previousAuctionHouses = [...(record.previousAuctionHouses ?? []), record.auctionHouse];
    }
    // Its own Points address: a replacement house may use a different one from the market's
    record.auctionHouse = {
      address: auctionHouseAddress,
      points: pointsAddress,
      deployBlock: deployBlock ?? (record.auctionHouse?.address === auctionHouseAddress ? record.auctionHouse.deployBlock : null),
      deployedAt: new Date().toISOString(),
      owner: expectedOwner,
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n');
    console.log(`\nDeployment record updated: ${path.relative(process.cwd(), file)}`);
  }

  console.log('\nIndexer env:');
  console.log(`  AUCTION_HOUSE_ADDRESS_L1=${auctionHouseAddress.toLowerCase()}`);
  console.log('Frontend environment:');
  console.log(`  auctionHouseAddress: '${auctionHouseAddress.toLowerCase()}'`);
  if (!isLocal) {
    console.log('\nVerify with:');
    console.log(`  yarn hardhat verify etherscan --network ${network} --contract ${AUCTION_HOUSE} ${auctionHouseAddress} ${pointsAddress}`);
  }

  const spent = startBalance - (await ethers.provider.getBalance(deployer.address));
  console.log(`\nSpent ${ethers.formatEther(spent)} ETH`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
