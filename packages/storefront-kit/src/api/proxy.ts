import "server-only";

import { NextResponse, type NextRequest } from "next/server";

import {
  authCookiePathFor,
  readAuthCookies,
  writeAuthCookies,
} from "../auth/cookies";
import {
  clientIpFrom,
  FORWARDER_SECRET_HEADER,
  forwardingHeaders,
} from "../auth/client-ip";
import {
  backendBaseUrl,
  createAuthApi,
  storefrontSecretKey,
} from "../auth/sdk";
import { publicConfig } from "../config/public";
import { isRootApiPath } from "../request/served-store";
import { multiTenantStorePath } from "../store-scope";
import {
  firstLivePreviewToken,
  STORE_PREVIEW_HEADER,
  STORE_PREVIEW_TOKEN_HEADER,
  storePreviewTokenFrom,
} from "../stores/store-preview-cookie";
import { isSameOriginRequest, proxyNotFound } from "./proxy-guard";
import {
  ANONYMOUS_READ_HEADER,
  matchProxiedRoute,
  toApiSegments,
  type ProxiedRoute,
} from "./proxy-routes";

/**
 * Same-origin server proxy for every storefront call the browser makes: the
 * private ones, guest calls included (cart, checkout, orders, payments, review
 * invitations, account), and the public catalog and content reads.
 *
 * The browser holds only the publishable key, and session tokens live in
 * httpOnly, store-scoped cookies (`lib/auth/cookies.ts`) that browser JS
 * cannot read. So the browser calls `/api/backend/<path under the store>`
 * (same origin, so the cookie is sent) and this handler, on the server, adds
 * the store's ref, the storefront secret key and the bearer token before
 * forwarding.
 * In the shared app that secret is a platform key valid for every store, so
 * the proxy is locked down: only same-origin callers, only the routes in
 * `PROXIED_STOREFRONT_ROUTES` (closed by default), and only for the store
 * this request serves (the route's store, which `createBackendProxy` has
 * already checked against the middleware's stamp, must equal the store the
 * forwarded API path names). Every refusal is the same 404 `NOT_FOUND`.
 *
 * This is the same shape as `lib/auth/route-handlers.ts`, which is why this
 * module is the third (and last) place allowed to touch auth cookies. It still
 * goes through `lib/auth/cookies.ts` rather than naming cookies itself.
 */

/**
 * Never forwarded upstream:
 * - hop-by-hop headers (RFC 9110 s7.6.1) are per-connection by definition;
 * - `host`/`content-length`/`accept-encoding` are owned by `fetch`;
 * - `origin` describes the browser->proxy hop, not the proxy->backend one;
 * - `authorization` and `cookie` because the httpOnly cookie is the ONLY
 *   trusted source of identity here — a browser-supplied `Authorization`
 *   header must never reach the backend through this route;
 * - `x-storefront-api-key` because the server attaches its own;
 * - `x-forwarded-for` and `x-real-ip` because neither is a Fetch-forbidden
 *   header name, so browser JS can set them — and the backend derives the
 *   client IP from exactly those, for the auth throttle key and for API-key IP
 *   allowlisting. They are dropped here and re-set below from the value the
 *   platform edge gave *this* server. Block first, then set: the reverse order
 *   would hand the choice back to the caller;
 * - `x-ecomweb-forwarder-secret` because it is what makes the backend trust
 *   `x-forwarded-for`. Only this server attaches it, from a server-only env
 *   var; a browser-supplied one must never pass through, least of all when
 *   the var is unset here and nothing would overwrite it;
 * - `x-store-preview` and the middleware's internal store preview token
 *   header, because the token sent upstream comes from this request's cookie
 *   or the middleware's stamp (`storePreviewTokenFor` below). Only a public
 *   read falls back to the browser's own `x-store-preview`
 *   (`previewTokenForRead`);
 * - the anonymous-read marker, which is for this proxy only.
 */
const BLOCKED_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  "accept-encoding",
  "origin",
  "authorization",
  "cookie",
  "x-storefront-api-key",
  "x-forwarded-for",
  "x-real-ip",
  "cf-connecting-ip",
  FORWARDER_SECRET_HEADER,
  STORE_PREVIEW_HEADER,
  STORE_PREVIEW_TOKEN_HEADER,
  ANONYMOUS_READ_HEADER,
]);

const METHODS_WITH_BODY = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function jsonError(status: number, message: string, code: string) {
  return NextResponse.json({ code, message }, { status });
}

type RefusalReason =
  | "cross-site"
  | "invalid-path"
  | "not-proxied"
  | "store-mismatch";

/**
 * Logs the reason, store and method only: never the path (it can carry review
 * tokens and order codes), headers or body.
 */
function refuse(
  reason: RefusalReason,
  storeRef: string,
  method: string
): NextResponse {
  console.debug("backend proxy refused", { reason, storeRef, method });
  return proxyNotFound();
}

/**
 * Rebuilds the upstream URL from the catch-all segments, each one passed
 * through `encodeURIComponent`. Next has already percent-decoded them, so
 * `..` arrives literally and is rejected here; the origin/prefix check
 * afterwards is the backstop that keeps this route from becoming an open
 * forward proxy.
 */
function resolveTarget(segments: string[], search: string): URL | null {
  if (segments.length === 0) return null;

  for (const segment of segments) {
    if (
      segment === "" ||
      segment === "." ||
      segment === ".." ||
      segment.includes("/") ||
      segment.includes("\\")
    ) {
      return null;
    }
  }

  const base = new URL(backendBaseUrl());
  const prefix = base.pathname.replace(/\/$/, "");
  const target = new URL(
    `${prefix}/${segments.map(encodeURIComponent).join("/")}`,
    base
  );

  if (target.origin !== base.origin) return null;
  if (!target.pathname.startsWith(`${prefix}/`)) return null;

  target.search = search;
  return target;
}

/**
 * The store preview token to send upstream as `X-Store-Preview`, or null:
 * a preview host's token the middleware stamped, else the store preview
 * cookie, else the theme preview cookie (`storePreviewTokenFrom`).
 *
 * The stamp is trusted only under `/store/<ref>/`, and on a multi-store
 * site's root API routes: the middleware covers those paths, and every
 * response there that reaches this route drops a client's copy of the header
 * first. A single-store site's root `/api/*` may be outside its matcher, so
 * the header there is whatever the client sent, and only the cookies count.
 */
export function storePreviewTokenFor(
  request: NextRequest,
  storeRef: string
): string | null {
  const { pathname } = request.nextUrl;
  const stamped =
    pathname.startsWith(`${multiTenantStorePath(storeRef)}/`) ||
    (publicConfig().mode === "multi" && isRootApiPath(pathname));
  return storePreviewTokenFrom(
    request.cookies,
    stamped
      ? request
      : {
          headers: {
            get: name =>
              name.toLowerCase() === STORE_PREVIEW_TOKEN_HEADER
                ? null
                : request.headers.get(name),
          },
        }
  );
}

/**
 * The preview token for a public read: as above, else the one the browser
 * sent. A preview host on a single-store site has only that one, because its
 * proxy is outside the middleware's matcher. Accepting it grants nothing: the
 * API checks the token's signature and store, and takes it from any caller.
 */
function previewTokenForRead(
  request: NextRequest,
  storeRef: string
): string | null {
  return firstLivePreviewToken(
    storePreviewTokenFor(request, storeRef),
    request.headers.get(STORE_PREVIEW_HEADER)
  );
}

function forwardedHeaders(
  request: NextRequest,
  storeRef: string,
  access: ProxiedRoute["access"],
  accessToken?: string
) {
  const headers = new Headers();

  request.headers.forEach((value, key) => {
    if (!BLOCKED_REQUEST_HEADERS.has(key.toLowerCase())) {
      headers.set(key, value);
    }
  });

  headers.set("x-storefront-api-key", storefrontSecretKey());

  // Set only after the blocklist has stripped whatever the browser sent.
  for (const [key, value] of Object.entries(
    forwardingHeaders(clientIpFrom(request.headers))
  )) {
    headers.set(key, value);
  }

  // Set only after the blocklist has dropped whatever the browser sent.
  const previewToken =
    access === "private"
      ? storePreviewTokenFor(request, storeRef)
      : previewTokenForRead(request, storeRef);
  if (previewToken) headers.set(STORE_PREVIEW_HEADER, previewToken);

  if (accessToken) headers.set("authorization", `Bearer ${accessToken}`);

  return headers;
}

interface UpstreamResult {
  status: number;
  body: string;
  headers: Headers;
}

/** The upstream response headers every answer passes on. */
const PASSED_RESPONSE_HEADERS = [
  "content-type",
  "x-total-count",
  "retry-after",
];

async function callUpstream(
  request: NextRequest,
  storeRef: string,
  target: URL,
  body: string | undefined,
  access: ProxiedRoute["access"],
  accessToken?: string
): Promise<UpstreamResult> {
  const response = await fetch(target, {
    method: request.method,
    headers: forwardedHeaders(request, storeRef, access, accessToken),
    body,
    cache: "no-store",
    redirect: "manual",
  });

  return {
    status: response.status,
    body: await response.text(),
    headers: response.headers,
  };
}

/**
 * Passes the backend's status and body through untouched — callers read
 * `{ code, message }` off the body, so rewriting it would break their error
 * handling. Paging totals and `Retry-After` pass too. The API's cache lifetime
 * passes on public reads only, and as `private`: the browser may keep the
 * answer, a CDN in front of the storefront may not.
 */
function respond(
  result: UpstreamResult,
  access: ProxiedRoute["access"]
): NextResponse {
  const headers = new Headers();
  for (const name of PASSED_RESPONSE_HEADERS) {
    const value = result.headers.get(name);
    if (value) headers.set(name, value);
  }
  const maxAge = /(?:^|[\s,])max-age=(\d+)/i.exec(
    result.headers.get("cache-control") ?? ""
  )?.[1];
  if (access === "public" && result.status === 200 && maxAge) {
    headers.set("cache-control", `private, max-age=${maxAge}`);
  }
  return new NextResponse(result.body || null, {
    status: result.status,
    headers,
  });
}

/**
 * Forwards one browser call to the API under the storefront secret key, or
 * answers 404 `NOT_FOUND` when the caller is not same-origin, the path is
 * malformed or not in `PROXIED_STOREFRONT_ROUTES`, or the path names a store
 * other than `storeRef`. Retries once after a token refresh on a 401.
 */
export async function handleBackendProxy(
  request: NextRequest,
  storeRef: string,
  requested: string[]
): Promise<NextResponse> {
  const method = request.method;
  const segments = toApiSegments(storeRef, requested);
  if (!isSameOriginRequest(request)) {
    return refuse("cross-site", storeRef, method);
  }

  const target = resolveTarget(segments, request.nextUrl.search);
  if (!target) return refuse("invalid-path", storeRef, method);

  const match = matchProxiedRoute(method, segments);
  if (!match) return refuse("not-proxied", storeRef, method);
  // The API picks the store from the forwarded path, not from this route.
  if (match.storeRef !== storeRef) {
    return refuse("store-mismatch", storeRef, method);
  }

  // Buffered once so the 401 retry below can replay it.
  const body = METHODS_WITH_BODY.has(request.method)
    ? await request.text()
    : undefined;

  const { access } = match.route;
  const anonymous =
    access === "public" ||
    (access === "shopper-read" && request.headers.has(ANONYMOUS_READ_HEADER));
  const tokens = anonymous
    ? null
    : readAuthCookies(
        request.cookies,
        storeRef,
        authCookiePathFor(request, storeRef)
      );

  let result: UpstreamResult;

  try {
    result = await callUpstream(
      request,
      storeRef,
      target,
      body || undefined,
      access,
      tokens?.access_token
    );
  } catch {
    return jsonError(502, "Upstream request failed", "PROXY_UPSTREAM_ERROR");
  }

  // Anonymous callers and non-401 answers are done: public endpoints must keep
  // working through this proxy.
  if (result.status !== 401 || !tokens) return respond(result, access);

  // Exactly one refresh + retry. Never a loop.
  const refreshed = await createAuthApi(
    storeRef,
    clientIpFrom(request.headers)
  ).refresh(tokens.refresh_token);

  // A failed refresh does NOT clear the cookies, because "failed" and "the
  // session is dead" are not the same thing here. `SessionService.rotate()`
  // revokes the presented refresh token before issuing its replacement, so a
  // token can be rejected simply for having lost a race: `proxy.ts` refreshes
  // near-expiry tokens on every matched request, this route refreshes again on
  // a 401, and a page load fires several of both at once. Each of those reads
  // the refresh token from its own request snapshot, so whichever rotation
  // lands second presents an already-revoked token through no fault of the
  // shopper. Clearing here would log them out mid-page.
  //
  // Leaving stale cookies in place is safe: the `(protected)` layout resolves
  // the session server-side on the next navigation and redirects to /login if
  // it really is gone, and signing in overwrites them.
  if (
    !refreshed.success ||
    !refreshed.data?.access_token ||
    !refreshed.data.refresh_token
  ) {
    return respond(result, access);
  }

  let retry: UpstreamResult;

  try {
    retry = await callUpstream(
      request,
      storeRef,
      target,
      body || undefined,
      access,
      refreshed.data.access_token
    );
  } catch {
    return jsonError(502, "Upstream request failed", "PROXY_UPSTREAM_ERROR");
  }

  const response = respond(retry, access);

  writeAuthCookies(
    response,
    storeRef,
    {
      access_token: refreshed.data.access_token,
      refresh_token: refreshed.data.refresh_token,
    },
    authCookiePathFor(request, storeRef)
  );

  return response;
}
