import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { handleAuthRoute } from "./route-handlers";

const m = vi.hoisted(() => ({
  register: vi.fn(),
  verifyEmail: vi.fn(),
  changeEmail: vi.fn(),
  confirmEmailChange: vi.fn(),
  me: vi.fn(),
  createLoginRequest: vi.fn(),
  exchangeLoginCode: vi.fn(),
}));
vi.mock("./sdk", () => ({ createAuthApi: () => m }));

// Path-scoped (shared host) cookies keep the bare name, so the names below
// do not depend on NODE_ENV.
const STORE = "s1";
const PATH = `/store/${STORE}`;
const VB = `ecomweb_sf_${STORE}_vb`;
const CB = `ecomweb_sf_${STORE}_cb`;

function post(action: string, body: unknown, cookie?: string) {
  return new NextRequest(`https://shop.example.com${PATH}/api/auth/${action}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "content-type": "application/json",
      "x-ecomweb-host-mapped": "0",
      ...(cookie && { cookie }),
    },
  });
}

const ok = <T>(data: T) => ({ success: true, data });

describe("email-proof bindings", () => {
  beforeEach(() => vi.clearAllMocks());

  it("keeps the register binding in an httpOnly cookie, never in the body", async () => {
    m.register.mockResolvedValue(
      ok({ identity: null, verification_binding: "bind-v" })
    );
    const res = await handleAuthRoute(
      post("register", { email: "a@b.c", password: "pw" }),
      STORE,
      ["register"]
    );

    expect(await res.json()).toEqual({ registered: true });
    const cookie = res.cookies.get(VB);
    expect(cookie?.value).toBe("bind-v");
    expect(cookie).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: PATH,
      maxAge: 86400,
    });
  });

  it("sets no cookie when an older API returns no binding", async () => {
    m.register.mockResolvedValue(ok({ identity: null }));
    const res = await handleAuthRoute(
      post("register", { email: "a@b.c", password: "pw" }),
      STORE,
      ["register"]
    );
    expect(res.cookies.get(VB)).toBeUndefined();
  });

  it("sends the cookie's binding on verify-email, then clears it", async () => {
    m.verifyEmail.mockResolvedValue(ok({ verified: true }));
    const res = await handleAuthRoute(
      post("verify-email", { token: "tok" }, `${VB}=bind-v`),
      STORE,
      ["verify-email"]
    );

    expect(m.verifyEmail).toHaveBeenCalledWith("tok", "bind-v");
    expect(res.cookies.get(VB)).toMatchObject({ value: "", maxAge: 0 });
  });

  it("verifies without a binding when the cookie is gone", async () => {
    m.verifyEmail.mockResolvedValue(ok({ verified: true }));
    await handleAuthRoute(post("verify-email", { token: "tok" }), STORE, [
      "verify-email",
    ]);
    expect(m.verifyEmail).toHaveBeenCalledWith("tok", undefined);
  });

  it("keeps the change-email binding in its own cookie", async () => {
    m.changeEmail.mockResolvedValue(
      ok({ sent: true, confirmation_binding: "bind-c" })
    );
    const res = await handleAuthRoute(
      post(
        "change-email",
        { current_password: "pw", new_email: "n@b.c" },
        `ecomweb_sf_${STORE}_at=a; ecomweb_sf_${STORE}_rt=r`
      ),
      STORE,
      ["change-email"]
    );

    expect(await res.json()).toEqual({ sent: true });
    expect(res.cookies.get(CB)).toMatchObject({
      value: "bind-c",
      httpOnly: true,
      maxAge: 3600,
    });
    expect(res.cookies.get(VB)).toBeUndefined();
  });

  it("sends the change-email binding on confirm, then clears it", async () => {
    m.confirmEmailChange.mockResolvedValue(ok({ changed: true }));
    const res = await handleAuthRoute(
      post("change-email/confirm", { token: "tok" }, `${CB}=bind-c; ${VB}=x`),
      STORE,
      ["change-email", "confirm"]
    );

    expect(m.confirmEmailChange).toHaveBeenCalledWith("tok", "bind-c");
    expect(res.cookies.get(CB)).toMatchObject({ value: "", maxAge: 0 });
  });
});

describe("the hosted login page", () => {
  const LOGIN = `ecomweb_sf_${STORE}_login`;
  const AT = `ecomweb_sf_${STORE}_at`;
  const ORIGIN = "https://shop.example.com";

  function get(actionAndQuery: string, cookie?: string, hostMapped = true) {
    const path = hostMapped ? "" : PATH;
    return new NextRequest(`${ORIGIN}${path}/api/auth/${actionAndQuery}`, {
      headers: {
        "x-ecomweb-host-mapped": hostMapped ? "1" : "0",
        ...(cookie && { cookie }),
      },
    });
  }
  const start = (query = "", hostMapped = true) =>
    handleAuthRoute(get(`start${query}`, undefined, hostMapped), STORE, [
      "start",
    ]);
  const attemptOf = (res: Response & { cookies: any }) =>
    JSON.parse(res.cookies.get(LOGIN)!.value);
  const callback = (query: string, attempt?: object, hostMapped = true) =>
    handleAuthRoute(
      get(
        `callback${query}`,
        attempt && `${LOGIN}=${encodeURIComponent(JSON.stringify(attempt))}`,
        hostMapped
      ),
      STORE,
      ["callback"]
    );
  const ATTEMPT = { state: "STATE", verifier: "VERIFIER", next: "/account" };

  beforeEach(() => {
    vi.clearAllMocks();
    m.createLoginRequest.mockResolvedValue(
      ok({ url: "https://accounts.example/login?request=R", expires_in: 1800 })
    );
    m.exchangeLoginCode.mockResolvedValue(
      ok({ access_token: "AT", refresh_token: "RT", identity: { id: "i" } })
    );
  });

  it("start sends the challenge out and keeps the verifier in the cookie", async () => {
    const res = await start("?next=%2Fcheckout%3Fa%3D1");
    expect(res.headers.get("location")).toBe(
      "https://accounts.example/login?request=R"
    );
    expect(res.headers.get("cache-control")).toBe("no-store");

    const attempt = attemptOf(res);
    expect(attempt.next).toBe("/checkout?a=1");
    expect(attempt.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(res.cookies.get(LOGIN)).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 1800,
    });

    const { createHash } = await import("node:crypto");
    expect(m.createLoginRequest).toHaveBeenCalledWith({
      return_url: `${ORIGIN}/api/auth/callback`,
      state: attempt.state,
      code_challenge: createHash("sha256")
        .update(attempt.verifier)
        .digest("base64url"),
    });
  });

  it("start comes back to the store's path on the shared host", async () => {
    const res = await start("", false);
    expect(m.createLoginRequest.mock.calls[0]![0].return_url).toBe(
      `${ORIGIN}${PATH}/api/auth/callback`
    );
    expect(res.cookies.get(LOGIN)?.path).toBe(PATH);
  });

  it.each(["https://evil.com", "//evil.com", "/%5Cevil.com", `/${"a".repeat(3000)}`])(
    "start drops an off-site or oversized next (%s)",
    async next => {
      expect(attemptOf(await start(`?next=${next}`)).next).toBe("/");
    }
  );

  it("start goes to the error page when the API refuses", async () => {
    m.createLoginRequest.mockResolvedValue({
      success: false,
      error: { statusCode: 403, message: "x" },
    });
    const res = await start();
    expect(res.headers.get("location")).toBe(
      `${ORIGIN}/auth/error?error=login_unavailable`
    );
    expect(res.cookies.get(LOGIN)).toBeUndefined();
  });

  it("callback exchanges the code, sets the session and goes to next", async () => {
    const res = await callback("?code=C&state=STATE", ATTEMPT);
    expect(m.exchangeLoginCode).toHaveBeenCalledWith({
      code: "C",
      code_verifier: "VERIFIER",
    });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/account`);
    expect(res.cookies.get(AT)).toMatchObject({ value: "AT", httpOnly: true });
    expect(res.cookies.get(LOGIN)).toMatchObject({ value: "", maxAge: 0 });
  });

  it("callback without a next goes to the store's home", async () => {
    const res = await callback(
      "?code=C&state=STATE",
      { ...ATTEMPT, next: "/" },
      false
    );
    expect(res.headers.get("location")).toBe(`${ORIGIN}${PATH}/`);
  });

  it.each([
    ["no cookie (someone else's link)", "?code=C&state=STATE", undefined],
    ["another state", "?code=C&state=OTHER", ATTEMPT],
    ["no state", "?code=C", ATTEMPT],
    ["no code", "?state=STATE", ATTEMPT],
    ["a malformed cookie", "?code=C&state=STATE", { state: "STATE" }],
  ])("callback never redeems the code with %s", async (_l, query, attempt) => {
    const res = await callback(query, attempt);
    expect(m.exchangeLoginCode).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(
      `${ORIGIN}/auth/error?error=login_failed`
    );
    expect(res.cookies.get(AT)).toBeUndefined();
  });

  it("callback re-checks the next it kept", async () => {
    const res = await callback("?code=C&state=STATE", {
      ...ATTEMPT,
      next: "https://evil.com/x",
    });
    expect(res.headers.get("location")).toBe(`${ORIGIN}/`);
  });
});
