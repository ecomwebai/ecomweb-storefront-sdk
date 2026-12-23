import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveAssetUrl } from "./image-transform";

const CDN = "https://cdn.test/store/0f3a9c1be27d4a6680ab/catalog/a.jpg";

describe("CDN image URLs", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_ASSET_BASE_URL", "https://apibase.test");
    vi.stubEnv("NEXT_PUBLIC_ENABLE_IMAGE_TRANSFORMATIONS", "true");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("resizes on the URL's own host", () => {
    expect(resolveAssetUrl(CDN, { width: 800, height: 800, quality: 85 })).toBe(
      `${CDN}?width=800&height=800&resize=cover&quality=85`
    );
  });

  it("replaces a resize already in the URL", () => {
    expect(resolveAssetUrl(`${CDN}?width=80`, { width: 200 })).toBe(
      `${CDN}?width=200&resize=cover&quality=80`
    );
  });

  it("keeps the original when resizing is off", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_IMAGE_TRANSFORMATIONS", "false");
    expect(resolveAssetUrl(CDN, { width: 200 })).toBe(CDN);
  });

  it("still resolves the older form against the asset host", () => {
    const path = "public-cdn/store/store_7/catalog/a.jpg";
    expect(
      resolveAssetUrl(`https://old.test/storage/v1/object/public/${path}`, {
        width: 200,
      })
    ).toBe(
      `https://apibase.test/storage/v1/render/image/public/${path}?width=200&resize=cover&quality=80`
    );
  });

  it.each([
    "https://shop.test/store/a.jpg",
    "https://shop.test/store/short/a.jpg",
    "https://shop.test/a.jpg",
  ])("leaves %s alone", url => {
    expect(resolveAssetUrl(url, { width: 200 })).toBe(url);
  });
});
