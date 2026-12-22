import { afterEach, expect, it, vi } from "vitest";
import { pageTypeOf, sendWebVitals } from "./web-vitals-reporter";

afterEach(() => vi.unstubAllGlobals());

it("posts to the store's own proxy, without a key", async () => {
  const send = vi.fn(async (..._args: unknown[]) => new Response("{}"));
  vi.stubGlobal("fetch", send);
  await sendWebVitals("abc", { metrics: [] });
  const [url, init] = send.mock.calls[0] as [string, RequestInit];
  expect(url).toMatch(
    /^\/.*api\/backend\/storefront\/stores\/abc\/web-vitals$/
  );
  expect(new Headers(init.headers).has("x-storefront-api-key")).toBe(false);
});

it("reads the page type with or without a store prefix", () => {
  expect(pageTypeOf("/")).toBe("home");
  expect(pageTypeOf("/store/47cfcd50")).toBe("home");
  expect(pageTypeOf("/store/47cfcd50/products/shoe")).toBe("product");
  expect(pageTypeOf("/checkout")).toBe("checkout");
});
