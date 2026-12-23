import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPublicConfigForTests } from "./config/public";
import { resolveTransformedImageUrl } from "./storage";

const CDN = "https://cdn.test/store/0f3a9c1be27d4a6680ab/catalog/a.jpg";

describe("CDN image URLs", () => {
  beforeEach(() => {
    resetPublicConfigForTests();
    vi.stubEnv("ECOMWEB_MODE", "multi");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://apibase.test/api/v1");
    vi.stubEnv("NEXT_PUBLIC_PLATFORM_API_KEY", "pk_test");
    vi.stubEnv("NEXT_PUBLIC_ASSET_BASE_URL", "https://apibase.test");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_IMAGE_TRANSFORMATIONS", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("resizes on the URL's own host", () => {
    expect(
      resolveTransformedImageUrl(CDN, { width: 800, height: 800, quality: 85 })
    ).toBe(`${CDN}?width=800&height=800&resize=cover&quality=85`);
  });

  it("replaces a resize already in the URL", () => {
    expect(resolveTransformedImageUrl(`${CDN}?width=80`, { width: 200 })).toBe(
      `${CDN}?width=200&resize=cover&quality=80`
    );
  });

  it("keeps the original when resizing is off", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_IMAGE_TRANSFORMATIONS", "false");
    resetPublicConfigForTests();
    expect(resolveTransformedImageUrl(CDN, { width: 200 })).toBe(CDN);
  });

  it("still resolves the older form against the asset host", () => {
    const path = "public-cdn/store/store_7/catalog/a.jpg";
    expect(
      resolveTransformedImageUrl(
        `https://old.test/storage/v1/object/public/${path}`,
        { width: 200 }
      )
    ).toBe(
      `https://apibase.test/storage/v1/render/image/public/${path}?width=200&resize=cover&quality=80`
    );
  });

  it.each([
    "https://shop.test/store/a.jpg",
    "https://shop.test/store/short/a.jpg",
    "https://shop.test/a.jpg",
  ])("leaves %s alone", url => {
    expect(resolveTransformedImageUrl(url, { width: 200 })).toBe(url);
  });
});
