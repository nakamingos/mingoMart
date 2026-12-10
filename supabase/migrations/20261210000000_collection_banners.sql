-- Each collection's banner (the banner_image in its metadata file), shown on its link preview card.
-- Darknezz's banner is a single pixel: its card shows the site's poster instead.
UPDATE collections SET "posterHashId" = v.banner
FROM (VALUES
  ('nakamingos', '0x9519efff046d8e02be2f1bd113c209928285bb538e4113eaa3d7ac4605a82b5c'),
  ('misprint-mingos', '0xd8fe14040520c188fb4b4b96c4c3940888611ddaaaa17cd4fdf23da5ce8a1a5c'),
  ('call-data-comrades', '0x5e88b218f966acfba72553d4ef44bdcda7d2787757db2db60937d9262b937993'),
  ('comrades-of-the-dead', '0xfb0bbe06d4b502147dcd708fe4356d8ce2aba641e7682ebe24fd3704831be561'),
  ('nml-death-certificates', '0x85e09c12b259a630be9a6a3dc99e1e4165b7deda45e0ccde2df9a5fb2d0050d7'),
  ('24px', '0x1664f02cf5b7d7758dca0c54a827097aa5983991f3176ff9a8059fe2ffe87e78'),
  ('letterpunks', '0x0a9c0bfa6fe79393750621719ddfea9ce9b6c1df01161c5a6d0bd75fcfc99bdc'),
  ('ethereum-punks', '0xf82ad800e0e2132db6f8ddac802540bf970a03e50d94704495ab87fe200e8fe4'),
  ('moonbirds', '0x63182de3445429e175f5b3b8f6e471626869787e7dde96c69e4f4a87b8c993b7'),
  ('scribed-bricks', '0xcee8deecb247c852be278a20e7f3a51a23a9d2a8a18715c8b71b3363d90a0109'),
  ('darknezz', '0xf0dc5a29ff1ceb59e978c54db1577a7ebd235497eae638baaf58028818f9c2af')
) AS v(slug, banner)
WHERE collections.slug = v.slug;
