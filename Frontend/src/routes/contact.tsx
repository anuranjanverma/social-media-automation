import { createFileRoute } from "@tanstack/react-router";
import { BookOpen, Mail, MessageSquare, ShieldQuestion } from "lucide-react";
import { PublicChrome, PUBLIC_FONT_LINKS } from "@/components/public-chrome";

export const Route = createFileRoute("/contact")({
  head: () => ({
    meta: [
      { title: "Contact & Help — SocialAI Studio" },
      { name: "description", content: "Get help with SocialAI Studio or reach the team about privacy, terms or a technical issue." },
      { property: "og:title", content: "Contact & Help — SocialAI Studio" },
      { property: "og:description", content: "Get help with SocialAI Studio or reach the team." },
    ],
    links: PUBLIC_FONT_LINKS,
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
    <PublicChrome>
      <div className="pd-page">
        <p className="pd-eyebrow">Contact &amp; Help</p>
        <h1 className="pd-title">How can we help?</h1>
        <p className="pd-intro">
          SocialAI Studio is a local desktop-style application. Before sending a message, the launcher commands below solve
          most problems.
        </p>

        <section className="pd-panel">
          <h2>Quick checks</h2>
          <ul>
            <li><code className="pd-code">python main.py --check</code> verifies Python, Node, dependencies and the database.</li>
            <li><code className="pd-code">python main.py --status</code> shows whether the backend and frontend are running.</li>
            <li><code className="pd-code">python main.py --logs</code> prints the latest log lines.</li>
            <li><code className="pd-code">python main.py --backup</code> writes and verifies a database backup.</li>
          </ul>
        </section>

        <div className="pd-cards pd-cards-3">
          {TOPICS.map((t) => (
            <div key={t.title} className="pd-card">
              <t.icon className="pd-icon" aria-hidden="true" />
              <h2>{t.title}</h2>
              <p>{t.body}</p>
            </div>
          ))}
        </div>

        <section className="pd-panel pd-panel-row">
          <Mail className="pd-icon" aria-hidden="true" />
          <div>
            <h2>Email</h2>
            <p>
              You can reach the SocialAI Studio maintainer at{" "}
              <a href="mailto:support@socialai.studio" className="pd-link">support@socialai.studio</a>.
              Include your operating system, the app version shown in Settings, and the exact message you saw. Never include
              passwords, API keys or access tokens.
            </p>
          </div>
        </section>
      </div>
    </PublicChrome>
  );
}
