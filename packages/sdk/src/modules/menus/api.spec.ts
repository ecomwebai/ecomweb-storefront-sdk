import { describe, expect, it, vi } from "vitest";
import { MenusApi } from "./api";

describe("MenusApi.getByRef", () => {
  const get = vi.fn(async () => ({ success: true, data: { id: 1 } }));

  it("asks for the items by default", async () => {
    get.mockClear();
    await new MenusApi({ get } as any).getByRef("abc", "main");
    expect(get).toHaveBeenCalledWith(
      "/storefront/stores/abc/menus/ref/main?include_items=true"
    );
  });

  it("sends include_items=false when the items are not wanted", async () => {
    get.mockClear();
    await new MenusApi({ get } as any).getByRef("abc", "main", false);
    expect(get).toHaveBeenCalledWith(
      "/storefront/stores/abc/menus/ref/main?include_items=false"
    );
  });
});
