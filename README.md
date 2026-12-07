# Mingo Mart Monorepo

![Static Badge](https://img.shields.io/badge/100%25-MINGO-green) [![X (formerly Twitter) Follow](https://img.shields.io/twitter/follow/nomorelabs?style=social)](https://twitter.com/nomorelabs)

Mingo Mart is an open source platform for trading ethscriptions on the Ethereum blockchain. The project consists of three main components: a marketplace frontend, smart contracts, and an indexer service.

## ⚠️ Disclaimer

IMPORTANT: The smart contracts in this repository are experimental and have not been audited. They come with absolutely no security guarantees. The contracts and other parts of the codebase are not guaranteed to be secure and should be considered experimental in nature. The code can change at any time without prior notice. Users interact with this codebase entirely at their own risk.

## Project Structure

The repository is organized into three main directories:

### 1. Marketplace (`/marketplace`)
An Angular-based frontend application that provides an interface for:

- **Marketplace Features**:
  - Buy, sell & trade curated ethscription collections
  - Advanced filtering and search capabilities
  - Real-time price tracking and market data

- **Social Features**:
  - In-app chat system
  - Comments and discussions
  - User activity tracking
  - Leaderboard system
  - Notifications system

- **Technical Features**:
  - Progressive Web App (PWA) support
  - GraphQL integration
  - State management system
  - Custom pipes and directives

### 2. Contracts (`/contracts`)
Smart contracts written in Solidity that power the Mingo Mart ecosystem:
- Core marketplace functionality
- Bridge contracts for cross-chain operations
- Utility contracts for points and rewards
- Governance and administration features

Built with:
- Hardhat development environment
- OpenZeppelin contracts
- Comprehensive test suite
- Deployment scripts

### 3. Indexer (`/indexer`)
A NestJS-based backend service that:
- Indexes and processes ethscriptions following the [Ethscriptions Protocol](https://ethscriptions.com)
- Tracks marketplace events and activities
- Manages real-time data synchronization
- Provides API endpoints for the marketplace

Key features:
- Protocol-compliant ethscription processing
- Real-time block processing
- Queue-based event handling
- Bridge operation support
- WebSocket notifications

### 4. Supabase (`/supabase`)
Contains the database schema and configuration for the project's PostgreSQL database:

- **Database Schema**:
  - Tables for ethscriptions, listings, bids, auctions, and collections
  - Separate tables for mainnet and sepolia testnet
  - User management and authentication tables
  - Event tracking and activity logs
  - Leaderboard and points system

- **Stored Procedures**:
  - Functions for fetching ethscriptions with listings and bids
  - Pagination and filtering utilities
  - Volume and sales calculations
  - User activity tracking
  - Address verification and holder checks

- **Configuration**:
  - Database configuration settings
  - Migration scripts
  - Data seeding utilities

## Getting Started

### Prerequisites
- Node.js 26 (`nvm use` reads `.nvmrc`)
- Yarn: any global Yarn 1.22+ (`npm install -g yarn`). It runs the Yarn 4 release in `.yarn/releases`.
- Redis (for indexer)
- Supabase (for data storage)

### Development Setup

1. Clone the repository
2. Install dependencies for each component:
   ```bash
   # Marketplace
   cd marketplace
   yarn install

   # Contracts
   cd ../contracts
   yarn install

   # Indexer
   cd ../indexer
   yarn install
   ```

3. Configure environment variables:
   - Copy `.env.example` to `.env` in each directory
   - Update with your specific configuration

4. Start development servers:
   ```bash
   # Marketplace
   cd marketplace
   yarn start:mainnet # or yarn start:sepolia

   # Indexer
   cd ../indexer
   yarn start:mainnet # or yarn start:sepolia, yarn start:localhost
   ```

## Deployment

Each component has its own deployment process:

### Marketplace
```bash
cd marketplace
yarn wrangler login        # once
yarn deploy:pages preview  # preview URL
yarn deploy:pages          # production (Cloudflare Pages)
```
Link previews: `marketplace/functions/[[path]].ts` (a Pages function) answers link-preview bots on
item and collection pages with the relay's card page (`/cards/...`). `marketplace/public/_routes.json`
keeps static files away from it. Add `?og-preview` to a page URL to see what bots get.

### Contracts
```bash
cd contracts
DEPLOY_CONFIRM=<network> yarn hardhat run --network <network> scripts/deploy-mingomart-market.ts
```
See the comment at the top of the script for its options, and `contracts/.env.example` for keys.

### Indexer
Runs with Docker Compose on a server. See [indexer/deploy/README.md](indexer/deploy/README.md).

## Contributing

1. Fork the repository
2. Create your feature branch
3. Commit your changes
4. Push to the branch
5. Create a Pull Request

## License

This project is licensed under the [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) license - see the LICENSE file for details.

## Resources

- [Ethscriptions Protocol](https://ethscriptions.com)
- [Twitter](https://twitter.com/nomorelabs)
