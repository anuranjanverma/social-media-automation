import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Loader2 } from "lucide-react";
import { AppShell } from "@/components/app-shell";
import { getDb } from "@/lib/db";
import { authStatus, authStatusQuery } from "@/lib/auth";

// The local database lives in this window (or on this PC via the Python backend), so these pages render client-side.
// In Python-backend mode every /_app page is private and requires a signed-in session.
export const Route = createFileRoute("/_app")({
  ssr: false,
  beforeLoad: async ({ context }) => {
    const status = await authStatus();
    context.queryClient.setQueryData(authStatusQuery.queryKey, status);
    if (status.mode === "python" && !status.authenticated) {
      throw redirect({ to: "/login", replace: true });
    }
    await getDb();
  },
  pendingComponent: () => (
    <div className="flex min-h-screen items-center justify-center gap-3 text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin" /> Opening your local database…
    </div>
  ),
  errorComponent: ({ error }) => (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h1 className="text-2xl font-semibold">The local database could not open</h1>
        <p className="mt-2 text-sm text-muted-foreground">{(error as Error).message}</p>
        <button className="mt-4 rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground" onClick={() => location.reload()}>Try again</button>
      </div>
    </div>
  ),
  component: PrivateApp,
});

/** Re-checks the session while the studio stays open, so an expired or revoked session returns to sign-in. */
function PrivateApp() {
  const navigate = useNavigate();
  const { data: status } = useQuery({ ...authStatusQuery, refetchInterval: 60_000 });
  useEffect(() => {
    if (status?.mode === "python" && !status.authenticated) {
      navigate({ to: "/login", replace: true });
    }
  }, [status, navigate]);
  return <AppShell />;
}
