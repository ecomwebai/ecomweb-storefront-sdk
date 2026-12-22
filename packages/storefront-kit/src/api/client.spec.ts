import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AxiosError,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from "axios";
import { ApiClient } from "./client";
import {
  setBrowserStorePreviewToken,
  setStorePreviewRenewer,
} from "./store-preview-header";
import { SKIP_STORE_PREVIEW } from "../stores/store-preview-cookie";

// The server reads the request's token through `next/headers`.
const nextHeaders = vi.hoisted(() => ({
  cookies: vi.fn(),
  headers: vi.fn(),
}));
vi.mock("next/headers", () => nextHeaders);

const jar = (values: Record<string, string>) => ({
  get: (name: string) =>
    name in values ? { value: values[name]! } : undefined,
});

describe("ApiClient — X-Store-Preview", () => {
  let client: ApiClient;
  const sent: InternalAxiosRequestConfig[] = [];
  const previewHeader = () => sent[0]!.headers.get("x-store-preview");

  // Answers every request with `fail` when set, else a 200.
  let fail: ((config: InternalAxiosRequestConfig) => AxiosError) | null;

  beforeEach(() => {
    sent.length = 0;
    fail = null;
    nextHeaders.cookies
      .mockReset()
      .mockResolvedValue(jar({ ecw_store_preview: "srv" }));
    nextHeaders.headers.mockReset().mockResolvedValue(new Headers());
    client = new ApiClient("http://api.test");
    client.getAxiosInstance().defaults.adapter = async config => {
      sent.push(config);
      if (fail) throw fail(config);
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    // The response interceptor logs every failure.
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("on the server", () => {
    it("sends the request's preview cookie as x-store-preview on the server", async () => {
      await client.get("/x");
      expect(previewHeader()).toBe("srv");
    });

    it("keeps an explicit x-store-preview", async () => {
      await client.get("/x", { headers: { "x-store-preview": "mine" } });
      expect(previewHeader()).toBe("mine");
    });

    it("sends nothing when next/headers throws", async () => {
      nextHeaders.cookies.mockRejectedValue(
        new Error("cookies() was called outside a request scope")
      );
      const result = await client.get("/x");
      expect(result.success).toBe(true);
      expect(previewHeader()).toBeUndefined();
    });

    it("sends a preview host's token in place of the cookie", async () => {
      nextHeaders.headers.mockResolvedValue(
        new Headers({ "x-ecomweb-store-preview-token": "sp.tok" })
      );
      await client.get("/x");
      expect(previewHeader()).toBe("sp.tok");
    });

    it("ignores a browser token set on the server", async () => {
      setBrowserStorePreviewToken("leak");
      nextHeaders.cookies.mockResolvedValue(jar({}));
      await client.get("/x");
      expect(previewHeader()).toBeUndefined();
    });

    it("sends nothing for a call that opts out (SKIP_STORE_PREVIEW)", async () => {
      await client.get("/x", SKIP_STORE_PREVIEW as AxiosRequestConfig);
      expect(previewHeader()).toBeUndefined();
    });
  });

  describe("in the browser", () => {
    beforeEach(() => {
      vi.stubGlobal("window", {
        location: { href: "http://shop.test/p", pathname: "/p" },
      });
    });

    afterEach(() => {
      // Reset while `window` is still there: on the server it is a no-op.
      setBrowserStorePreviewToken(null);
      setStorePreviewRenewer(null);
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    const comingSoon403 = (config: InternalAxiosRequestConfig) =>
      new AxiosError("x", "ERR_BAD_REQUEST", config, null, {
        status: 403,
        data: { code: "STORE_COMING_SOON", details: { name: "A" } },
        statusText: "",
        headers: {},
        config,
      });

    it("sends the browser token", async () => {
      setBrowserStorePreviewToken("brw");
      await client.get("/x");
      expect(previewHeader()).toBe("brw");
    });

    it("never reads the request cookie there", async () => {
      await client.get("/x");
      expect(previewHeader()).toBeUndefined();
      expect(nextHeaders.cookies).not.toHaveBeenCalled();
    });

    it("redirects to /coming-soon on a STORE_COMING_SOON 403", async () => {
      fail = config =>
        new AxiosError("x", "ERR_BAD_REQUEST", config, null, {
          status: 403,
          data: { code: "STORE_COMING_SOON", details: { name: "A" } },
          statusText: "",
          headers: {},
          config,
        });

      const result = await client.get("/x");

      expect(result.success).toBe(false);
      expect(result.error?.error).toBe("STORE_COMING_SOON");
      expect(result.error?.details).toEqual({ name: "A" });
      expect(window.location.href).toBe("/coming-soon");
    });

    it("redirects a write to /coming-soon when not previewing", async () => {
      fail = comingSoon403;

      const result = await client.post("/x");

      expect(result.success).toBe(false);
      expect(result.error?.error).toBe("STORE_COMING_SOON");
      expect(window.location.href).toBe("/coming-soon");
    });

    it("treats HEAD in a preview as a read, not a refused write", async () => {
      setBrowserStorePreviewToken("brw");
      fail = comingSoon403;

      // ApiClient has no head(); the axios instance carries the interceptors.
      await expect(client.getAxiosInstance().head("/x")).rejects.toBeDefined();

      // A link preview has no renewer: like an expired GET, the preview ends.
      expect(window.location.href).toBe("/coming-soon");
    });

    it("renews on HEAD in a preview host's preview, like a GET", async () => {
      const renew = vi.fn();
      setBrowserStorePreviewToken("brw");
      setStorePreviewRenewer(renew);
      fail = comingSoon403;

      await expect(client.getAxiosInstance().head("/x")).rejects.toBeDefined();

      expect(renew).toHaveBeenCalledOnce();
      expect(window.location.href).toBe("http://shop.test/p");
    });

    it("never redirects a write in a preview", async () => {
      setBrowserStorePreviewToken("brw");
      fail = comingSoon403;

      const result = await client.post("/x");

      expect(result.success).toBe(false);
      expect(result.error?.error).toBe("STORE_COMING_SOON");
      expect(window.location.href).toBe("http://shop.test/p");
    });

    it("never redirects or renews on a write in a preview host's preview", async () => {
      const renew = vi.fn();
      setBrowserStorePreviewToken("brw");
      setStorePreviewRenewer(renew);
      fail = comingSoon403;

      await client.put("/x");
      await client.patch("/x");
      await client.delete("/x");

      expect(renew).not.toHaveBeenCalled();
      expect(window.location.href).toBe("http://shop.test/p");
    });

    it("redirects a GET when a link preview has expired", async () => {
      setBrowserStorePreviewToken("brw");
      fail = comingSoon403;

      const result = await client.get("/x");

      expect(result.error?.error).toBe("STORE_COMING_SOON");
      expect(window.location.href).toBe("/coming-soon");
    });

    it("renews instead of redirecting on a preview host", async () => {
      vi.useFakeTimers();
      const renew = vi.fn();
      setBrowserStorePreviewToken("brw");
      setStorePreviewRenewer(renew);
      fail = comingSoon403;

      await client.get("/x");
      await client.get("/y");

      expect(renew).toHaveBeenCalledOnce();
      expect(window.location.href).toBe("http://shop.test/p");

      vi.advanceTimersByTime(60_001);
      await client.get("/z");

      expect(renew).toHaveBeenCalledTimes(2);
      expect(window.location.href).toBe("http://shop.test/p");
    });

    it("does not redirect again from the coming soon page itself", async () => {
      window.location.href = "http://shop.test/coming-soon";
      window.location.pathname = "/coming-soon";
      fail = config =>
        new AxiosError("x", "ERR_BAD_REQUEST", config, null, {
          status: 403,
          data: { code: "STORE_COMING_SOON", details: { name: "A" } },
          statusText: "",
          headers: {},
          config,
        });

      const result = await client.get("/x");

      expect(result.error?.error).toBe("STORE_COMING_SOON");
      expect(window.location.href).toBe("http://shop.test/coming-soon");
    });

    it("never logs the preview token or the API key with a failure", async () => {
      setBrowserStorePreviewToken("brw.secret");
      fail = config =>
        new AxiosError("x", "ERR_BAD_REQUEST", config, null, {
          status: 403,
          data: { code: "STORE_COMING_SOON", details: { name: "A" } },
          statusText: "",
          headers: {},
          config,
        });

      await client.get("/x");

      // The request did carry both, so the log had them to leak.
      expect(previewHeader()).toBe("brw.secret");
      expect(sent[0]!.headers.get("x-storefront-api-key")).toBe("pk_test");
      const logged = vi.mocked(console.error).mock.calls;
      expect(logged).toHaveLength(1);
      const text = inspect(logged, { depth: 10 });
      expect(text).not.toContain("brw.secret");
      expect(text).not.toContain("pk_test");
      // Still enough to tell which call failed and how.
      expect(text).toContain("GET");
      expect(text).toContain("/x");
      expect(text).toContain("403");
      expect(text).toContain("STORE_COMING_SOON");
    });

    it("does not redirect on a STORE_UNAVAILABLE 404", async () => {
      fail = config =>
        new AxiosError("x", "ERR_BAD_REQUEST", config, null, {
          status: 404,
          data: { code: "STORE_UNAVAILABLE" },
          statusText: "",
          headers: {},
          config,
        });

      const result = await client.get("/x");

      expect(result.success).toBe(false);
      expect(result.error?.error).toBe("STORE_UNAVAILABLE");
      expect(window.location.href).toBe("http://shop.test/p");
    });
  });
});

describe("ApiClient — private routes", () => {
  const refusal = {
    success: false,
    error: { error: "STOREFRONT_PRIVATE_ROUTE", statusCode: 0 },
  };
  let calls: InternalAxiosRequestConfig[];

  const build = (baseUrl: string, withApiKey?: boolean, storeRef?: string) => {
    const c = new ApiClient(baseUrl, { withApiKey, storeRef });
    c.getAxiosInstance().defaults.adapter = async config => {
      calls.push(config);
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    return c;
  };

  beforeEach(() => {
    calls = [];
    nextHeaders.cookies.mockReset().mockResolvedValue(jar({}));
    nextHeaders.headers.mockReset().mockResolvedValue(new Headers());
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("the direct key client refuses a private path without calling axios", async () => {
    const direct = build("http://api.test", true);
    const res = await direct.post("/storefront/stores/a/orders", {});
    expect(res).toMatchObject(refusal);
    expect(calls).toHaveLength(0);
  });

  it("refuses with every verb, and still allows public reads", async () => {
    const direct = build("http://api.test", true);
    expect(await direct.get("/storefront/stores/a/cart")).toMatchObject(
      refusal
    );
    expect(
      await direct.put("/storefront/stores/a/cart/items/1", {})
    ).toMatchObject(refusal);
    expect(
      await direct.patch("/storefront/stores/a/customers/address/1", {})
    ).toMatchObject(refusal);
    expect(await direct.delete("/storefront/stores/a/cart")).toMatchObject(
      refusal
    );
    expect(calls).toHaveLength(0);
    await direct.get("/storefront/stores/a/products/1");
    expect(calls).toHaveLength(1);
  });

  it("logs the route pattern once, never the raw path", async () => {
    const direct = build("http://api.test", true);
    await direct.get("/storefront/stores/a/review-invitations/secret-token-1");
    await direct.get("/storefront/stores/a/review-invitations/secret-token-2");
    const logged = JSON.stringify((console.error as any).mock.calls);
    expect(logged).toContain("review-invitations/:token");
    expect(logged).not.toContain("secret-token");
    expect((console.error as any).mock.calls).toHaveLength(1);
  });

  it("a proxied store client sends the same call, without the store's ref", async () => {
    const proxied = build("/api/backend", false, "a");
    await proxied.post("/storefront/stores/a/orders", {});
    expect(calls.map(c => c.url)).toEqual(["/orders"]);
  });

  it("a proxied store client never shortens another store's path", async () => {
    const proxied = build("/api/backend", false, "a");
    await proxied.get("/storefront/stores/b/cart");
    expect(calls.map(c => c.url)).toEqual(["/storefront/stores/b/cart"]);
  });
});

describe("ApiClient — public reads in the browser", () => {
  let calls: InternalAxiosRequestConfig[];
  const build = (baseUrl = "http://api.test") => {
    const c = new ApiClient(baseUrl);
    c.getAxiosInstance().defaults.adapter = async config => {
      calls.push(config);
      return { data: {}, status: 200, statusText: "OK", headers: {}, config };
    };
    return c;
  };

  beforeEach(() => {
    calls = [];
    nextHeaders.cookies.mockReset().mockResolvedValue(jar({}));
    nextHeaders.headers.mockReset().mockResolvedValue(new Headers());
    vi.stubGlobal("window", {
      location: { href: "http://shop.test/p", pathname: "/p" },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("go to the store's proxy, with no key and marked anonymous", async () => {
    // "test-store" is the configured store (vitest.config.ts).
    await build().get(
      "/storefront/stores/test-store/search/catalog?q=*&page=1"
    );
    expect(calls[0]!.baseURL).toBe("/api/backend");
    expect(calls[0]!.url).toBe("/search/catalog?q=*&page=1");
    expect(calls[0]!.headers.get("x-storefront-api-key")).toBeFalsy();
    expect(calls[0]!.headers.get("x-ecomweb-anonymous-read")).toBe("1");
  });

  it("name the store when it is not this site's, so the proxy refuses them", async () => {
    await build().get("/storefront/stores/other/collections");
    expect(calls[0]!.baseURL).toBe("/api/backend");
    expect(calls[0]!.url).toBe("/storefront/stores/other/collections");
  });

  it("stay direct for an unlisted route, another host or the caller's own key", async () => {
    await build().get("/storefront/stores/domain/shop.example.com");
    await build("http://other.test").get("/storefront/stores/a/collections");
    await build().get("/storefront/stores/a/collections", {
      headers: { "x-storefront-api-key": "pk_mine" },
    });
    expect(calls.map(c => c.baseURL)).toEqual([
      "http://api.test",
      "http://other.test",
      "http://api.test",
    ]);
    expect(calls[2]!.headers.get("x-storefront-api-key")).toBe("pk_mine");
  });

  it("still go straight to the API on the server", async () => {
    vi.unstubAllGlobals();
    await build().get("/storefront/stores/a/search/catalog");
    expect(calls[0]!.baseURL).toBe("http://api.test");
    expect(calls[0]!.headers.get("x-ecomweb-anonymous-read")).toBeFalsy();
  });
});

describe("ApiClient — response headers", () => {
  beforeEach(() => {
    nextHeaders.cookies.mockReset().mockResolvedValue(jar({}));
    nextHeaders.headers.mockReset().mockResolvedValue(new Headers());
  });

  it("passes the response headers on, so totals can be read", async () => {
    const client = new ApiClient("http://api.test");
    client.getAxiosInstance().defaults.adapter = async config => ({
      data: [{ id: 1 }],
      status: 200,
      statusText: "OK",
      headers: { "X-Total-Count": "250", "content-type": "application/json" },
      config,
    });

    const res = await client.get<any[]>(
      "/storefront/stores/s/blog/posts/1/comments"
    );

    expect(res.success).toBe(true);
    expect(res.headers?.["x-total-count"]).toBe("250");
  });
});
