-- Volume, sale counts and top sales counted most escrow-market sales twice.
--
-- They count sale events (HashBought) and also transfers that carried ETH, so that direct sales
-- (ETH sent along with a transfer) are included. But a market sale is also a transfer: the market
-- sends the item to the buyer in the same transaction the buyer pays in, so that transfer carries
-- the price too. Before this, about 10,000 sales on mainnet were counted once as the sale and again
-- as its transfer.
--
-- A transfer now counts only when its transaction has no sale event for the same item. The lookup
-- uses events_type_hash_id_block_timestamp_tx_id_idx (an item's sale has the transfer's timestamp).

CREATE OR REPLACE FUNCTION public.get_total_volume(
    start_date timestamp with time zone DEFAULT (CURRENT_TIMESTAMP - '30 days'::interval),
    end_date timestamp with time zone DEFAULT CURRENT_TIMESTAMP,
    slug_filter text DEFAULT NULL::text
) RETURNS TABLE(volume numeric, sales bigint)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT
        COALESCE(SUM(e."value"::numeric / 1e18), 0) AS volume,
        COALESCE(COUNT(*), 0) AS sales
    FROM public.events e
    INNER JOIN public.ethscriptions es ON e."hashId" = es."hashId"
    WHERE
        (
            e.type = 'HashBought'
            OR (
                e.type = 'transfer'
                AND e."value"::numeric != 0
                AND NOT EXISTS (
                    SELECT 1 FROM public.events s
                    WHERE s.type = 'HashBought'
                      AND s."hashId" = e."hashId"
                      AND s."blockTimestamp" = e."blockTimestamp"
                      AND s."txHash" = e."txHash"
                )
            )
        )
        AND e."blockTimestamp" BETWEEN start_date AND end_date
        AND (slug_filter IS NULL OR es.slug = slug_filter);
END;
$function$;

CREATE OR REPLACE FUNCTION public.fetch_top_sales(
    p_limit integer DEFAULT 100,
    p_slug text DEFAULT NULL::text
) RETURNS TABLE("hashId" text, "tokenId" bigint, value numeric, "from" text, "to" text, "blockTimestamp" timestamp with time zone, "txHash" text, slug text, type text)
 LANGUAGE plpgsql
AS $function$
BEGIN
    RETURN QUERY
    SELECT
        e."hashId",
        es."tokenId",
        e."value"::numeric / 1e18 as "value",
        e."from",
        e."to",
        e."blockTimestamp",
        e."txHash",
        es.slug,
        e.type
    FROM public.events e
    INNER JOIN public.ethscriptions es ON e."hashId" = es."hashId"
    WHERE
        (
            e.type = 'HashBought'
            OR (
                e.type = 'transfer'
                AND e."value"::numeric != 0
                AND NOT EXISTS (
                    SELECT 1 FROM public.events s
                    WHERE s.type = 'HashBought'
                      AND s."hashId" = e."hashId"
                      AND s."blockTimestamp" = e."blockTimestamp"
                      AND s."txHash" = e."txHash"
                )
            )
        )
        AND (p_slug IS NULL OR es.slug = p_slug)
    ORDER BY e."value"::numeric DESC
    LIMIT p_limit;
END;
$function$;
