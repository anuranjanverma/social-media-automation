import { createFileRoute } from "@tanstack/react-router";
import { BookOpen, Mail, MessageSquare, ShieldQuestion } from "lucide-react";
import { SiteChrome } from "@/components/site-chrome";

export const Route = createFileRoute("/contact")({
  head: () => ({
    meta: [
      { title: "Contact & Help — SocialAI Studio" },
      { name: "description", content: "Get help with SocialAI Studio or reach the team about privacy, terms or a technical issue." },
      { property: "og:title", content: "Contact & Help — SocialAI Studio" },
      { property: "og:description", content: "Get help with SocialAI Studio or reach the team." },
    ],
  }),
  component: ContactPage,
});

const TOPICS = [
  { icon: MessageSquare, title: "Something is not working", body: "Check the launcher log with `python main.py --logs`, then share the error line and what you were doing." },
  { icon: ShieldQuestion, title: "Security or privacy question", body: "Ask about local storage, sign-in, backups or connected accounts. Please never send passwords or API keys." },
  { icon: BookOpen, title: "Connecting an AI provider or platform", body: "Describe the provider or platform and the step where it failed so we can point you to the right setting." },
];

function ContactPage() {
  return (
    <SiteChrome>
      <div className="mx-auto w-full max-w-4xl px-4 py-12 sm:px-6 lg:py-16">
        <p className="text-xs font-semibold uppercase tracking-wide text-highlight">Contact & Help</p>
        <h1 className="mt-2 text-4xl font-semibold sm:text-5xl">How can we help?</h1>
        <p className="mt-4 text-lg text-muted-foreground">
          SocialAI Studio is a local desktop-style application. Before sending a message, the launcher commands below solve most problems.
        </p>

        <section className="mt-8 rounded-2xl border bg-card p-5 shadow-soft">
          <h2 className="text-lg font-semibold">Quick checks</h2>
          <ul className="mt-3 space-y-2 text-sm text-muted-foreground">
            <li><code className="rounded bg-muted px-1">python main.py --check</code> verifies Python, Node, dependencies and the database.</li>
            <li><code className="rounded bg-muted px-1">python main.py --status</code> shows whether the backend and frontend are running.</li>
            <li><code className="rounded bg-muted px-1">python main.py --logs</code> prints the latest log lines.</li>
            <li><code className="rounded bg-muted px-1">python main.py --backup</code> writes and verifies a database backup.</li>
          </ul>
        </section>

        <div className="mt-8 grid gap-4 sm:grid-cols-3">
          {TOPICS.map((t) => (
            <div key={t.title} className="rounded-2xl border bg-card p-5 shadow-soft">
              <t.icon className="h-5 w-5 text-primary" />
              <h2 className="mt-3 text-base font-semibold">{t.title}</h2>
              <p className="mt-1.5 text-sm text-muted-foreground">{t.body}</p>
            </div>
          ))}
        </div>

        <section className="mt-8 flex items-start gap-3 rounded-2xl border bg-card p-5 shadow-soft">
          <Mail className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
          <div>
            <h2 className="text-lg font-semibold">Email</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              You can reach the SocialAI Studio maintainer at{" "}
              <a href="mailto:support@socialai.studio" className="font-medium text-primary underline">support@socialai.studio</a>.
              Include your operating system, the app version shown in Settings, and the exact message you saw. Never include passwords,
              API keys or access tokens.
            </p>
          </div>
        </section>
      </div>
    </SiteChrome>
  );
}
