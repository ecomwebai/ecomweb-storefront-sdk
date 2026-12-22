/**
 * The storefront routes that go through the same-origin store proxy.
 *
 * A route in this list goes through the proxy, which attaches the storefront
 * secret key server-side. That includes the public catalog and content reads:
 * in the browser, the direct API client sends every read listed here to the
 * proxy (`browserProxyStoreFor`), so a shopper's browser never calls the API's
 * own host. A private route missing here is broken in the
 * browser and refused by the proxy. This is the single list to edit; it must
 * agree with the API's route table (`@StorefrontAccess` classification).
 *
 * Shopper auth is not listed: it goes through the kit's auth routes, never
 * the backend proxy.
 */
export type ProxiedMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface ProxiedRoute {
  method: ProxiedMethod;
  /**
   * Relative to the API base. `/`-separated; exactly one `:storeRef`; any
   * other `:name` segment matches one non-empty segment.
   */
  path: string;
  /**
   * `private`: needs the secret key. `shopper-read`: a public route that
   * reads the shopper's session when a bearer is present. `public`: a public
   * route that never uses the session, so the proxy forwards it without one.
   */
  access: "private" | "shopper-read" | "public";
}

const GUEST = "storefront/stores/:storeRef";
const CUSTOMER = "storefront/stores/:storeRef/customers";
const TENANT = CUSTOMER;

const priv = (method: ProxiedMethod, path: string): ProxiedRoute => ({
  method,
  path,
  access: "private",
});
const shopperRead = (path: string): ProxiedRoute => ({
  method: "GET",
  path,
  access: "shopper-read",
});
const pub = (path: string): ProxiedRoute => ({
  method: "GET",
  path,
  access: "public",
});

/**
 * Sent by the direct client's proxied reads: forward this without the
 * shopper's session, as the direct call was. Without it, a stale session
 * cookie could turn a public read into a 401.
 */
export const ANONYMOUS_READ_HEADER = "x-ecomweb-anonymous-read";

export const PROXIED_STOREFRONT_ROUTES: readonly ProxiedRoute[] = [
  // Guest cart
  priv("GET", `${GUEST}/cart`),
  priv("DELETE", `${GUEST}/cart`),
  priv("POST", `${GUEST}/cart/items`),
  priv("PUT", `${GUEST}/cart/items/:itemId`),
  priv("DELETE", `${GUEST}/cart/items/:itemId`),
  // Customer cart
  priv("GET", `${CUSTOMER}/cart`),
  priv("DELETE", `${CUSTOMER}/cart`),
  priv("POST", `${CUSTOMER}/cart/items`),
  priv("PUT", `${CUSTOMER}/cart/items/:itemId`),
  priv("DELETE", `${CUSTOMER}/cart/items/:itemId`),
  priv("POST", `${CUSTOMER}/cart/merge`),
  // Orders
  priv("POST", `${GUEST}/orders`),
  priv("GET", `${GUEST}/orders/lookup`),
  priv("GET", `${TENANT}/orders`),
  priv("POST", `${TENANT}/orders`),
  priv("GET", `${TENANT}/orders/:id`),
  priv("DELETE", `${TENANT}/orders/:id`),
  // Payments
  priv("POST", `${GUEST}/payments/initiate`),
  priv("GET", `${GUEST}/orders/:orderCode/payment-state`),
  // Review invitations
  priv("GET", `${GUEST}/review-invitations/by-order`),
  priv("GET", `${GUEST}/review-invitations/by-orders`),
  priv("GET", `${GUEST}/review-invitations/:token`),
  priv("POST", `${GUEST}/review-invitations/:token/submit`),
  // Checkout quotes
  priv("POST", `${GUEST}/shipping/calculate`),
  priv("POST", `${GUEST}/promotions/validate`),
  // Blog
  priv("POST", `${GUEST}/blog/posts/:postId/comments`),
  shopperRead(`${GUEST}/blog/posts/:postId/comments`),
  // Metaobjects
  shopperRead(`${GUEST}/metaobjects/:type`),
  shopperRead(`${GUEST}/metaobjects/:type/:handle`),
  // Customer
  priv("GET", `${TENANT}/metafields`),
  priv("PUT", `${TENANT}/metafields`),
  priv("GET", `${TENANT}/address`),
  priv("POST", `${TENANT}/address`),
  priv("GET", `${TENANT}/address/:addressId`),
  priv("PATCH", `${TENANT}/address/:addressId`),
  priv("DELETE", `${TENANT}/address/:addressId`),
  priv("PATCH", `${TENANT}/address/:addressId/set-default`),
  // Web vitals
  priv("POST", `${GUEST}/web-vitals`),
  // Public catalog and content reads. Left out: the lookup by domain (it names
  // no store), sitemap data and theme preview, which only servers read.
  pub(GUEST),
  pub(`${GUEST}/products/slug/:slug`),
  pub(`${GUEST}/products/:id`),
  pub(`${GUEST}/products/:productId/reviews`),
  pub(`${GUEST}/collections`),
  pub(`${GUEST}/collections/slug/:slug`),
  pub(`${GUEST}/collections/slug/:slug/products`),
  pub(`${GUEST}/search/catalog`),
  pub(`${GUEST}/search/catalog/autocomplete`),
  pub(`${GUEST}/search/blog`),
  pub(`${GUEST}/blog/posts`),
  pub(`${GUEST}/blog/posts/slug/:slug`),
  pub(`${GUEST}/blog/categories`),
  pub(`${GUEST}/blog/tags`),
  pub(`${GUEST}/content-pages`),
  pub(`${GUEST}/content-pages/:slug`),
  pub(`${GUEST}/menus/ref/:ref`),
  pub(`${GUEST}/menus/:id`),
  pub(`${GUEST}/banners`),
  pub(`${GUEST}/payment-methods`),
  pub(`${GUEST}/promotions/suggestions`),
  pub(`${GUEST}/shipping/locations`),
  pub(`${GUEST}/url-redirects/lookup`),
];

const STORE_PREFIX = ["storefront", "stores"] as const;

/** Names the store itself (`GUEST`), whose path under the store is empty. */
const STORE_ITSELF = "store";

/**
 * The URL the browser sends to the proxy for an API path: the part under the
 * store, `/storefront/stores/<ref>/cart?x=1` -> `/cart?x=1` (the store itself
 * is `/store`). The ref stays out of the browser's calls; the server knows
 * which store it serves and puts it back (`toApiSegments`).
 *
 * A path naming a store other than `storeRef` is returned as is, so the proxy
 * refuses it instead of answering for the wrong store. That needs a caller
 * that knows its own store: in multi mode `publicApiClient` does not, so it
 * always reads the store of the page's host. A path with an empty first
 * segment stays whole too: `//host/x` alone would be another site's URL.
 */
export function toProxyUrl(storeRef: string, url: string): string {
  const match = /^\/storefront\/stores\/([^/?#]+)([^?#]*)(.*)$/.exec(url);
  if (!match || decodeSegment(match[1]!) !== storeRef) return url;
  if (match[2]!.startsWith("//")) return url;
  const path = match[2]!.replace(/\/+$/, "");
  return `${path || `/${STORE_ITSELF}`}${match[3]}`;
}

/**
 * The API path segments a proxied call names, with `storeRef`, the store this
 * request serves, put back. Paths that already spell out
 * `storefront/stores/<ref>` (pages loaded before an upgrade) pass unchanged.
 */
export function toApiSegments(
  storeRef: string,
  segments: readonly string[]
): string[] {
  if (segments.length === 0 || segments[0] === STORE_PREFIX[0])
    return [...segments];
  const rest =
    segments.length === 1 && segments[0] === STORE_ITSELF ? [] : segments;
  return [...STORE_PREFIX, storeRef, ...rest];
}

const PARSED = PROXIED_STOREFRONT_ROUTES.map(route => ({
  route,
  parts: route.path.split("/"),
}));

/**
 * Whether a decoded segment is safe to forward under the secret key: not
 * empty, not a dot segment, and free of path/query delimiters. A `%` left
 * after the proxy's one decode means a double-encoded value.
 */
function isSafeSegment(segment: string): boolean {
  return (
    segment !== "" &&
    segment !== "." &&
    segment !== ".." &&
    !/[/\\?#%\s]/.test(segment) &&
    ![...segment].some(c => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
  );
}

function matchSegments(
  method: string,
  segments: readonly string[],
  strict: boolean
): { route: ProxiedRoute; storeRef: string } | null {
  if (strict && !segments.every(isSafeSegment)) return null;
  const verb = method.toUpperCase();
  for (const { route, parts } of PARSED) {
    if (route.method !== verb || parts.length !== segments.length) continue;
    let storeRef = "";
    let ok = true;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      const seg = segments[i]!;
      if (part === ":storeRef") {
        if (!seg) {
          ok = false;
          break;
        }
        storeRef = seg;
      } else if (part.startsWith(":")) {
        if (!seg) {
          ok = false;
          break;
        }
      } else if (part !== seg) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, storeRef };
  }
  return null;
}

/**
 * The listed route a request matches, and the store its path names.
 * `segments` are already decoded once, as Next passes them. Any segment that
 * is empty, `.`, `..`, double-encoded or holds `/ \ ? #` rejects the whole
 * path, since a matched path is forwarded under the secret key. So does any
 * control character or whitespace (URL parsing strips tab/LF/CR, so `.\t.`
 * could collapse to `..`).
 *
 * Callers that forward the matched segments must `encodeURIComponent` each
 * one when building the upstream URL.
 */
export function matchProxiedRoute(
  method: string,
  segments: readonly string[]
): { route: ProxiedRoute; storeRef: string } | null {
  return matchSegments(method, segments, true);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function segmentsOf(url: string): string[] {
  const path = url.split("?")[0]!.split("#")[0]!;
  return path.split("/").filter(Boolean).map(decodeSegment);
}

/**
 * The store whose proxy should carry this read, or null when it is not a
 * listed public read. Strict, like the proxy itself: a path the proxy would
 * refuse is not sent there.
 */
export function proxiedReadStoreRef(
  method: string,
  url: string
): string | null {
  const match = matchSegments(method, segmentsOf(url), true);
  return match && match.route.access !== "private" ? match.storeRef : null;
}

/** The private entry a request URL (path with optional query) matches. */
export function findPrivateStorefrontRoute(
  method: string,
  url: string
): ProxiedRoute | null {
  // Lenient on purpose: this only refuses, it never forwards.
  const match = matchSegments(method, segmentsOf(url), false);
  return match && match.route.access === "private" ? match.route : null;
}

export function isPrivateStorefrontPath(method: string, url: string): boolean {
  return findPrivateStorefrontRoute(method, url) !== null;
}
