import { createFileRoute, Link } from "@tanstack/react-router";
import { Prose, Section, PublicChrome, PUBLIC_FONT_LINKS } from "@/components/public-chrome";

export const Route = createFileRoute("/privacy")({
  head: () => ({
    meta: [
      { title: "Privacy Policy — SocialAI Studio" },
      { name: "description", content: "How SocialAI Studio handles your data: it stays on your computer, and only third-party services you connect receive content." },
      { property: "og:title", content: "Privacy Policy — SocialAI Studio" },
      { property: "og:description", content: "How SocialAI Studio handles your data: it stays on your computer." },
    ],
    links: PUBLIC_FONT_LINKS,
  }),
  component: PrivacyPage,
});

function PrivacyPage() {
  return (
    <PublicChrome>
      <Prose
        eyebrow="Legal"
        title="Privacy Policy"
        intro="SocialAI Studio runs on your own computer. We do not operate a cloud service that collects your content."
        updated="December 17, 2026"
      >
        <Section heading="1. Data stored on your computer">
          <p>
            When you run the studio with the local backend, your calendars, events, clients, posts, media, brand voices,
            activity log and sign-in accounts are stored in a SQLite database file on your PC (by default{" "}
            <code className="pd-code">Frontend/data/socialai.sqlite</code>). In browser-only mode the data is kept in that browser&apos;s
            local storage.
          </p>
          <p>We do not receive, host, sell or share a copy of this data.</p>
        </Section>

        <Section heading="2. AI providers you configure">
          <p>
            When you generate events, posts or articles, the prompts you choose to send are transmitted directly from your computer to the AI
            provider you configured (for example an API endpoint you entered in the AI Provider Manager). The provider&apos;s own privacy policy
            applies to those requests. Your API keys are stored locally and are never sent anywhere else.
          </p>
        </Section>

        <Section heading="3. Social accounts and publishing">
          <p>
            If you connect a social platform or WordPress site, authorization and publishing requests go directly from your computer to that
            platform. OAuth tokens and app secrets are encrypted on your PC. Access tokens are never written to logs.
          </p>
        </Section>

        <Section heading="4. Sign-in and security">
          <p>
            When password sign-in is enabled, your password is stored only as a salted PBKDF2 hash. Session tokens are stored as a SHA-256
            digest on your computer. The local backend accepts requests only from this computer and the studio&apos;s own address, and refuses
            requests from other websites.
          </p>
        </Section>

        <Section heading="5. Technical logs">
          <p>
            The local backend writes logs to <code className="pd-code">Frontend/data/logs</code> on your computer. Logs record
            request paths and errors, never request bodies, passwords or tokens. They stay on your PC unless you choose to share them.
          </p>
        </Section>

        <Section heading="6. Analytics and cookies">
          <p>
            The studio includes no advertising trackers or third-party analytics. It sets a single essential session cookie (or header token)
            to keep you signed in to the local backend; it is not used for tracking.
          </p>
        </Section>

        <Section heading="7. Cookies on this website">
          <p>
            This public website does not set advertising cookies. Fonts are requested from Google Fonts when the page loads.
          </p>
        </Section>

        <Section heading="8. Your choices">
          <p>
            Because the data lives on your computer, you can view, export, back up or delete all of it at any time. The studio&apos;s Database page
            lets you download a verified backup or wipe all app data.
          </p>
        </Section>

        <Section heading="9. Changes to this policy">
          <p>If this policy changes, the updated date above will change and the new version will be shown on this page.</p>
        </Section>

        <Section heading="10. Contact">
          <p>
            Questions about privacy can be sent using the details on our <Link to="/contact" className="pd-link">Contact</Link> page.
          </p>
        </Section>
      </Prose>
    </PublicChrome>
  );
}
