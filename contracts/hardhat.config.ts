import { configVariable, defineConfig } from 'hardhat/config';

import hardhatEthers from '@nomicfoundation/hardhat-ethers';
import hardhatEthersChaiMatchers from '@nomicfoundation/hardhat-ethers-chai-matchers';
import hardhatKeystore from '@nomicfoundation/hardhat-keystore';
import hardhatMocha from '@nomicfoundation/hardhat-mocha';
import hardhatTypechain from '@nomicfoundation/hardhat-typechain';
import hardhatVerify from '@nomicfoundation/hardhat-verify';
import hardhatUpgrades from '@openzeppelin/hardhat-upgrades';

import dotenv from 'dotenv';
dotenv.config();

// evmVersion is set explicitly: Hardhat 2 always compiled for paris, while Hardhat 3 uses each
// compiler's own default, which would change the bytecode.
const settings = {
  optimizer: { enabled: true, runs: 200 },
  evmVersion: 'paris',
};

// Both build profiles use this, so their bytecode is identical. `hardhat run` deploys the default
// build but `hardhat verify` checks against production, and by default those differ: the
// auto-generated production profile drops our settings (including evmVersion), and it alone
// compiles each contract separately (isolated), which changes the metadata hash.
const buildProfile = {
  isolated: true,
  compilers: [
    { version: '0.8.20', settings },
    { version: '0.8.28', settings },
  ],
};

/**
 * configVariable() values are read only when a network or verification needs them: from the
 * encrypted keystore (`npx hardhat keystore set MAINNET_PK`) or from the environment / .env.
 * Private keys are stored without the 0x prefix.
 */
export default defineConfig({
  plugins: [
    hardhatEthers,
    hardhatEthersChaiMatchers,
    hardhatKeystore,
    hardhatMocha,
    hardhatTypechain,
    hardhatVerify,
    hardhatUpgrades,
  ],
  solidity: {
    profiles: {
      default: buildProfile,
      production: buildProfile,
    },
  },
  paths: {
    sources: './contracts/V1MingoMart',
    // The older tests directly in test/ target contracts outside `sources` and predate Hardhat 3.
    tests: { mocha: './test/V1MingoMart' },
    cache: './cache',
    artifacts: './artifacts',
  },
  typechain: {
    outDir: './typechain-types',
  },
  networks: {
    // In-memory chain used when no --network is given
    default: { type: 'edr-simulated', chainType: 'l1', chainId: 1337 },
    // `npx hardhat node`
    node: { type: 'edr-simulated', chainType: 'l1', chainId: 1337 },
    // chainId makes Hardhat refuse to send anything if the RPC is for a different chain
    mainnet: {
      type: 'http',
      chainType: 'l1',
      chainId: 1,
      url: configVariable('MAINNET_RPC_URL'),
      accounts: [configVariable('MAINNET_PK', '0x{variable}')],
    },
    sepolia: {
      type: 'http',
      chainType: 'l1',
      chainId: 11155111,
      url: configVariable('SEPOLIA_RPC_URL'),
      accounts: [configVariable('SEPOLIA_PK', '0x{variable}')],
    },
  },
  verify: {
    etherscan: {
      apiKey: configVariable('ETHERSCAN_API_KEY'),
    },
  },
});
