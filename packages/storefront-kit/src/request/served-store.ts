/**
 * The store this request serves, stamped by the middleware (the host's store
 * on a store host, the path's store on localhost, the configured one in single
 * mode). The middleware always deletes any client copy first, so a server-side
 * reader can trust it. Absent when no store was resolved. No `server-only`:
 * the middleware imports it.
 */
export const SERVED_STORE_HEADER = "x-ecomweb-served-store";

/**
 * The API routes a browser calls on a store's own host, which name no store.
 * The same paths as the middleware's second matcher
 * (`storefrontMiddlewareConfig`), so in multi mode a stamp there is the
 * middleware's too. Compared against the raw path: an encoded spelling the
 * matcher would miss does not count either.
 */
export function isRootApiPath(pathname: string): boolean {
  return /^\/api\/(backend|auth)\//.test(pathname);
}
