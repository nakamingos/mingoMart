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

/** TEMPORARY: the candidate titles ?xt=<n> picks from (see onRequest) */
const X_TITLE_TESTS: Record<string, string> = {
  '1': 'ㅤ', // Hangul filler: a letter that shows as blank
  '2': 'ᅟ', // Hangul choseong filler: likewise
  '3': '᠎', // Mongolian vowel separator: invisible
  '4': '·', // a middle dot: visible, but tiny
  '5': 'Ethereum Punk #5157', // controls: ordinary titles, to check X shows titles at all
  '6': 'Mingo Mart',
  '7': 'Ξ', // the ether sign (a Greek letter): a one-character label
  '8': 'MM',
  '9': 'M', // one Latin letter: tells us whether X wants two or more characters
  // Length probes (X dropped Ξ, M and MM but showed Mingo Mart)
  '10': 'MMM',
  '11': 'MMMM',
  '12': 'Mingo',
  '13': 'M M',
  '14': '🦩 Mingo Mart',
  // X wants 4+ characters (MMM no, MMMM yes): the invisible ones, four times
  '15': '\u3164'.repeat(4),
  '16': '\u2800'.repeat(4),
  '17': '\u115F'.repeat(4),
  '18': '🦩🦩🦩🦩',
  // Four invisible characters give an empty label; zero-width ones might make it narrower
  '19': '\u200B'.repeat(4), // zero-width space
  '20': '\u2060'.repeat(4), // word joiner
  '21': '\u180E'.repeat(4), // Mongolian vowel separator
  '22': '\u2800' + '\u200B'.repeat(3), // one blank-width character, then zero-width ones
};

const HASH_ID = /^0x[0-9a-fA-F]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const NOT_COLLECTIONS = new Set(['admin', 'details', 'market', 'curated']);

/**
 * Crawlers that render the whole app (each page runs a dozen database queries) and ignore
 * robots.txt. Reflectionbot crawled every item, trait-filter and wallet page around the clock in
 * Dec 2026, most of the database's traffic. They may read the home page and collection pages
 * (/<slug>, or the old /curated/<slug> that redirects there), without a query string; anything
 * else gets a 403 before the app (and its queries) loads. public/robots.txt says the same.
 */
const LIMITED_CRAWLERS = ['reflectionbot'];

export const onRequest = async ({ request, env, next }: Context): Promise<Response> => {
  const url = new URL(request.url);
  const userAgent = (request.headers.get('user-agent') ?? '').toLowerCase();

  if (LIMITED_CRAWLERS.some((bot) => userAgent.includes(bot)) && (url.search || !isCrawlerPage(url.pathname))) {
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

    let html = await response.text();
    // TEMPORARY (Dec 2026): ?xt=<n> tries a candidate title on X's version, to find one X shows
    // as nothing in the label it draws over the card (it shows the domain for blank or emoji titles)
    const testTitle = variant === 'x' ? X_TITLE_TESTS[url.searchParams.get('xt') ?? ''] : undefined;
    if (testTitle) {
      html = html
        .replace(/(<meta property="(?:twitter|og):title" content=")[^"]*(")/g, `$1${testTitle}$2`)
        .replace(/<title>[^<]*<\/title>/, `<title>${testTitle}</title>`);
    }

    return new Response(request.method === 'HEAD' ? null : html, {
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

/** The home page or a collection's page: what LIMITED_CRAWLERS may read */
function isCrawlerPage(pathname: string): boolean {
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0] === 'curated') segments.shift();
  if (segments.length === 0) return pathname === '/';
  if (segments.length !== 1) return false;
  const slug = segments[0];
  return SLUG.test(slug) && !NOT_COLLECTIONS.has(slug) && !/^0x[0-9a-f]{40}$/.test(slug);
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
