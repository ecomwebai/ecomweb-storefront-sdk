import { CLIENT_HEADER } from "@ecomweb/sdk";
import type { ApiResponse } from "../interfaces";
import { skipsStorePreview } from "../stores/store-preview-cookie";
import { TtlCache } from "../stores/ttl-cache";

/**
 * Reuses, for a short time in this server process, the reads that almost
 * every page repeats: the store's configuration, its menus and the redirect
 * lookup the middleware makes for each page and each link preload. The API
 * limits requests per store and per shopper, and these used most of both.
 *
 * Only answers that are the same for every shopper belong here. Never add
 * carts, customers, orders, prices or stock. A merchant's edit shows within
 * TTL_MS, separately in each server process.
 */
const TTL_MS = 30_000;

/** A shopper can make up any path, so redirects have their own bound. */
const redirects = new TtlCache<ApiResponse<unknown>>(10_000);
/** Whole store configurations and menus: larger, and far fewer. */
const content = new TtlCache<ApiResponse<unknown>>(500);
/** Longer URLs are not kept, so made-up paths cannot fill the memory. */
const MAX_URL_LENGTH = 1_000;

const STORE = "/storefront/stores/[^/?#]+";
const REDIRECT_LOOKUP = new RegExp(`^${STORE}/url-redirects/lookup\\?`);
const CONTENT = new RegExp(`^${STORE}(/menus/ref/[^/?#]+)?(\\?|$)`);

const inFlight = new Map<string, Promise<ApiResponse<unknown>>>();

/** Tests only: forget every cached read. */
export function clearServerReadCache(): void {
  redirects.clear();
  content.clear();
  inFlight.clear();
}

function cacheFor(url: string): TtlCache<ApiResponse<unknown>> | null {
  if (url.length > MAX_URL_LENGTH) return null;
  if (REDIRECT_LOOKUP.test(url)) return redirects;
  return CONTENT.test(url) ? content : null;
}

/**
 * Whether the caller changed nothing about the request that could change the
 * answer: its own key, any other header, a timeout, an abort signal.
 */
function isPlainRequest(options: object | undefined): boolean {
  const { headers, ...rest } = (options ?? {}) as {
    headers?: Record<string, unknown>;
  };
  return (
    Object.keys(rest).every(
      name => name === "skipStorePreview" && skipsStorePreview(options)
    ) &&
    Object.keys(headers ?? {}).every(
      name => name.toLowerCase() === CLIENT_HEADER.toLowerCase()
    )
  );
}

/**
 * Answers a GET from the cache, or with `fetch`, whose answer is kept when it
 * succeeded. Always `fetch` in the browser, outside production, for a URL not
 * listed above, for a request with its own options, and for a previewer
 * (whose answer is theirs alone, so it is neither read nor kept).
 *
 * @param baseUrl - the client's base URL, part of the cache key
 * @param previewToken - reads the token this request would send
 */
export async function cachedServerRead<T>(
  baseUrl: string,
  url: string,
  options: object | undefined,
  previewToken: () => Promise<string | null>,
  fetch: () => Promise<ApiResponse<T>>
): Promise<ApiResponse<T>> {
  if (typeof window !== "undefined" || process.env.NODE_ENV !== "production")
    return fetch();
  const cache = cacheFor(url);
  if (!cache || !isPlainRequest(options)) return fetch();
  if (!skipsStorePreview(options) && (await previewToken())) return fetch();

  const key = `${baseUrl}${url}`;
  const hit = cache.get(key);
  // Copies in and out: a page may change the object it was given.
  if (hit) return structuredClone(hit) as ApiResponse<T>;

  const pending = inFlight.get(key);
  if (pending) {
    const shared = await pending;
    // Not a failure: it may be the other shopper's own (their rate limit).
    return shared.success
      ? (structuredClone(shared) as ApiResponse<T>)
      : fetch();
  }

  const request = fetch().then(result => {
    if (!result.success) return result;
    const copy = structuredClone(result);
    cache.set(key, copy, TTL_MS);
    return copy;
  });
  inFlight.set(key, request);
  try {
    return structuredClone(await request) as ApiResponse<T>;
  } finally {
    if (inFlight.get(key) === request) inFlight.delete(key);
  }
}
