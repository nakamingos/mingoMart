-- Mingo Mart's own escrow contracts, deployed to mainnet on 2026-12-05 (block 26,566,671;
-- contracts/deployments/mingomart-market.mainnet.json). Items either one holds belong to whoever
-- deposited them, and deposits into them are hidden from activity, like every other venue's.
--
-- The addresses are the same as the Sepolia rehearsal's: the same deployer, starting from nonce 0.

INSERT INTO public.escrow_contracts (address, venue) VALUES
  ('0x7d5897f180fb74fb47fabf654fe369d2b71bbdbe', 'mingomart-market'),   -- MingoMartMarketProxy
  ('0xdd5e5766c65b6446e5c58c617e53a6e9906682d4', 'mingomart-auction');  -- MingoMartAuctionHouse
