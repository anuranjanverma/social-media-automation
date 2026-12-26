import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { LogOut } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { HoldButton } from "@/components/action-buttons";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { TIMEZONES } from "@/lib/dates";
import { envQuery, useAppSettings } from "@/lib/hooks";
import { BACKEND_URL } from "@/lib/db/python";
import { authStatusQuery, changePassword, logout } from "@/lib/auth";
import * as repo from "@/lib/repo";

export const Route = createFileRoute("/_app/settings")({
  head: () => ({
    meta: [
      { title: "Settings — SocialAI Studio" },
      { name: "description", content: "Time zone, theme and local backend connection." },
      { property: "og:title", content: "Settings — SocialAI Studio" },
      { property: "og:description", content: "Time zone, theme and local backend connection." },
    ],
  }),
  component: SettingsPage,
});

function SettingsPage() {
  const qc = useQueryClient();
  const s = useAppSettings();
  const { data: env } = useQuery(envQuery);
  const set = async (k: string, v: string) => {
    await repo.setSetting(k, v);
    await repo.logActivity("settings.changed", `Setting "${k}" changed to ${v}`);
    qc.invalidateQueries();
    toast.success("Saved");
  };
  const zones = [...new Set([...TIMEZONES, ...(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [])])];
  return (
    <div className="max-w-2xl space-y-6">
      <PageHeader title="Settings" subtitle="Stored in your local database." />
      <section className="space-y-4 rounded-2xl border bg-card p-5 shadow-soft">
        <div className="space-y-1.5">
          <Label>App time zone (clock and new calendars)</Label>
          <Select value={s.timezone} onValueChange={(v) => set("timezone", v)}>
            <SelectTrigger className="w-72" aria-label="App time zone"><SelectValue /></SelectTrigger>
            <SelectContent className="max-h-72">{zones.map((z) => <SelectItem key={z} value={z}>{z}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Theme</Label>
          <Select value={s.theme} onValueChange={(v) => set("theme", v)}>
            <SelectTrigger className="w-72" aria-label="Theme"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="light">Light</SelectItem>
              <SelectItem value="dark">Dark</SelectItem>
              <SelectItem value="system">Follow Windows</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </section>
      <section className="space-y-2 rounded-2xl border bg-card p-5 text-sm shadow-soft">
        <h2 className="text-lg font-semibold">Where your data lives</h2>
        <p>{env?.location ?? "…"}</p>
        {env?.mode === "browser" ? (
          <p className="text-muted-foreground">
            The PC backend ({BACKEND_URL}) isn't running, so data is kept in this browser only. On your Windows PC run <code className="rounded bg-muted px-1">python main.py</code> to store everything in a SQLite file and run the background worker.
          </p>
        ) : (
          <p className="text-muted-foreground">Backend version {env?.health?.version}, schema {env?.health?.schema}.</p>
        )}
        <Button variant="outline" size="sm" onClick={() => location.reload()}>Re-check connection</Button>
      </section>
      <AccountSection />
    </div>
  );
}

function AccountSection() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: status } = useQuery(authStatusQuery);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (status?.mode !== "python" || !status.user) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (next.length < 10) return setErr("New password must be at least 10 characters.");
    if (next !== confirm) return setErr("The two new passwords do not match.");
    setBusy(true);
    try {
      await changePassword({ current_password: current, new_password: next });
      setCurrent("");
      setNext("");
      setConfirm("");
      toast.success("Password changed");
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : "Could not change password.");
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    try {
      await logout();
    } catch {
      /* session is cleared locally even if the backend is unreachable */
    }
    qc.clear();
    navigate({ to: "/login", replace: true });
  };

  return (
    <section className="space-y-4 rounded-2xl border bg-card p-5 shadow-soft">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Account</h2>
          <p className="text-sm text-muted-foreground">
            Signed in as <span className="font-medium text-foreground">{status.user.display_name || status.user.username}</span> (@{status.user.username} · {status.user.role})
          </p>
        </div>
        <HoldButton
          variant="outline"
          size="sm"
          holdMs={900}
          holdingLabel="Keep holding…"
          className="text-destructive hover:bg-destructive/10 hover:text-destructive"
          onHold={signOut}
        >
          <LogOut /> Hold to sign out
        </HoldButton>
      </div>
      <form className="space-y-4 border-t pt-4" onSubmit={submit} noValidate>
        <h3 className="text-sm font-semibold">Change password</h3>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="current-password">Current password</Label>
            <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">New password</Label>
            <Input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-password">Confirm new password</Label>
            <Input id="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
        </div>
        {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
        <Button type="submit" size="sm" disabled={busy}>Change password</Button>
        <p className="text-xs text-muted-foreground">At least 10 characters. Other signed-in sessions are signed out after a change.</p>
      </form>
    </section>
  );
}
