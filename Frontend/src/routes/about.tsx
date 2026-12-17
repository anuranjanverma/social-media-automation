import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Database, HardDrive, ShieldCheck, Sparkles } from "lucide-react";
import { SiteChrome } from "@/components/site-chrome";

export const Route = createFileRoute("/about")({
  head: () => ({
    meta: [
      { title: "About — SocialAI Studio" },
      { name: "description", content: "What SocialAI Studio is, who it is for and how its local-first design keeps your content private." },
      { property: "og:title", content: "About — SocialAI Studio" },
      { property: "og:description", content: "What SocialAI Studio is, who it is for and how its local-first design keeps your content private." },
    ],
  }),
  component: AboutPage,
});

const VALUES = [
  { icon: Sparkles, title: "AI assists, you decide", body: "AI suggests events, drafts and refines content. Approvals stay manual so nothing is published without your review." },
  { icon: HardDrive, title: "Your computer is the server", body: "The studio runs against a local SQLite file. There is no cloud account to create and no hosted dashboard." },
  { icon: ShieldCheck, title: "Credentials stay encrypted", body: "Platform tokens and app secrets are encrypted on your PC before they are saved." },
  { icon: CheckCircle2, title: "Every action is logged", body: "Approvals, edits, scheduling and publish attempts are recorded in the local activity log." },
];

function AboutPage() {
  return (
    <SiteChrome>
      <div className="mx-auto w-full max-w-4xl px-4 py-12 sm:px-6 lg:py-16">
        <p className="text-xs font-semibold uppercase tracking-wide text-highlight">About</p>
        <h1 className="mt-2 text-4xl font-semibold sm:text-5xl">A social content studio that lives on your PC.</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          SocialAI Studio helps freelancers and small teams plan a season of social posts and articles for their clients —
          without handing a copy of their content to another web service.
        </p>

        <div className="mt-10 grid gap-4 sm:grid-cols-2">
          {VALUES.map((v) => (
            <div key={v.title} className="rounded-2xl border bg-card p-5 shadow-soft">
              <v.icon className="h-5 w-5 text-primary" />
              <h2 className="mt-3 text-lg font-semibold">{v.title}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">{v.body}</p>
            </div>
          ))}
        </div>

        <section className="mt-12 space-y-4 text-[15px] leading-relaxed text-muted-foreground">
          <h2 className="font-display text-2xl font-semibold text-foreground">Who it is for</h2>
          <p>
            Freelance social media managers, solo consultants and small agencies who plan content for several clients.
            Each client gets its own calendars, brand voices, campaigns and connected accounts.
          </p>
          <h2 className="font-display text-2xl font-semibold text-foreground">How the two modes work</h2>
          <p>
            Run <code className="rounded bg-muted px-1">python main.py</code> on Windows to start the local backend with a SQLite file, the background
            publishing worker and password-protected sign-in. If the backend is not running, the studio opens in browser-only mode and keeps
            data in that browser's storage.
          </p>
          <p className="flex items-start gap-2">
            <Database className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            In both modes your content stays on your machine. See our <Link to="/privacy" className="font-medium text-primary underline">Privacy Policy</Link> for
            details.
          </p>
        </section>
      </div>
    </SiteChrome>
  );
}
