/**
 * Link previews. When Discord, X, Telegram and other link-preview bots fetch an item or collection
 * page, answer with the relay's card page (/cards/...: title, and a 1200×630 card image), instead
 * of the site's generic tags and poster. Everyone else gets the site as usual.
 *
 * public/_routes.json keeps static files (anything with an extension) away from this function, so
 * only page loads count toward the daily Functions limit.
 *
 * X's bot gets X's own version of the card (?for=x; see the relay's ImageService), and X chat,
 * whose previews ask as exactly "WhatsApp/2" (WhatsApp itself sends its full version), gets
 * ?for=xchat.
 *
 * Add ?og-preview to a page's URL to see what the bots get, ?og-preview=x for X's version or
 * ?og-preview=xchat for X chat's.
 */

interface Context {
  request: Request;
  env: { RELAY_URL?: string };
  next: () => Promise<Response>;
}

const RELAY_URL = 'https://relay.mingomart.nakamingos.io';

/** Bots usually give up after a few seconds; the site's generic tags are better than nothing */
const RELAY_TIMEOUT_MS = 6000;

const PREVIEW_BOTS = [
  'discordbot',
  'twitterbot',
  'facebookexternalhit',
  'facebookcatalog',
  'meta-externalagent',
  'telegrambot',
  'whatsapp',
  'slackbot',
  'linkedinbot',
  'redditbot',
  'skypeuripreview',
  'snapchat',
  'pinterest',
  'applebot',
  'iframely',
  'embedly',
  'mastodon',
  'bluesky',
  'signal',
  'vkshare',
  'googlebot',
  'bingbot',
];

const HASH_ID = /^0x[0-9a-fA-F]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const NOT_COLLECTIONS = new Set(['admin', 'details', 'market', 'curated']);

/**
 * Crawlers that render the whole app and ignore robots.txt. Reflectionbot crawled every item,
 * trait-filter and wallet page around the clock in Dec 2026, most of the database's traffic. They
 * may read the home page, collection pages (/<slug>, or the old /curated/<slug> that redirects
 * there) and the item pages of items in our collections (/details/<hashId>), without a query
 * string; anything else (trait filters, wallets, items outside our collections, whose pages ask
 * the ethscriptions APIs) gets a 403 before the app (and its queries) loads. public/robots.txt
 * says the same, as far as it can.
 */
const LIMITED_CRAWLERS = ['reflectionbot'];

/** The site's public API key and host (the same ones the app ships), to tell our items from others */
const SUPABASE_URL = 'https://oafirqjkcmgmjononxiy.supabase.co';
const SUPABASE_PUBLIC_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9hZmlycWprY21nbWpvbm9ueGl5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjM3NjkxMjIsImV4cCI6MjA3OTEyOTEyMn0.lbss8jaxkY3TT5fY9D0Gy69oZw9xkIw04CxBPq7HwL4';

export const onRequest = async ({ request, env, next }: Context): Promise<Response> => {
  const url = new URL(request.url);
  const userAgent = (request.headers.get('user-agent') ?? '').toLowerCase();

  if (LIMITED_CRAWLERS.some((bot) => userAgent.includes(bot)) && (url.search || !(await isCrawlerPage(url.pathname)))) {
    return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain; charset=UTF-8' } });
  }

  if (request.method !== 'GET' && request.method !== 'HEAD') return next();

  const isBot = PREVIEW_BOTS.some((bot) => userAgent.includes(bot)) || url.searchParams.has('og-preview');
  if (!isBot) return next();

  const cardPath = cardPathFor(url.pathname);
  if (!cardPath) return next();
  const preview = url.searchParams.get('og-preview');
  const variant = userAgent.includes('twitterbot') || preview === 'x' ? 'x'
    : userAgent.trim() === 'whatsapp/2' || preview === 'xchat' ? 'xchat'
    : null;

  try {
    const response = await fetch(`${env.RELAY_URL || RELAY_URL}${cardPath}${variant ? `?for=${variant}` : ''}`, {
      headers: { 'user-agent': 'MingoMart-LinkPreview/1.0' },
      signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit);
    if (!response.ok) return next();

    return new Response(request.method === 'HEAD' ? null : await response.text(), {
      headers: {
        'content-type': 'text/html; charset=UTF-8',
        'cache-control': 'public, max-age=300',
        'x-robots-tag': 'noindex',
      },
    });
  } catch {
    return next();
  }
};

/** The home page, a collection's page or one of our items' pages: what LIMITED_CRAWLERS may read */
async function isCrawlerPage(pathname: string): Promise<boolean> {
  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 2 && segments[0] === 'details') {
    return HASH_ID.test(segments[1]) && isOurItem(segments[1].toLowerCase());
  }
  if (segments[0] === 'curated') segments.shift();
  if (segments.length === 0) return pathname === '/';
  if (segments.length !== 1) return false;
  const slug = segments[0];
  return SLUG.test(slug) && !NOT_COLLECTIONS.has(slug) && !/^0x[0-9a-f]{40}$/.test(slug);
}

/**
 * Whether an ethscription is in one of our collections (in the ethscriptions table): one lookup by
 * primary key, cached at Cloudflare's edge for a day. When in doubt (an error or timeout), no.
 */
async function isOurItem(hashId: string): Promise<boolean> {
  try {
    const response = await fetch(`${SUPABASE_URL}/rest/v1/ethscriptions?select=hashId&hashId=eq.${hashId}`, {
      headers: { apikey: SUPABASE_PUBLIC_KEY, authorization: `Bearer ${SUPABASE_PUBLIC_KEY}` },
      signal: AbortSignal.timeout(3000),
      cf: { cacheTtl: 86400, cacheEverything: true },
    } as RequestInit);
    if (!response.ok) return false;
    const rows = await response.json() as unknown[];
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** The relay's card for a site path, or null for pages without one */
function cardPathFor(pathname: string): string | null {
  let segments: string[];
  try {
    segments = pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (segments[0] === 'curated') segments.shift();

  // /details/<hashId>
  if (segments.length === 2 && segments[0] === 'details') {
    return HASH_ID.test(segments[1]) ? `/cards/ethscription/${segments[1].toLowerCase()}` : null;
  }

  // /<address or ENS name> (everything it owns): no card
  if (segments.length === 1 && (/^0x[0-9a-fA-F]{40}$/.test(segments[0]) || segments[0].includes('.'))) return null;

  // /<slug> and /<slug>/market/<listing type>: the collection's card
  const slug = segments[0];
  const isCollectionPage = segments.length === 1 || (segments.length === 3 && segments[1] === 'market');
  if (isCollectionPage && SLUG.test(slug) && !NOT_COLLECTIONS.has(slug)) {
    return `/cards/collection/${slug}`;
  }
  return null;
}
