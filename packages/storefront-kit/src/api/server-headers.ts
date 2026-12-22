import { FORWARDER_SECRET_HEADER, shopperIpFrom } from "../auth/shopper-ip";
import { publicConfig } from "../config";
import { envValue } from "../config/schema";

/**
 * What the direct API client sends instead of the publishable key when it
 * runs on the server: the storefront secret key, plus the shopper's IP.
 *
 * The API limits a publishable key per IP address. A server has one address
 * for all its shoppers, so with that key a whole store shared one shopper's
 * allowance and pages failed with 429 STOREFRONT_RATE_LIMITED. A secret-key
 * call is counted per store, and per shopper by the IP forwarded here.
 *
 * This module is in the browser bundle too, so it cannot import the
 * `server-only` config/server.ts. It reads the variables by a computed name:
 * Next never inlines those, so no value can reach client code.
 *
 * Null in the browser, and when there is no secret key (`next build` gets
 * none): the caller then keeps the publishable key.
 */
export async function serverApiHeaders(): Promise<Record<
  string,
  string
> | null> {
  if (typeof window !== "undefined") return null;

  const env = process.env;
  const secretKey = envValue(
    env,
    publicConfig().mode === "multi"
      ? "PLATFORM_SECRET_KEY"
      : "ECOMWEB_SECRET_KEY"
  );
  // A publishable key here is a misconfiguration serverConfig() reports.
  if (!secretKey || secretKey.startsWith("pk_")) return null;

  const out: Record<string, string> = { "x-storefront-api-key": secretKey };
  const ip = await currentShopperIp(envValue(env, "CLIENT_IP_HEADER"));
  if (ip) {
    out["x-forwarded-for"] = ip;
    const forwarderSecret = envValue(env, "CLIENT_IP_FORWARDER_SECRET");
    if (forwarderSecret) out[FORWARDER_SECRET_HEADER] = forwarderSecret;
  }
  return out;
}

/** This request's shopper IP; undefined outside a request (build time). */
async function currentShopperIp(
  clientIpHeader: string | undefined
): Promise<string | undefined> {
  try {
    // Imported lazily, as in store-preview-header.ts.
    const { headers } = await import("next/headers");
    return shopperIpFrom(await headers(), clientIpHeader);
  } catch {
    return undefined;
  }
}
