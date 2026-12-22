import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AxiosAdapter, AxiosRequestConfig } from "axios";
import { publicConfig } from "../config";
import {
  SKIP_STORE_PREVIEW,
  storePreviewCookieName,
} from "../stores/store-preview-cookie";
import { ApiClient } from "./client";
import { clearServerReadCache } from "./server-read-cache";

const nextHeaders = vi.hoisted(() => ({ cookies: vi.fn(), headers: vi.fn() }));
vi.mock("next/headers", () => nextHeaders);

const STORE = "/storefront/stores/s1?include_config=1";
const MENU = "/storefront/stores/s1/menus/ref/main?include_items=true";
const REDIRECT = "/storefront/stores/s1/url-redirects/lookup?path=%2Fold";

// As the SDK passes it on: an extra key axios ignores.
const skipPreview = SKIP_STORE_PREVIEW as AxiosRequestConfig;

describe("server read cache", () => {
  let client: ApiClient;
  let answer: () => unknown;
  const adapter = vi.fn<AxiosAdapter>();
  const calls = () => adapter.mock.calls.length;
  const previewing = (on: boolean) =>
    nextHeaders.cookies.mockResolvedValue({
      get: (name: string) =>
        on && name === storePreviewCookieName("/")
          ? { value: "tok" }
          : undefined,
    });

  beforeEach(() => {
    clearServerReadCache();
    vi.useFakeTimers();
    vi.stubEnv("NODE_ENV", "production");
    vi.spyOn(console, "error").mockImplementation(() => {});
    nextHeaders.headers.mockResolvedValue(new Headers());
    previewing(false);
    answer = () => ({ items: [{ name: "a" }] });
    adapter.mockReset().mockImplementation(async config => ({
      data: answer(),
      status: 200,
      statusText: "OK",
      headers: { "X-Total-Count": "3" },
      config,
    }));
    client = new ApiClient(publicConfig().apiUrl);
    client.getAxiosInstance().defaults.adapter = adapter;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([STORE, MENU, REDIRECT])("reuses %s for 30 s", async url => {
    const first = await client.get(url);
    vi.advanceTimersByTime(29_000);
    expect(await client.get(url)).toEqual(first);
    expect(first.headers?.["x-total-count"]).toBe("3");
    expect(calls()).toBe(1);
    vi.advanceTimersByTime(1_000);
    await client.get(url);
    expect(calls()).toBe(2);
  });

  it("reuses a redirect lookup that found nothing", async () => {
    answer = () => ({ success: true, data: null });
    await client.get(REDIRECT, skipPreview);
    await client.get(REDIRECT, skipPreview);
    expect(calls()).toBe(1);
  });

  it("keeps stores, menus and paths apart", async () => {
    await client.get(MENU);
    await client.get(MENU.replace("s1", "s2"));
    await client.get(MENU.replace("main", "footer"));
    await client.get(REDIRECT);
    await client.get(`${REDIRECT}2`);
    expect(calls()).toBe(5);
  });

  it.each([
    "/storefront/stores/s1/products?page=1",
    "/storefront/stores/s1/products/slug/shoe",
    "/storefront/stores/s1/search/catalog?q=*",
    "/storefront/stores/s1/promotions/suggestions",
    "/storefront/stores/s1/payment-methods",
    "/storefront/stores/domain/shop.example",
    `/storefront/stores/s1/url-redirects/lookup?path=/${"a".repeat(1000)}`,
  ])("never keeps %s", async url => {
    await client.get(url);
    await client.get(url);
    expect(calls()).toBe(2);
  });

  it("neither reads nor keeps a previewer's answer", async () => {
    previewing(true);
    answer = () => "draft";
    await client.get(STORE);
    expect(adapter.mock.calls[0]![0].headers.get("x-store-preview")).toBe(
      "tok"
    );
    previewing(false);
    answer = () => "public";
    expect((await client.get(STORE)).data).toBe("public");
    previewing(true);
    answer = () => "draft";
    expect((await client.get(STORE)).data).toBe("draft");
    previewing(false);
    expect((await client.get(STORE)).data).toBe("public");
  });

  it.each([
    { headers: { "x-storefront-api-key": "other" } },
    { headers: { "x-store-preview": "tok" }, ...skipPreview },
    { params: { extra: 1 } },
  ])("goes to the API for a request with its own options", async options => {
    await client.get(STORE);
    await client.get(STORE, options);
    await client.get(STORE, options);
    expect(calls()).toBe(3);
  });

  it("does not keep a failure", async () => {
    adapter.mockRejectedValueOnce(new Error("down"));
    expect((await client.get(STORE)).success).toBe(false);
    expect((await client.get(STORE)).success).toBe(true);
  });

  it("sends one request for reads made together", async () => {
    const results = await Promise.all([1, 2, 3].map(() => client.get(MENU)));
    expect(calls()).toBe(1);
    expect(results.every(result => result.success)).toBe(true);
  });

  it("does not hand one shopper's failure to another", async () => {
    adapter.mockRejectedValueOnce(new Error("429"));
    const [a, b] = await Promise.all([client.get(MENU), client.get(MENU)]);
    expect([a!.success, b!.success]).toEqual([false, true]);
  });

  it("gives each caller its own copy", async () => {
    type Menu = { items: { name: string }[] };
    for (let i = 0; i < 3; i++) {
      const { data } = await client.get<Menu>(MENU);
      expect(data!.items[0]!.name).toBe("a");
      data!.items[0]!.name = "changed";
    }
  });

  it("is off outside production and in the browser", async () => {
    vi.stubEnv("NODE_ENV", "development");
    await client.get(MENU);
    await client.get(MENU);
    expect(calls()).toBe(2);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubGlobal("window", { location: { pathname: "/" } });
    await client.get(MENU);
    await client.get(MENU);
    expect(calls()).toBe(4);
  });

  it("is off for another host", async () => {
    const other = new ApiClient("https://other.example/api");
    other.getAxiosInstance().defaults.adapter = adapter;
    await other.get(MENU);
    await other.get(MENU);
    expect(calls()).toBe(2);
  });
});
