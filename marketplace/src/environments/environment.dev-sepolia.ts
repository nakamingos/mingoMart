import { appConfig } from './app';
import { Environment } from './environment.interface';

export const environment: Environment = {
  ...appConfig,

  env: 'dev-sepolia',
  production: false,
  chainId: 11155111,

  // rpcHttpProvider: 'http://geth.sepolia-geth.dappnode:8545',
  // rpcHttpProvider: 'https://eth-sepolia.g.alchemy.com/v2/x2AuxbdXhBrm8feuu1FYM',
  rpcHttpProvider: 'https://ethereum-sepolia-rpc.publicnode.com',
  explorerUrl: 'https://sepolia.etherscan.io',
  externalMarketUrl: 'https://sepolia.ethscriptions.com',

  magmaRpcHttpProvider: 'https://turbo.magma-rpc.com',

  pointsAddress: '0x2Acc83930eAcbb91dE7cfB0DaBaac5Faf02450A6'.toLowerCase(),
  donationsAddress: '0x26e8fd77346b4b006c5df61f9706581933560f12'.toLowerCase(),
  marketAddress: '0x7D5897f180fB74Fb47FaBf654FE369D2B71bbdBe'.toLowerCase(),
  marketAddressL2: '0x005918E10Ed039807a62c564C72D527BaB15c987'.toLowerCase(),
  bridgeAddress: '0x1565f60D2469F18bBCc96B2C29220412F2Fe98Bd'.toLowerCase(),
  bridgeAddressL2: '0x2A953aA14e986b0595A0c5201dD267391BF7d39d'.toLowerCase(),
  auctionHouseAddress: '0x44cC3271a8442AFE5a3fa05ed77767B4B31577DC'.toLowerCase(),

  // relayUrl: 'https://relay-sepolia.mingomart.nakamingos.io',
  relayUrl: 'http://localhost:3069',
  staticUrl: 'https://oafirqjkcmgmjononxiy.supabase.co/storage/v1/object/public',

  supabaseUrl: 'https://oafirqjkcmgmjononxiy.supabase.co',
  supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9hZmlycWprY21nbWpvbm9ueGl5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NjkxMjIsImV4cCI6MjA3OTEyOTEyMn0.lbss8jaxkY3TT5fY9D0Gy69oZw9xkIw04CxBPq7HwL4',
  // supabaseUrl: 'http://10.0.0.73:54321',
  // supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0',
};
