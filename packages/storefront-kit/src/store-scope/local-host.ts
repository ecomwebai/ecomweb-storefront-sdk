/**
 * Path-based dev access: only outside production, and only the host named
 * exactly `localhost`, `127.0.0.1` or `[::1]` (port ignored). A look-alike such
 * as `mylocalhostshop.com` is a store host, so a client cannot choose the
 * served store through the path there.
 */
export function isLocalDevelopmentHost(host: string): boolean {
  if (process.env.NODE_ENV === "production") return false;
  const hostname = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1)
    : host.split(":")[0]!;
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname.toLowerCase());
}
