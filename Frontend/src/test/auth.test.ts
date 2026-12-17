import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKEND_URL, getSessionToken, setSessionToken } from "@/lib/db/python";
import { authStatus, changePassword, login, logout, setupOwner } from "@/lib/auth";

const user = { id: "usr_1", username: "owner", display_name: "Owner", role: "owner" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("local backend auth client", () => {
  beforeEach(() => {
    setSessionToken(null);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("degrades to browser-only mode when no backend answers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(authStatus()).resolves.toEqual({
      mode: "browser",
      setup_required: false,
      authenticated: true,
      user: null,
    });
  });

  it("reads the backend status and sends the stored session header", async () => {
    setSessionToken("stored-token");
    const fetchMock = vi.fn().mockResolvedValue(
      json({ ok: true, setup_required: false, authenticated: true, user }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(authStatus()).resolves.toEqual({
      mode: "python",
      setup_required: false,
      authenticated: true,
      user,
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`${BACKEND_URL}/api/auth/status`);
    expect(init.credentials).toBe("include");
    expect(new Headers(init.headers).get("X-SocialAI-Session")).toBe("stored-token");
  });

  it("reports setup_required before the first account exists", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(json({ ok: true, setup_required: true, authenticated: false, user: null })),
    );
    const status = await authStatus();
    expect(status).toMatchObject({ mode: "python", setup_required: true, authenticated: false, user: null });
  });

  it("stores the session token returned by setup and login, and clears it on logout", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ ok: true, user, session: "setup-token" }))
      .mockResolvedValueOnce(json({ ok: true, user, session: "login-token" }))
      .mockResolvedValueOnce(json({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      setupOwner({ username: "owner", password: "correct-horse-battery", display_name: "Owner" }),
    ).resolves.toEqual(user);
    expect(getSessionToken()).toBe("setup-token");

    await expect(login({ username: "owner", password: "correct-horse-battery" })).resolves.toEqual(user);
    expect(getSessionToken()).toBe("login-token");

    const [, logoutInit] = await (async () => {
      await logout();
      return fetchMock.mock.calls[2]!;
    })();
    expect(new Headers(logoutInit.headers).get("X-SocialAI-Session")).toBe("login-token");
    expect(getSessionToken()).toBeNull();
  });

  it("clears the stored session even when logout fails and surfaces server errors", async () => {
    setSessionToken("live-token");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Backend down." }, 500)));
    await expect(logout()).rejects.toThrow("Backend down.");
    expect(getSessionToken()).toBeNull();
  });

  it("surfaces the backend error message on failed sign-in and change password", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Incorrect username or password." }, 401)));
    await expect(login({ username: "owner", password: "wrong-password" })).rejects.toThrow(
      "Incorrect username or password.",
    );
    expect(getSessionToken()).toBeNull();

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Current password is incorrect." }, 403)));
    await expect(
      changePassword({ current_password: "wrong-password", new_password: "another-long-password" }),
    ).rejects.toThrow("Current password is incorrect.");
  });
});
