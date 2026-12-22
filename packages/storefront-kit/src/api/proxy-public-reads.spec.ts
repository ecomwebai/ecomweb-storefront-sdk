import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { handleBackendProxy } from "./proxy";

const refresh = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({
  tokens: { access_token: "stale", refresh_token: "r" } as unknown,
}));
vi.mock("../auth/sdk", () => ({
  backendBaseUrl: () => "http://api.test",
  storefrontSecretKey: () => "sk_test",
  createAuthApi: () => ({ refresh }),
}));
vi.mock("../auth/cookies", async original => ({
  ...(await original<object>()),
  readAuthCookies: () => session.tokens,
}));

let sent: Headers[] = [];
let reply: () => Response;

beforeEach(() => {
  sent = [];
  refresh.mockReset().mockResolvedValue({ success: false });
  reply = () => new Response("{}", { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: URL, init: RequestInit) => {
      sent.push(new Headers(init.headers));
      return reply();
    })
  );
});
afterEach(() => vi.unstubAllGlobals());

const read = (rest: string[], headers: Record<string, string> = {}) => {
  const path = ["storefront", "stores", "abc", ...rest];
  return handleBackendProxy(
    new NextRequest(`http://shop.test/api/backend/${path.join("/")}?page=1`, {
      headers: { "sec-fetch-site": "same-origin", ...headers },
    }),
    "abc",
    path
  );
};

describe("handleBackendProxy — public reads", () => {
  it("forwards catalog search with the secret key and no session", async () => {
    const res = await read(["search", "catalog"]);
    expect(res.status).toBe(200);
    expect(String((fetch as any).mock.calls[0][0])).toBe(
      "http://api.test/storefront/stores/abc/search/catalog?page=1"
    );
    expect(sent[0]!.get("x-storefront-api-key")).toBe("sk_test");
    expect(sent[0]!.get("authorization")).toBeNull();
  });

  it("uses the session for a shopper read, unless marked anonymous", async () => {
    const comments = ["blog", "posts", "1", "comments"];
    await read(comments);
    await read(comments, { "x-ecomweb-anonymous-read": "1" });
    expect(sent[0]!.get("authorization")).toBe("Bearer stale");
    expect(sent[1]!.get("authorization")).toBeNull();
    expect(sent[1]!.get("x-ecomweb-anonymous-read")).toBeNull();
  });

  it("ignores the anonymous marker on a private route", async () => {
    await read(["cart"], { "x-ecomweb-anonymous-read": "1" });
    expect(sent[0]!.get("authorization")).toBe("Bearer stale");
  });

  it("passes totals and Retry-After, and keeps the cache lifetime private", async () => {
    reply = () =>
      new Response("[]", {
        headers: {
          "x-total-count": "250",
          "retry-after": "7",
          "cache-control": "public, max-age=86400",
          "set-cookie": "a=b",
        },
      });
    const res = await read(["shipping", "locations"]);
    expect(res.headers.get("x-total-count")).toBe("250");
    expect(res.headers.get("retry-after")).toBe("7");
    expect(res.headers.get("cache-control")).toBe("private, max-age=86400");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("never passes a cache lifetime on a private route", async () => {
    reply = () =>
      new Response("{}", { headers: { "cache-control": "max-age=60" } });
    expect((await read(["cart"])).headers.get("cache-control")).toBeNull();
  });

  it("takes the browser's preview token on a read, never on a private route", async () => {
    await read(["collections"], { "x-store-preview": "tok" });
    await read(["cart"], { "x-store-preview": "tok" });
    expect(sent[0]!.get("x-store-preview")).toBe("tok");
    expect(sent[1]!.get("x-store-preview")).toBeNull();
  });
});
