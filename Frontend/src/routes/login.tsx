import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Lock, Loader2, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SiteChrome } from "@/components/site-chrome";
import { authStatusQuery, login, setupOwner } from "@/lib/auth";

export const Route = createFileRoute("/login")({
  head: () => ({
    meta: [
      { title: "Sign in — SocialAI Studio" },
      { name: "description", content: "Sign in to the private SocialAI Studio workspace." },
      { property: "og:title", content: "Sign in — SocialAI Studio" },
      { property: "og:description", content: "Sign in to the private SocialAI Studio workspace." },
      { name: "robots", content: "noindex, nofollow" },
    ],
  }),
  component: LoginPage,
});

function LoginPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: status, isLoading, error, refetch } = useQuery(authStatusQuery);

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Already signed in (or browser-only mode with no server): go to the studio.
  const ready = !!status && (status.mode === "browser" || status.authenticated);
  useEffect(() => {
    if (ready) navigate({ to: "/dashboard", replace: true });
  }, [ready, navigate]);

  if (isLoading) {
    return (
      <AuthFrame title="Sign in">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Checking your local backend…
        </div>
      </AuthFrame>
    );
  }

  if (error || !status) {
    return (
      <AuthFrame title="Sign in">
        <p className="text-sm text-destructive">Could not reach the local backend: {(error as Error)?.message ?? "unknown error"}</p>
        <Button className="mt-4" variant="outline" onClick={() => refetch()}>Try again</Button>
      </AuthFrame>
    );
  }

  const setupMode = status.mode === "python" && status.setup_required;

  if (ready) {
    return (
      <AuthFrame title="Sign in">
        <Loader2 className="h-4 w-4 animate-spin" />
      </AuthFrame>
    );
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (setupMode) {
      if (password.length < 10) {
        setFormError("Password must be at least 10 characters.");
        return;
      }
      if (password !== confirm) {
        setFormError("The two passwords do not match.");
        return;
      }
      if (!/^[A-Za-z0-9._-]{3,64}$/.test(username.trim())) {
        setFormError("Username must be 3–64 characters using letters, numbers, dots, dashes or underscores.");
        return;
      }
    } else if (!username.trim() || !password) {
      setFormError("Enter your username and password.");
      return;
    }
    setBusy(true);
    try {
      if (setupMode) {
        await setupOwner({ username: username.trim(), password, display_name: displayName.trim() });
      } else {
        await login({ username: username.trim(), password });
      }
      await qc.invalidateQueries({ queryKey: ["auth"] });
      navigate({ to: "/dashboard", replace: true });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthFrame title={setupMode ? "Create your studio account" : "Sign in to your studio"}>
      <p className="text-sm text-muted-foreground">
        {setupMode
          ? "This is the first run on this PC. Create the owner account that unlocks the private studio pages."
          : "Enter the local account you created for this PC. Only signed-in sessions can open the studio."}
      </p>
      <form className="mt-5 space-y-4" onSubmit={submit} noValidate>
        {setupMode && (
          <div className="space-y-1.5">
            <Label htmlFor="display-name">Display name (optional)</Label>
            <Input id="display-name" name="display_name" autoComplete="name" placeholder="e.g. Priyank" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="username">Username</Label>
          <Input id="username" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={username} onChange={(e) => setUsername(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input id="password" name="password" type="password" autoComplete={setupMode ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} />
          {setupMode && <p className="text-xs text-muted-foreground">At least 10 characters. Use a passphrase unique to this computer.</p>}
        </div>
        {setupMode && (
          <div className="space-y-1.5">
            <Label htmlFor="confirm">Confirm password</Label>
            <Input id="confirm" name="confirm_password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
        )}
        {formError && <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">{formError}</p>}
        <Button type="submit" className="w-full" disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
          {setupMode ? "Create account and enter" : "Sign in"}
        </Button>
      </form>
      <div className="mt-6 space-y-2 border-t pt-4 text-xs text-muted-foreground">
        <p className="flex items-start gap-2">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
          Passwords are hashed on your PC and session tokens are stored hashed. The studio never sends them anywhere.
        </p>
        <p>
          <Link to="/" className="font-medium text-primary hover:underline">Back to the public site</Link>
        </p>
      </div>
    </AuthFrame>
  );
}

function AuthFrame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <SiteChrome>
      <div className="mx-auto flex w-full max-w-md flex-col justify-center px-4 py-14 sm:px-6 lg:py-20">
        <div className="rounded-2xl border bg-card p-6 shadow-lift sm:p-8">
          <p className="text-xs font-semibold uppercase tracking-wide text-highlight">Private studio</p>
          <h1 className="mt-2 text-3xl font-semibold">{title}</h1>
          <div className="mt-4">{children}</div>
        </div>
      </div>
    </SiteChrome>
  );
}
