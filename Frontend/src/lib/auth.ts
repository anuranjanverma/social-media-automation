// Signs in to the local Python backend and gates the private studio pages.
//
// The backend issues a random session token on login and stores only its
// SHA-256 digest. The token is kept in localStorage so a reload stays signed
// in, and is sent as X-SocialAI-Session (cookies are SameSite and may not be
// sent between localhost:8080 and 127.0.0.1:8765). In browser-only mode
// (sql.js with no Python backend) there is no server to sign in to, so the
// portal opens without a password and local data stays in this browser.
import { queryOptions } from "@tanstack/react-query";
import { BACKEND_URL, getSessionToken, setSessionToken } from "./db/python";

export type AuthUser = {
  id: string;
  username: string;
  display_name: string;
  role: string;
};

export type AuthStatus = {
  mode: "python" | "browser";
  setup_required: boolean;
  authenticated: boolean;
  user: AuthUser | null;
};

type ErrorBody = { error?: string };

async function readError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as ErrorBody;
    if (body.error) return body.error;
  } catch {
    /* not JSON */
  }
  return `Request failed (HTTP ${res.status}).`;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const session = getSessionToken();
  if (session) headers["X-SocialAI-Session"] = session;
  const res = await fetch(`${BACKEND_URL}${path}`, {
    method: "POST",
    credentials: "include",
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await readError(res));
  return (await res.json()) as T;
}

/** Checks whether the PC backend is running and who is signed in. */
export async function authStatus(): Promise<AuthStatus> {
  const headers = new Headers();
  const session = getSessionToken();
  if (session) headers.set("X-SocialAI-Session", session);
  let res: Response;
  try {
    res = await fetch(`${BACKEND_URL}/api/auth/status`, {
      credentials: "include",
      headers,
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // No backend reachable: fall back to browser-only mode (no server to sign in to).
    return { mode: "browser", setup_required: false, authenticated: true, user: null };
  }
  if (!res.ok) throw new Error(await readError(res));
  const status = (await res.json()) as {
    setup_required: boolean;
    authenticated: boolean;
    user: AuthUser | null;
  };
  return {
    mode: "python",
    setup_required: status.setup_required,
    authenticated: status.authenticated,
    user: status.user,
  };
}

export const authStatusQuery = queryOptions({
  queryKey: ["auth", "status"],
  queryFn: authStatus,
  staleTime: 10_000,
});

function remember<T extends { session?: string }>(result: T): Omit<T, "session"> {
  if (typeof result.session === "string" && result.session) setSessionToken(result.session);
  const { session: _session, ...rest } = result;
  return rest;
}

export async function setupOwner(input: {
  username: string;
  password: string;
  display_name: string;
}): Promise<AuthUser> {
  const result = remember(await post<{ ok: true; user: AuthUser; session?: string }>("/api/auth/setup", input));
  return result.user;
}

export async function login(input: { username: string; password: string }): Promise<AuthUser> {
  const result = remember(await post<{ ok: true; user: AuthUser; session?: string }>("/api/auth/login", input));
  return result.user;
}

export async function logout(): Promise<void> {
  try {
    await post<{ ok: true }>("/api/auth/logout", {});
  } finally {
    setSessionToken(null);
  }
}

export async function changePassword(input: {
  current_password: string;
  new_password: string;
}): Promise<void> {
  await post<{ ok: true }>("/api/auth/change-password", input);
}
