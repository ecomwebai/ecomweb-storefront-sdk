/**
 * Reading and validating the shopper's IP, with no secret and no server
 * config, so code that is also in the browser bundle (api/server-headers.ts)
 * can share it with the server-only auth/client-ip.ts.
 */

/** Must match `FORWARDER_SECRET_HEADER` in the api repo's client-ip.ts. */
export const FORWARDER_SECRET_HEADER = "x-ecomweb-forwarder-secret";

const IPV4 =
  /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * A syntactic IPv4/IPv6 check that works in every runtime this module is
 * bundled for (Node route handlers and the middleware), hence no `node:net`.
 * IPv6 syntax is delegated to the WHATWG URL parser, which rejects anything
 * that is not a valid IPv6 literal inside brackets.
 */
export function isIpAddress(value: string): boolean {
  if (IPV4.test(value)) return true;
  if (!value.includes(":") || !/^[0-9a-fA-F:.]+$/.test(value)) return false;
  try {
    new URL(`http://[${value}]/`);
    return true;
  } catch {
    return false;
  }
}

/** The trimmed value when it is one well-formed IP, else `undefined`. */
export function validIp(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed && isIpAddress(trimmed) ? trimmed : undefined;
}

/**
 * @param clientIpHeader the `CLIENT_IP_HEADER` setting. With
 *   `cf-connecting-ip`, only that header counts (never a fallback to
 *   X-Forwarded-For, which the shopper controls there); otherwise the first
 *   (left-most) `x-forwarded-for` entry, else `x-real-ip`.
 */
export function shopperIpFrom(
  headers: { get(name: string): string | null },
  clientIpHeader: string | undefined
): string | undefined {
  if (clientIpHeader === "cf-connecting-ip") {
    return validIp(headers.get("cf-connecting-ip"));
  }
  return (
    validIp(headers.get("x-forwarded-for")?.split(",")[0]) ??
    validIp(headers.get("x-real-ip"))
  );
}
