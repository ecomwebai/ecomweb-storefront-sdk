import { describe, expect, it, vi } from "vitest";
import { BlogApi } from "./api";

function http(response: Record<string, unknown>) {
  return {
    get: vi.fn().mockResolvedValue(response),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  };
}

describe("BlogApi comments", () => {
  it("sends limit, offset and sort_order", async () => {
    const pub = http({ success: true, data: [{ id: 1 }] });
    const api = new BlogApi(pub, http({ success: true, data: [] }));

    await api.getPostComments("s", 5, { limit: 20, offset: 40, sort_order: "desc" });

    expect(pub.get).toHaveBeenCalledWith(
      "/storefront/stores/s/blog/posts/5/comments?limit=20&offset=40&sort_order=desc"
    );
  });

  it("keeps the bare path when no paging is given", async () => {
    const pub = http({ success: true, data: [] });
    const api = new BlogApi(pub, http({ success: true, data: [] }));

    await api.getPostComments("s", 5);

    expect(pub.get).toHaveBeenCalledWith("/storefront/stores/s/blog/posts/5/comments");
  });

  it("returns the total from x-total-count, through the customer's client when asked", async () => {
    const pub = http({ success: true, data: [] });
    const auth = http({
      success: true,
      data: [{ id: 1 }, { id: 2 }],
      headers: { "x-total-count": "250" },
    });
    const api = new BlogApi(pub, auth);

    const page = await api.getPostCommentsPage("s", 5, { limit: 2 }, { asCustomer: true });

    expect(page).toEqual({ items: [{ id: 1 }, { id: 2 }], total: 250 });
    expect(pub.get).not.toHaveBeenCalled();
  });

  it("gives a null total when the client passes no headers", async () => {
    const api = new BlogApi(
      http({ success: true, data: [{ id: 1 }] }),
      http({ success: true, data: [] })
    );

    expect(await api.getPostCommentsPage("s", 5)).toEqual({
      items: [{ id: 1 }],
      total: null,
    });
  });
});
