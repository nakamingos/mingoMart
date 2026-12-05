/**
 * Deploys Mingo Mart: Points (optional), the fixed-price market (the MingoMartMarket implementation
 * and the MingoMartMarketProxy that fronts it) and the MingoMartAuctionHouse, then grants the market
 * and the auction house POINTS_MANAGER_ROLE and checks the result.
 *
 * Usage:
 *   yarn hardhat run scripts/deploy-mingomart-market.ts --network <network>
 *
 * Env (all optional):
 *   POINTS_ADDRESS   Reuse an existing V1MingoMart Points contract instead of deploying one.
 *   MARKET_VERSION   contractVersion passed to initialize (default 1).
 *   NEW_OWNER        Hand everything to this address after deploying (e.g. a Safe): market and
 *                    auction house ownership, the ProxyAdmin (upgrade rights) and, for a Points
 *                    contract deployed here, its admin role. The deployer's roles are renounced.
 *                    Must not be the deployer (leave it unset to keep ownership).
 *   DEPLOY_CONFIRM   Required on any non-local network; must equal the network name.
 *
 * Safety notes (why it's done this way):
 * - The latest implementation is deployed directly at version 1; there is no upgrade history.
 * - The auction house is not upgradeable: its Points address is set in its constructor (changeable
 *   later by its owner). It needs POINTS_MANAGER_ROLE before a fee is turned on, or every settlement
 *   with a fee reverts, so the role is granted here while the deployer is still a Points admin.
 * - MingoMartMarketProxy runs initialize() inside its own constructor, so the proxy is never left
 *   uninitialised (no one can front-run initialize). Its ProxyAdmin is created owned by the deployer.
 * - The implementation's constructor calls _disableInitializers(); this script checks that both the
 *   proxy and the implementation reject a second initialize().
 * - The implementation is checked with OpenZeppelin's upgrade-safety validation before deploying, and
 *   the proxy is registered with the upgrades plugin (forceImport), so later upgrades can be checked
 *   against this storage layout.
 * - Everything that can be checked is checked before the first transaction (NEW_OWNER, a reused
 *   Points contract, an existing deployment record).
 * - The deployment record is written after every step, marked "status": "in progress" until the
 *   end, so if a step fails the addresses deployed so far are on disk. On a live network the script
 *   refuses to run while a record exists: finish a failed deploy by hand from that record (or move
 *   it aside to start again) rather than deploying a second set.
 */
import fs from 'fs';
import path from 'path';
import hre from 'hardhat';
import { upgrades as upgradesFor } from '@openzeppelin/hardhat-upgrades';
import type { MingoMartAuctionHouse, MingoMartMarket, Points as PointsContract } from '../typechain-types/index.js';

// One connection for the whole run (--network picks it; in-memory chain by default)
const connection = await hre.network.create();
const { ethers } = connection;
const upgrades = await upgradesFor(hre, connection);

const MARKET = 'contracts/V1MingoMart/MingoMartMarket.sol:MingoMartMarket';
const POINTS = 'contracts/V1MingoMart/Points.sol:Points';
const PROXY = 'contracts/V1MingoMart/MingoMartProxy.sol:MingoMartMarketProxy';
const AUCTION_HOUSE = 'contracts/V1MingoMart/MingoMartAuctionHouse.sol:MingoMartAuctionHouse';
// The implementation's only constructor code is _disableInitializers(), which is the safe pattern.
const UPGRADE_OPTS = { kind: 'transparent' as const, unsafeAllow: ['constructor' as const] };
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

/** Expects `call` to revert with InvalidInitialization. */
async function expectInitializeReverts(label: string, call: () => Promise<unknown>) {
  try {
    await call();
  } catch (error: any) {
    const text = `${error?.message ?? ''} ${error?.data ?? ''}`;
    // InvalidInitialization() selector
    if (text.includes('InvalidInitialization') || text.includes('0xf92ee8a9')) return;
    throw new Error(`${label}: initialize reverted for an unexpected reason: ${error?.message}`);
  }
  throw new Error(`${label}: initialize() did NOT revert — contract can be (re)initialised!`);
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
  const startBlock = await ethers.provider.getBlockNumber();
  // Not by name alone: a `localhost` node on another chain ID (e.g. a mainnet RPC) is not local
  const isLocal = isInMemory || (network === 'localhost' && chainId === LOCAL_CHAIN_ID);
  checkAttempts = isLocal ? 1 : 6;

  const existingPoints = envAddress('POINTS_ADDRESS');
  const newOwner = envAddress('NEW_OWNER');
  const version = BigInt(process.env.MARKET_VERSION || '1');

  // Preflight: nothing below sends a transaction ---------------------------------------------------
  // Handing to the deployer would grant it the Points admin role it already has, then renounce it,
  // leaving Points with no admin at all.
  if (newOwner === deployer.address) {
    throw new Error('NEW_OWNER is the deployer: leave NEW_OWNER unset to keep ownership');
  }
  if (existingPoints) {
    if ((await ethers.provider.getCode(existingPoints)) === '0x') {
      throw new Error(`POINTS_ADDRESS ${existingPoints} has no contract on ${network}`);
    }
    const reused = (await ethers.getContractAt(POINTS, existingPoints)) as unknown as PointsContract;
    try {
      await reused.POINTS_MANAGER_ROLE();
    } catch {
      throw new Error(`POINTS_ADDRESS ${existingPoints} doesn't look like a Points contract`);
    }
  }
  const recordFile = path.join(import.meta.dirname, '..', 'deployments', `mingomart-market.${network}.json`);
  if (!isLocal && fs.existsSync(recordFile)) {
    throw new Error(
      `${path.relative(process.cwd(), recordFile)} already exists. If it's from a deploy that failed partway, ` +
      'finish that one from the record instead of deploying again; to start over, move the file aside first.'
    );
  }
  // Written after each step (see the notes at the top); the in-memory chain leaves no record
  const record: Record<string, any> = {
    status: 'in progress',
    network,
    chainId: Number(chainId),
    deployer: deployer.address,
    owner: newOwner ?? deployer.address,
    contractVersion: Number(version),
  };
  const saveRecord = (step: string) => {
    record.lastStep = step;
    if (isInMemory) return;
    fs.mkdirSync(path.dirname(recordFile), { recursive: true });
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
  };

  console.log('=====================================================================');
  console.log(`Network:   ${network} (chainId ${chainId})`);
  console.log(`Deployer:  ${deployer.address} (${ethers.formatEther(startBalance)} ETH)`);
  console.log(`Points:    ${existingPoints ?? 'deploy a new one'}`);
  console.log(`Version:   ${version}`);
  console.log(`New owner: ${newOwner ?? '(none — deployer keeps ownership)'}`);
  console.log('=====================================================================');

  if (!isLocal) {
    if (process.env.DEPLOY_CONFIRM !== network) {
      throw new Error(`Refusing to deploy to "${network}" without DEPLOY_CONFIRM=${network}`);
    }
    console.log('Deploying in 15 seconds — Ctrl+C to cancel.');
    await delay(15_000);
  }

  // 1. Points ----------------------------------------------------------------------------------
  const Points = await ethers.getContractFactory(POINTS);
  let points: PointsContract;
  let deployedPoints = false;
  if (existingPoints) {
    points = Points.attach(existingPoints) as PointsContract;
  } else {
    points = (await Points.deploy()) as PointsContract;
    await points.waitForDeployment();
    deployedPoints = true;
    console.log(`Points deployed:          ${await points.getAddress()}`);
  }
  const pointsAddress = await points.getAddress();
  record.points = { address: pointsAddress, deployedHere: deployedPoints };
  saveRecord('points');

  // 2. Market (implementation + proxy, initialised in the proxy constructor) -------------------
  const Market = await ethers.getContractFactory(MARKET);
  await upgrades.validateImplementation(Market, UPGRADE_OPTS);

  const implementation = (await Market.deploy()) as MingoMartMarket;
  await implementation.waitForDeployment();
  const implementationAddress = await implementation.getAddress();
  record.market = { implementation: implementationAddress };
  saveRecord('market implementation');

  const Proxy = await ethers.getContractFactory(PROXY);
  const proxy = await Proxy.deploy(implementationAddress, version, pointsAddress);
  await proxy.waitForDeployment();
  const marketAddress = await proxy.getAddress();
  // Two confirmations on live networks, so every node behind the RPC knows the contract before we
  // call it (a node that doesn't estimates gas as if for an empty address, and the call runs out of gas)
  const confirmations = isLocal ? 1 : 2;
  const deployReceipt = await proxy.deploymentTransaction()!.wait(confirmations);
  const market = Market.attach(marketAddress) as MingoMartMarket;
  const proxyAdminAddress = await upgrades.erc1967.getAdminAddress(marketAddress);
  record.market = {
    proxy: marketAddress,
    implementation: implementationAddress,
    proxyAdmin: proxyAdminAddress,
    deployBlock: deployReceipt?.blockNumber ?? null,
  };
  saveRecord('market proxy');

  // Record the proxy in the upgrades plugin's manifest (.openzeppelin/) for future upgrade checks.
  await upgrades.forceImport(marketAddress, Market, UPGRADE_OPTS);
  console.log(`Market proxy deployed:    ${marketAddress}`);
  console.log(`Market implementation:    ${implementationAddress}`);
  console.log(`ProxyAdmin:               ${proxyAdminAddress}`);

  // 3. Auction house -----------------------------------------------------------------------------
  const AuctionHouse = await ethers.getContractFactory(AUCTION_HOUSE);
  const auctionHouse = (await AuctionHouse.deploy(pointsAddress)) as MingoMartAuctionHouse;
  await auctionHouse.waitForDeployment();
  const auctionHouseAddress = await auctionHouse.getAddress();
  const auctionReceipt = await auctionHouse.deploymentTransaction()!.wait(confirmations);
  console.log(`Auction house deployed:   ${auctionHouseAddress}`);
  record.auctionHouse = {
    address: auctionHouseAddress,
    points: pointsAddress,
    deployBlock: auctionReceipt?.blockNumber ?? null,
  };
  saveRecord('auction house');

  // 4. Points roles ------------------------------------------------------------------------------
  const MANAGER_ROLE = await points.POINTS_MANAGER_ROLE();
  const ADMIN_ROLE = await points.DEFAULT_ADMIN_ROLE();
  const canGrant = await points.hasRole(ADMIN_ROLE, deployer.address);
  if (canGrant) {
    await (await points.grantRole(MANAGER_ROLE, marketAddress)).wait();
    await (await points.grantRole(MANAGER_ROLE, auctionHouseAddress)).wait();
    console.log('Granted POINTS_MANAGER_ROLE to the market proxy and the auction house');
    saveRecord('points roles');
  } else {
    console.log('\n!! Deployer is not a Points admin, so the roles were NOT granted. A Points admin must call:');
    console.log(`   Points(${pointsAddress}).grantRole(${MANAGER_ROLE}, ${marketAddress})`);
    console.log(`   Points(${pointsAddress}).grantRole(${MANAGER_ROLE}, ${auctionHouseAddress})`);
    console.log('   Until then every sale and auction settlement with a fee will revert.\n');
  }

  // 5. Hand over ownership -----------------------------------------------------------------------
  const proxyAdmin = await ethers.getContractAt(
    ['function owner() view returns (address)', 'function transferOwnership(address newOwner)'],
    proxyAdminAddress
  );
  if (newOwner) {
    await (await market.transferOwnership(newOwner)).wait();
    await (await proxyAdmin.transferOwnership(newOwner)).wait();
    await (await auctionHouse.transferOwnership(newOwner)).wait();
    if (deployedPoints) {
      await (await points.grantRole(ADMIN_ROLE, newOwner)).wait();
      // Never renounce until the new owner is confirmed as admin, or Points could end up with none
      await check(async () => await points.hasRole(ADMIN_ROLE, newOwner), `${newOwner} is a Points admin`);
      await (await points.renounceRole(MANAGER_ROLE, deployer.address)).wait();
      await (await points.renounceRole(ADMIN_ROLE, deployer.address)).wait();
    }
    console.log(`Ownership handed to ${newOwner}`);
    saveRecord('ownership handed over');
  }

  // 6. Checks ------------------------------------------------------------------------------------
  console.log('\nChecks:');
  const expectedOwner = newOwner ?? deployer.address;
  await check(async () =>
    (await upgrades.erc1967.getImplementationAddress(marketAddress)) === implementationAddress,
    'proxy points at the deployed implementation'
  );
  await check(async () => (await market.owner()) === expectedOwner, `market owner is ${expectedOwner}`);
  await check(async () => (await proxyAdmin.owner()) === expectedOwner, `ProxyAdmin (upgrade rights) owner is ${expectedOwner}`);
  await check(async () => (await market.contractVersion()) === version, `contractVersion is ${version}`);
  await check(async () => (await market.pointsAddress()) === pointsAddress, 'market points address is set');
  await check(async () => (await market.marketplaceFeeBps()) === BigInt(0), 'marketplace fee starts at 0 bps');
  await check(async () => !(await market.paused()), 'market is not paused');
  if (canGrant) await check(async () => await points.hasRole(MANAGER_ROLE, marketAddress), 'market proxy holds POINTS_MANAGER_ROLE');
  await check(async () => (await auctionHouse.owner()) === expectedOwner, `auction house owner is ${expectedOwner}`);
  await check(async () => (await auctionHouse.pointsAddress()) === pointsAddress, 'auction house points address is set');
  await check(async () => (await auctionHouse.marketplaceFeeBps()) === BigInt(0), 'auction house fee starts at 0 bps');
  await check(async () => !(await auctionHouse.paused()), 'auction house is not paused');
  if (canGrant) {
    await check(async () => await points.hasRole(MANAGER_ROLE, auctionHouseAddress), 'auction house holds POINTS_MANAGER_ROLE');
  }
  if (deployedPoints) {
    await check(async () => await points.hasRole(ADMIN_ROLE, expectedOwner), `Points admin is ${expectedOwner}`);
    if (newOwner) {
      await check(async () => !(await points.hasRole(ADMIN_ROLE, deployer.address)), 'deployer no longer a Points admin');
      await check(async () => !(await points.hasRole(MANAGER_ROLE, deployer.address)), 'deployer no longer a Points manager');
    }
  }
  // Throws if the proxy isn't registered in the manifest or the layout check can't run.
  await upgrades.validateUpgrade(marketAddress, Market, UPGRADE_OPTS);
  console.log('  ✓ proxy is registered with the upgrades plugin (future upgrades can be validated)');
  await expectInitializeReverts('proxy', () => market.initialize.staticCall(version, pointsAddress));
  console.log('  ✓ proxy rejects a second initialize()');
  await expectInitializeReverts('implementation', () => implementation.initialize.staticCall(version, pointsAddress));
  console.log('  ✓ implementation rejects initialize() (initializers disabled)');

  // 7. Record: complete ----------------------------------------------------------------------------
  delete record.status;
  delete record.lastStep;
  record.deployedAt = new Date().toISOString();
  if (!isInMemory) {
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2) + '\n');
    console.log(`\nDeployment record written to ${path.relative(process.cwd(), recordFile)}`);
  }

  console.log('\nIndexer env:');
  console.log(`  MARKET_ADDRESS_L1=${marketAddress.toLowerCase()}`);
  console.log(`  AUCTION_HOUSE_ADDRESS_L1=${auctionHouseAddress.toLowerCase()}`);
  console.log(`  POINTS_ADDRESS_L1=${pointsAddress.toLowerCase()}`);
  console.log('Frontend environment:');
  console.log(`  marketAddress: '${marketAddress.toLowerCase()}'`);
  console.log(`  auctionHouseAddress: '${auctionHouseAddress.toLowerCase()}'`);
  console.log(`  pointsAddress: '${pointsAddress.toLowerCase()}'`);
  if (!isLocal) {
    // One explorer at a time: plain `hardhat verify` on the proxy's address is taken over by the
    // OpenZeppelin upgrades plugin, which applies --contract to the implementation and fails.
    const verifyCommands = [
      ...(deployedPoints ? [`--contract ${POINTS} ${pointsAddress}`] : []),
      `--contract ${MARKET} ${implementationAddress}`,
      `--contract ${PROXY} ${marketAddress} ${implementationAddress} ${version} ${pointsAddress}`,
      `--contract ${AUCTION_HOUSE} ${auctionHouseAddress} ${pointsAddress}`,
    ];
    console.log('\nVerify with (run the same lines with sourcify and blockscout in place of etherscan for those explorers):');
    for (const args of verifyCommands) console.log(`  yarn hardhat verify etherscan --network ${network} ${args}`);
    console.log('  (The ProxyAdmin is created by the proxy; Etherscan usually matches it to OpenZeppelin\'s source.)');
  }

  const spent = startBalance - (await ethers.provider.getBalance(deployer.address));
  console.log(`\nDeployer spent ${ethers.formatEther(spent)} ETH on gas.`);
  if (isInMemory) {
    // Every block here is ours, so this is the whole deploy's gas: multiply by a gas price to budget it.
    let gasUsed = 0n;
    for (let n = startBlock + 1; n <= (await ethers.provider.getBlockNumber()); n++) {
      gasUsed += (await ethers.provider.getBlock(n))!.gasUsed;
    }
    console.log(`Total gas used: ${gasUsed.toLocaleString()}`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
