import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InternalAxiosRequestConfig } from "axios";
import { publicConfig, resetPublicConfigForTests } from "../config";
import { ApiClient } from "./client";

const nextHeaders = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));
vi.mock("next/headers", () => nextHeaders);

const SECRET = "sk_storefront_test";
const KEY = "x-storefront-api-key";

describe("ApiClient: which key it sends", () => {
  const sent: InternalAxiosRequestConfig[] = [];

  function clientFor(
    baseUrl = publicConfig().apiUrl,
    options?: ConstructorParameters<typeof ApiClient>[1]
  ) {
    const client = new ApiClient(baseUrl, options);
    client.getAxiosInstance().defaults.adapter = async config => {
      sent.push(config);
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    return client;
  }
  const header = (name: string) => sent[0]!.headers.get(name) ?? null;

  beforeEach(() => {
    sent.length = 0;
    vi.stubEnv("NEXT_PUBLIC_ECOMWEB_MODE", "single");
    vi.stubEnv("NEXT_PUBLIC_ECOMWEB_STORE_REF", "abc12345");
    vi.stubEnv("NEXT_PUBLIC_ECOMWEB_PUBLISHABLE_KEY", "pk_test");
    vi.stubEnv("NEXT_PUBLIC_ECOMWEB_API_URL", "https://api.test/api/v1");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://shop.test");
    vi.stubEnv("ECOMWEB_SECRET_KEY", SECRET);
    vi.stubEnv("CLIENT_IP_HEADER", "cf-connecting-ip");
    vi.stubEnv("CLIENT_IP_FORWARDER_SECRET", "");
    resetPublicConfigForTests();
    nextHeaders.cookies.mockReset().mockResolvedValue({ get: () => undefined });
    nextHeaders.headers.mockReset().mockResolvedValue(
      new Headers({
        "cf-connecting-ip": "5.5.5.5",
        "x-forwarded-for": "9.9.9.9",
      })
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetPublicConfigForTests();
  });

  it("server: the secret key and the shopper's IP", async () => {
    await clientFor().get("/storefront/stores/abc12345/menus/ref/main-menu");
    expect(header(KEY)).toBe(SECRET);
    expect(header("x-forwarded-for")).toBe("5.5.5.5");
    expect(header("x-ecomweb-forwarder-secret")).toBeNull();
  });

  it("server: adds the forwarder secret when it is set", async () => {
    vi.stubEnv("CLIENT_IP_FORWARDER_SECRET", "fwd");
    await clientFor().get("/x");
    expect(header("x-ecomweb-forwarder-secret")).toBe("fwd");
  });

  it("server, multi mode: the platform secret key", async () => {
    vi.stubEnv("NEXT_PUBLIC_ECOMWEB_MODE", "multi");
    vi.stubEnv("PLATFORM_SECRET_KEY", "sk_platform_test");
    resetPublicConfigForTests();
    await clientFor().get("/x");
    expect(header(KEY)).toBe("sk_platform_test");
  });

  it("browser: only the publishable key", async () => {
    vi.stubGlobal("window", {});
    await clientFor().get("/x");
    expect(header(KEY)).toBe("pk_test");
    expect(header("x-forwarded-for")).toBeNull();
  });

  it("build (no secret key): the publishable key", async () => {
    vi.stubEnv("ECOMWEB_SECRET_KEY", "");
    await clientFor().get("/x");
    expect(header(KEY)).toBe("pk_test");
    expect(header("x-forwarded-for")).toBeNull();
  });

  it("outside a request: the secret key, no IP", async () => {
    nextHeaders.headers.mockRejectedValue(new Error("outside a request"));
    await clientFor().get("/x");
    expect(header(KEY)).toBe(SECRET);
    expect(header("x-forwarded-for")).toBeNull();
  });

  it.each([
    ["another base URL", "https://evil.test", "/x"],
    ["an absolute URL", undefined, "https://evil.test/x"],
    ["a protocol-relative URL", undefined, "//evil.test/x"],
  ])("never sends the secret key to %s", async (_name, base, url) => {
    await clientFor(base).get(url);
    expect(header(KEY)).toBe("pk_test");
    expect(header("x-forwarded-for")).toBeNull();
  });

  it("keeps a key the caller set, and adds none to the proxy client", async () => {
    await clientFor().get("/x", { headers: { [KEY]: "pk_other" } });
    expect(header(KEY)).toBe("pk_other");
    sent.length = 0;
    await clientFor(undefined, { withApiKey: false }).get("/x");
    expect(header(KEY)).toBeNull();
  });
});
