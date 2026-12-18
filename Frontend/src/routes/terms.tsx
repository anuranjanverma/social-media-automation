import { createFileRoute, Link } from "@tanstack/react-router";
import { Prose, Section, PublicChrome, PUBLIC_FONT_LINKS } from "@/components/public-chrome";

export const Route = createFileRoute("/terms")({
  head: () => ({
    meta: [
      { title: "Terms & Conditions — SocialAI Studio" },
      { name: "description", content: "Terms for using SocialAI Studio, the local-first social planning application." },
      { property: "og:title", content: "Terms & Conditions — SocialAI Studio" },
      { property: "og:description", content: "Terms for using SocialAI Studio, the local-first social planning application." },
    ],
    links: PUBLIC_FONT_LINKS,
  }),
  component: TermsPage,
});

function TermsPage() {
  return (
    <PublicChrome>
      <Prose
        eyebrow="Legal"
        title="Terms & Conditions"
        intro="These terms describe what you can expect from SocialAI Studio and what you are responsible for when you use it."
        updated="December 17, 2026"
      >
        <Section heading="1. Acceptance">
          <p>By installing or using SocialAI Studio you agree to these terms. If you do not agree, do not use the application.</p>
        </Section>

        <Section heading="2. What the application is">
          <p>
            SocialAI Studio is a local application that helps you plan event calendars, draft social posts and blog articles, and publish
            approved content to accounts you control. It runs on your computer and relies on third-party AI providers and social platforms
            that you choose to connect.
          </p>
        </Section>

        <Section heading="3. Your responsibilities">
          <ul>
            <li>Keep the device and database file secure and make backups regularly.</li>
            <li>Use strong, unique passwords for the studio account and any connected services.</li>
            <li>Only connect accounts you are authorized to manage and publish to.</li>
            <li>Follow the terms of each AI provider and social platform you use.</li>
            <li>Ensure content you publish is accurate and lawful in the places where it is shown.</li>
          </ul>
        </Section>

        <Section heading="4. AI-generated content">
          <p>
            AI providers can make mistakes or produce incomplete or inaccurate output. You are responsible for reviewing every draft before
            approving it. The approval step exists precisely so that no content is scheduled or published without human review.
          </p>
        </Section>

        <Section heading="5. Third-party services">
          <p>
            Publishing to social platforms and WordPress, and generating content through AI providers, depends on services owned by other
            companies. Their availability, fees, limits and policies are outside our control. We do not guarantee that any platform will
            accept or display a post.
          </p>
        </Section>

        <Section heading="6. Publishing and failed attempts">
          <p>
            When a publish attempt fails, the studio records the error in its local activity log and surfaces it in the app. You are
            responsible for resolving account permission issues, expired tokens or platform limits.
          </p>
        </Section>

        <Section heading="7. Limitation of liability">
          <p>
            The application is provided &quot;as is&quot; and &quot;as available&quot;, without warranties of any kind. To the maximum extent
            permitted by law, we are not liable for lost data, lost profits, account actions taken by social platforms, or damages arising
            from content you choose to publish.
          </p>
        </Section>

        <Section heading="8. Changes">
          <p>We may update these terms; the updated date above will change when we do. Continued use after an update means you accept the revised terms.</p>
        </Section>

        <Section heading="9. Contact">
          <p>
            For questions about these terms, please use the details on our <Link to="/contact" className="pd-link">Contact</Link> page.
          </p>
        </Section>
      </Prose>
    </PublicChrome>
  );
}
