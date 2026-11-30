# Mingo Mart contracts

Hardhat 3 project. The active contracts are in `contracts/V1MingoMart`.

```shell
yarn install
yarn hardhat build
yarn hardhat test
yarn hardhat node    # local chain (ID 1337) on port 8545

# Practice deploy on an in-memory chain
yarn hardhat run scripts/deploy-mingomart-market.ts
```

For real networks, see the comment at the top of `scripts/deploy-mingomart-market.ts` and
`.env.example`. Keep private keys in Hardhat's encrypted keystore:

```shell
yarn hardhat keystore set MAINNET_PK
```
