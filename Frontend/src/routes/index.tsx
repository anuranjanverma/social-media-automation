import { createFileRoute, Link } from "@tanstack/react-router";
import { BookOpen, CalendarDays, CheckCircle2, Database, Megaphone, PenLine, ShieldCheck, Sparkles, Workflow } from "lucide-react";
import { SiteChrome } from "@/components/site-chrome";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "SocialAI Studio — local AI event & social planner" },
      { name: "description", content: "Offline-first studio for AI event calendars, three-month planning and approved scheduling on your own PC." },
      { property: "og:title", content: "SocialAI Studio — local AI event & social planner" },
      { property: "og:description", content: "Offline-first studio for AI event calendars, three-month planning and approved scheduling on your own PC." },
    ],
  }),
  component: HomePage,
});

const FEATURES = [
  { icon: CalendarDays, title: "Global & client calendars", body: "Plan event calendars by hand or let AI fill observances, awareness days and campaigns." },
  { icon: Sparkles, title: "AI Content Studio", body: "Draft posts and articles in your brand voice, from approved calendar entries." },
  { icon: PenLine, title: "Brand voices", body: "Keep tone, audience and guidelines per client so drafts stay on-brand." },
  { icon: CheckCircle2, title: "Approve before publishing", body: "Nothing is scheduled or sent until you review and approve it." },
  { icon: Megaphone, title: "Campaigns & posts", body: "Group posts into campaigns and track every approval and publish attempt." },
  { icon: Workflow, title: "Background automation", body: "The local worker publishes approved posts on schedule and syncs status." },
  { icon: BookOpen, title: "Blog & WordPress", body: "Write articles and publish to WordPress.com or self-hosted sites." },
  { icon: ShieldCheck, title: "Private by design", body: "Your data stays on your PC in a local SQLite file you control." },
  { icon: Database, title: "Backups & export", body: "One-click verified backups and restore when you need them." },
];

function HomePage() {
  return (
    <SiteChrome>
      <section className="bg-hero">
        <div className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6 lg:py-24">
          <p className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            <Sparkles className="h-3.5 w-3.5 text-highlight" /> Local-first social planning
          </p>
          <h1 className="mt-5 max-w-3xl text-4xl font-semibold leading-tight sm:text-6xl">
            Plan a season of content without leaving your own computer.
          </h1>
          <p className="mt-5 max-w-2xl text-lg text-muted-foreground">
            SocialAI Studio turns event calendars into approved social posts and blog articles. Every draft, schedule and
            approval lives in a local SQLite database on your PC — nothing is uploaded to us.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <a href="#features" className="inline-flex h-11 items-center rounded-lg bg-primary px-5 text-sm font-medium text-primary-foreground shadow hover:bg-primary/90">
              Explore the features
            </a>
            <Link to="/about" className="inline-flex h-11 items-center rounded-lg border border-input bg-background px-5 text-sm font-medium shadow-sm hover:bg-accent hover:text-accent-foreground">
              Why local-first?
            </Link>
          </div>
        </div>
      </section>

      <section id="features" className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6">
        <h2 className="text-3xl font-semibold sm:text-4xl">Everything in one studio</h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">Built for freelancers and small teams who manage social content for a handful of clients.</p>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {FEATURES.map((f) => (
            <div key={f.title} className="rounded-2xl border bg-card p-5 shadow-soft">
              <f.icon className="h-5 w-5 text-primary" />
              <h3 className="mt-3 text-lg font-semibold">{f.title}</h3>
              <p className="mt-1.5 text-sm text-muted-foreground">{f.body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="border-y bg-card/60">
        <div className="mx-auto grid w-full max-w-6xl gap-8 px-4 py-16 sm:px-6 md:grid-cols-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-highlight">How it works</p>
            <h2 className="mt-2 text-3xl font-semibold">Three steps, fully under your control</h2>
            <p className="mt-2 text-sm text-muted-foreground">Run it locally with <code className="rounded bg-muted px-1 font-mono text-xs">python main.py</code>, or use browser-only mode with no backend at all.</p>
          </div>
          <ol className="space-y-4 md:col-span-2 md:grid md:grid-cols-2 md:gap-4 md:space-y-0">
            {[
              ["Plan", "Create a global or client calendar and generate events with your preferred AI provider."],
              ["Create", "Draft posts and long-form articles from approved events and brand voice guidelines."],
              ["Approve", "Review every draft. Only approved items can be scheduled or published."],
              ["Publish", "The local worker publishes on schedule and records each attempt in the activity log."],
            ].map(([t, b], i) => (
              <li key={t} className="rounded-2xl border bg-background p-5 shadow-soft">
                <span className="grid h-8 w-8 place-items-center rounded-full bg-accent font-display text-base font-semibold text-accent-foreground">{i + 1}</span>
                <h3 className="mt-3 text-lg font-semibold">{t}</h3>
                <p className="mt-1 text-sm text-muted-foreground">{b}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </SiteChrome>
  );
}
