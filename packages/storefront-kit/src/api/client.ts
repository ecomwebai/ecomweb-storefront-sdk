import axios, {
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
  AxiosError,
  InternalAxiosRequestConfig,
} from "axios";
import { ApiResponse, AuthenticatedApiClient } from "../interfaces";
import {
  isStoreSuspendedResponseBody,
  STORE_SUSPENDED_REDIRECT_PATH,
} from "../stores/store-suspension";
import {
  isStoreComingSoonResponseBody,
  STORE_COMING_SOON_REDIRECT_PATH,
} from "../stores/store-coming-soon";
import {
  skipsStorePreview,
  STORE_PREVIEW_HEADER,
} from "../stores/store-preview-cookie";
import {
  currentStorePreviewToken,
  isBrowserStorePreview,
  requestStorePreviewRenewal,
} from "./store-preview-header";
import { publicConfig } from "../config";
import { storeApiPath } from "../store-scope";
import {
  ANONYMOUS_READ_HEADER,
  findPrivateStorefrontRoute,
  proxiedReadStoreRef,
  toProxyUrl,
} from "./proxy-routes";
import { serverApiHeaders } from "./server-headers";
import { cachedServerRead } from "./server-read-cache";

const DEFAULT_TIMEOUT = 10000; // 10 seconds

/**
 * Whether a browser call's STORE_COMING_SOON 403 ends this visit, so the
 * browser goes to the coming soon page.
 *   - Not previewing: yes, the store is closed to this shopper.
 *   - Previewing, a write: no. A preview is read-only (the API opens GET and
 *     HEAD only), so the write was refused, not the preview; the caller
 *     reports it.
 *   - Previewing, a read: the token ran out. A preview host renews it
 *     (`requestStorePreviewRenewal`), so the preview goes on; a link
 *     preview has no renewer, and its preview is over.
 */
function comingSoonEndsThisVisit(method: string | undefined): boolean {
  if (!isBrowserStorePreview()) return true;
  const verb = (method ?? "get").toUpperCase();
  if (verb !== "GET" && verb !== "HEAD") return false;
  return !requestStorePreviewRenewal();
}

interface ApiClientOptions {
  /**
   * Send `x-storefront-api-key` from the browser. True for direct calls to the
   * backend's own origin; false for calls routed through the same-origin proxy
   * (`lib/api/proxy.ts`), which attaches the key server-side.
   */
  withApiKey?: boolean;
  /** The store a proxied client serves; its ref is left out of every URL. */
  storeRef?: string;
  timeout?: number;
}

const PRIVATE_ROUTE_MESSAGE =
  "This route needs the storefront's secret key: call it with createStoreSdk(storeRef) in the browser or getServerSdk() on the server";

/**
 * Whether a request goes to the configured API. The secret key goes nowhere
 * else: `ApiClient` is exported, so its base URL can be any host.
 */
function targetsOwnApi(config: AxiosRequestConfig): boolean {
  const base = (url: string | undefined) => url?.replace(/\/+$/, "");
  return (
    base(config.baseURL) === base(publicConfig().apiUrl) &&
    !/^([a-z][a-z\d+.-]*:)?\/\//i.test(config.url ?? "")
  );
}

/**
 * In the browser, the store whose proxy carries a public read instead of the
 * API's own host; null when the call goes out as is (on the server, a route
 * the proxy does not list, another host, or a caller's own key).
 */
function browserProxyStoreFor(config: InternalAxiosRequestConfig) {
  if (typeof window === "undefined" || !targetsOwnApi(config)) return null;
  const key = config.headers.get("x-storefront-api-key");
  if (key && key !== publicConfig().storefrontApiKey) return null;
  return proxiedReadStoreRef(config.method ?? "get", config.url ?? "");
}

/**
 * The store this site serves, where the browser knows it (single-store mode);
 * else the one the call names.
 */
function siteStoreRef(named: string): string {
  const { mode, storeRef } = publicConfig();
  return (mode === "single" && storeRef) || named;
}

// Route patterns already reported, so a retry loop logs once.
const reportedPrivateRoutes = new Set<string>();

class ApiClient implements AuthenticatedApiClient {
  private axiosInstance: AxiosInstance;
  private withApiKey: boolean;
  private storeRef: string | undefined;

  constructor(
    baseUrl: string = publicConfig().apiUrl,
    options?: ApiClientOptions
  ) {
    this.withApiKey = options?.withApiKey ?? true;
    this.storeRef = options?.storeRef;

    const defaultHeaders: Record<string, string> = {
      "Content-Type": "application/json",
    };

    const platformApiKey = publicConfig().storefrontApiKey;
    if (this.withApiKey && platformApiKey) {
      defaultHeaders["x-storefront-api-key"] = platformApiKey;
    }

    this.axiosInstance = axios.create({
      baseURL: baseUrl.replace(/\/$/, ""), // Remove trailing slash
      timeout: options?.timeout ?? DEFAULT_TIMEOUT,
      headers: defaultHeaders,
    });

    this.setupInterceptors();
  }

  private setupInterceptors(): void {
    // Request interceptor - add platform API key
    this.axiosInstance.interceptors.request.use(
      async config => {
        // Ensure API key is always present (in case instance was created before env loaded)
        const platformApiKey = publicConfig().storefrontApiKey;
        const proxyStore = this.withApiKey
          ? browserProxyStoreFor(config)
          : null;
        if (this.storeRef && config.url) {
          config.url = toProxyUrl(this.storeRef, config.url);
        }
        if (proxyStore) {
          config.baseURL = storeApiPath(proxyStore, "backend");
          config.url = toProxyUrl(siteStoreRef(proxyStore), config.url!);
          config.headers.delete("x-storefront-api-key");
          config.headers.set(ANONYMOUS_READ_HEADER, "1");
        } else if (
          this.withApiKey &&
          platformApiKey &&
          !config.headers["x-storefront-api-key"]
        ) {
          config.headers["x-storefront-api-key"] = platformApiKey;
        }

        // On the server, sign with the secret key and forward the shopper's
        // IP (see serverApiHeaders). An explicit key from the caller wins.
        if (
          this.withApiKey &&
          !proxyStore &&
          config.headers["x-storefront-api-key"] === platformApiKey &&
          targetsOwnApi(config)
        ) {
          const serverHeaders = await serverApiHeaders();
          for (const [name, value] of Object.entries(serverHeaders ?? {})) {
            config.headers.set(name, value);
          }
        }

        // Opens a coming soon store for a previewer (read-only on the API's
        // side). An explicit header wins, such as the token the middleware
        // passes to `getByDomain`, and a call carrying SKIP_STORE_PREVIEW (a
        // plain, cached host lookup) never gets the request's token.
        // `get`/`set` match the header name case-insensitively.
        const previewToken = await currentStorePreviewToken();
        if (
          previewToken &&
          !skipsStorePreview(config) &&
          !config.headers.get(STORE_PREVIEW_HEADER)
        ) {
          config.headers.set(STORE_PREVIEW_HEADER, previewToken);
        }

        // No Authorization header is ever set here. Session tokens live in
        // httpOnly, store-scoped cookies (lib/auth/cookies.ts) that browser JS
        // cannot read; authenticated calls go through the same-origin proxy
        // built by createStoreApiClient() below, which attaches the bearer
        // token server-side.
        return config;
      },
      error => {
        return Promise.reject(error);
      }
    );

    // Response interceptor - handle common errors and format responses
    this.axiosInstance.interceptors.response.use(
      (response: AxiosResponse) => {
        // Success response
        return response;
      },
      (error: AxiosError) => {
        // Never the error itself: its config carries the request headers,
        // the preview token and the API key among them.
        console.error("API Client Error:", {
          method: error.config?.method?.toUpperCase(),
          url: error.config?.url,
          status: error.response?.status,
          code:
            (error.response?.data as { code?: unknown } | undefined)?.code ??
            error.code,
        });
        // Handle common error scenarios
        if (error.code === "ECONNABORTED") {
          // Timeout error
          error.message = "Request timeout - please try again";
        } else if (!error.response) {
          // Network error
          error.message = "Network error - check your connection";
        }

        // A platform admin suspended this store mid-session. The initial
        // page render already handles suspension at store-resolution time
        // (app/store/[storeRef]/layout.tsx, proxy.ts) — but a client-side
        // call *after* that render (add-to-cart, checkout, a review
        // submission) hits this same guarded backend independently, and
        // isn't covered by that one-time check. Only the browser can
        // navigate on it; server-side callers still just get the rejection.
        if (
          typeof window !== "undefined" &&
          error.response?.status === 403 &&
          isStoreSuspendedResponseBody(error.response?.data)
        ) {
          window.location.href = STORE_SUSPENDED_REDIRECT_PATH;
        }

        // Likewise, the store went (or still is) coming soon. Not from the
        // coming soon page itself, so a call made there cannot reload it in
        // a loop. It is always this root path in the browser: the
        // middleware rewrites to it without changing the URL, and the shared
        // path-based host has no such page (known limitation,
        // create-storefront-middleware.ts).
        if (
          typeof window !== "undefined" &&
          error.response?.status === 403 &&
          isStoreComingSoonResponseBody(error.response?.data) &&
          window.location.pathname !== STORE_COMING_SOON_REDIRECT_PATH &&
          comingSoonEndsThisVisit(error.config?.method)
        ) {
          window.location.href = STORE_COMING_SOON_REDIRECT_PATH;
        }

        return Promise.reject(error);
      }
    );
  }

  private handleResponse<T>(response: AxiosResponse<T>): ApiResponse<T> {
    return {
      success: true,
      data: response.data,
      // Totals ride in headers (`x-total-count`); axios already lowercases
      // the names.
      headers: plainHeaders(response.headers),
    };
  }

  private handleError(error: any): ApiResponse<never> {
    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError<any>;
      const responseData = axiosError.response?.data || {};
      return {
        success: false,
        error: {
          message:
            responseData.message || axiosError.message || "Request failed",
          statusCode: axiosError.response?.status || 0,
          // The backend serialises business errors as
          // `{ code, message, details, timestamp }`, so the stable identifier
          // lands in `code` — this is the browser-side twin of the same read
          // in `lib/auth/sdk.ts`. `unwrap()` copies it onto
          // `ApiClientError.code`, which `lib/auth/error-copy.ts` localises.
          // `responseData.error` is kept for any endpoint using Nest's default
          // envelope, and the axios code (ECONNABORTED, ERR_NETWORK) last.
          error: responseData.code || responseData.error || axiosError.code,
          // `unwrap()` copies this onto `ApiClientError.details`; checkout
          // reads `details.items` to mark the cart lines that are short.
          details: responseData.details,
        },
      };
    }

    return {
      success: false,
      error: {
        message:
          error instanceof Error ? error.message : "Unknown error occurred",
        statusCode: 0,
      },
    };
  }

  /**
   * The direct, publishable-key client cannot call a private route: the API
   * would refuse it, so refuse here, before the network. Logs the matched
   * route pattern, never the raw path (it can carry a review token or an
   * order code).
   */
  private refusePrivateRoute(
    method: string,
    url: string
  ): ApiResponse<never> | null {
    if (!this.withApiKey) return null;
    const route = findPrivateStorefrontRoute(method, url);
    if (!route) return null;
    const label = `${route.method} ${route.path}`;
    if (!reportedPrivateRoutes.has(label)) {
      reportedPrivateRoutes.add(label);
      console.error(
        `STOREFRONT_PRIVATE_ROUTE: ${label}. ${PRIVATE_ROUTE_MESSAGE}`
      );
    }
    return {
      success: false,
      error: {
        message: PRIVATE_ROUTE_MESSAGE,
        statusCode: 0,
        error: "STOREFRONT_PRIVATE_ROUTE",
      },
    };
  }

  async get<T>(
    url: string,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    const refused = this.refusePrivateRoute("GET", url);
    if (refused) return refused;
    const baseURL = this.axiosInstance.defaults.baseURL ?? "";
    if (!this.withApiKey || !targetsOwnApi({ baseURL, url }))
      return this.fetchGet(url, config);
    return cachedServerRead(
      baseURL,
      url,
      config,
      currentStorePreviewToken,
      () => this.fetchGet<T>(url, config)
    );
  }

  private async fetchGet<T>(
    url: string,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    try {
      const response = await this.axiosInstance.get<T>(url, config);
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  async post<T>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    const refused = this.refusePrivateRoute("POST", url);
    if (refused) return refused;
    try {
      const response = await this.axiosInstance.post<T>(url, data, config);
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  async put<T>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    const refused = this.refusePrivateRoute("PUT", url);
    if (refused) return refused;
    try {
      const response = await this.axiosInstance.put<T>(url, data, config);
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  async patch<T>(
    url: string,
    data?: any,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    const refused = this.refusePrivateRoute("PATCH", url);
    if (refused) return refused;
    try {
      const response = await this.axiosInstance.patch<T>(url, data, config);
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  async delete<T>(
    url: string,
    config?: AxiosRequestConfig
  ): Promise<ApiResponse<T>> {
    const refused = this.refusePrivateRoute("DELETE", url);
    if (refused) return refused;
    try {
      const response = await this.axiosInstance.delete<T>(url, config);
      return this.handleResponse(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  // Additional utility methods
  getAxiosInstance(): AxiosInstance {
    return this.axiosInstance;
  }

  // Method to update base URL if needed
  setBaseURL(baseUrl: string): void {
    this.axiosInstance.defaults.baseURL = baseUrl.replace(/\/$/, "");
  }

  // Method to set default timeout
  setTimeout(timeout: number): void {
    this.axiosInstance.defaults.timeout = timeout;
  }
}

/**
 * Key-authenticated client for the API's public endpoints; it never carries a
 * session token (see the request interceptor above). On the server it calls
 * the API directly. In the browser, the public store reads go through the
 * store's same-origin proxy instead (`browserProxyStoreFor`).
 */
export const publicApiClient = new ApiClient(publicConfig().apiUrl);

/**
 * A store-scoped instance whose baseURL is the same-origin proxy route
 * (`storeApiPath`), so the httpOnly session cookie is sent with
 * every request and `lib/api/proxy.ts` turns it into a bearer token
 * server-side. It deliberately does NOT send `x-storefront-api-key` from the
 * browser: the proxy attaches it.
 *
 * The timeout is wider than the direct client's because a proxied call may
 * include one refresh round trip plus a retry.
 */
export function createStoreApiClient(storeRef: string): ApiClient {
  return new ApiClient(storeApiPath(storeRef, "backend"), {
    withApiKey: false,
    storeRef,
    timeout: 20000,
  });
}

// Export the class for custom instances
export { ApiClient };

/** Axios headers as a plain record of lowercase names to string values. */
function plainHeaders(headers: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const source =
    headers && typeof (headers as { toJSON?: unknown }).toJSON === "function"
      ? (headers as { toJSON(): Record<string, unknown> }).toJSON()
      : ((headers ?? {}) as Record<string, unknown>);
  for (const [name, value] of Object.entries(source)) {
    if (value == null) continue;
    out[name.toLowerCase()] = Array.isArray(value)
      ? value.join(", ")
      : String(value);
  }
  return out;
}
