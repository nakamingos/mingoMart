-- Recognize Floored's market (floored.app) as another market's escrow. Items it holds then belong
-- to their depositors on profiles, and deposits are hidden from activity.
INSERT INTO public.escrow_contracts (address, venue) VALUES
  ('0x690d2bba571b9765e44951aca58aba44ca890af3', 'floored-market');
