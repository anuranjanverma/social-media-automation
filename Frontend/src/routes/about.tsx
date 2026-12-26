import { createFileRoute, Link } from "@tanstack/react-router";
import { CheckCircle2, Database, HardDrive, ShieldCheck, Sparkles } from "lucide-react";
import { PublicChrome, PUBLIC_FONT_LINKS } from "@/components/public-chrome";

export const Route = createFileRoute("/about")({
  head: () => ({
    meta: [
      { title: "About — SocialAI Studio" },
      { name: "description", content: "What SocialAI Studio is, who it is for and how its local-first design keeps your content private." },
      { property: "og:title", content: "About — SocialAI Studio" },
      { property: "og:description", content: "What SocialAI Studio is, who it is for and how its local-first design keeps your content private." },
    ],
    links: PUBLIC_FONT_LINKS,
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
    <PublicChrome>
      <div className="pd-page">
        <p className="pd-eyebrow">About</p>
        <h1 className="pd-title">A social content studio that lives on your PC.</h1>
        <p className="pd-intro">
          SocialAI Studio helps freelancers and small teams plan a season of social posts and articles for their clients —
          without handing a copy of their content to another web service.
        </p>

        <div className="pd-cards">
          {VALUES.map((v) => (
            <div key={v.title} className="pd-card">
              <v.icon className="pd-icon" aria-hidden="true" />
              <h2>{v.title}</h2>
              <p>{v.body}</p>
            </div>
          ))}
        </div>

        <div className="pd-prose-body pd-about-sections">
          <section className="pd-section">
            <h2>Who it is for</h2>
            <div className="pd-section-body">
              <p>
                Freelance social media managers, solo consultants and small agencies who plan content for several clients.
                Each client gets its own calendars, brand voices, campaigns and connected accounts.
              </p>
            </div>
          </section>
          <section className="pd-section">
            <h2>How the two modes work</h2>
            <div className="pd-section-body">
              <p>
                Run <code className="pd-code">python main.py</code> on Windows to start the local backend with a SQLite file,
                the background publishing worker and password-protected sign-in. If the backend is not running, the studio
                opens in browser-only mode and keeps data in that browser&apos;s storage.
              </p>
              <p className="pd-callout">
                <Database className="pd-icon-inline" aria-hidden="true" />
                <span>
                  In both modes your content stays on your machine. See our{" "}
                  <Link to="/privacy" className="pd-link">Privacy Policy</Link> for details.
                </span>
              </p>
            </div>
          </section>
        </div>
      </div>
    </PublicChrome>
  );
}
