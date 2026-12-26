import { describe, expect, it } from "vitest";
import {
  ArticleError,
  buildArticlePrompt,
  generateArticle,
  imageFigure,
  mockArticleResponse,
  sanitizeArticleHtml,
  validateArticle,
} from "@/lib/article";

describe("WordPress article HTML allowlist", () => {
  it("drops scripts, styles, event handlers and javascript links", () => {
    const html =
      '<script>alert(1)</script><style>body{}</style><h2 onclick="alert(2)">Safe</h2>' +
      '<p>Hello <a href="javascript:alert(3)" onclick="x()">bad link</a> <strong>world</strong></p>' +
      '<iframe src="https://evil.example"></iframe><custom-tag>kept text</custom-tag>';
    const safe = sanitizeArticleHtml(html);
    expect(safe).not.toMatch(/script|style|iframe|onclick|javascript:/i);
    expect(safe).toContain("<h2>Safe</h2>");
    expect(safe).toContain("<strong>world</strong>");
    expect(safe).toContain("kept text");
  });

  it("keeps only http(s) links and hardens them", () => {
    const safe = sanitizeArticleHtml('<p><a href="https://example.com" title="x">link</a> <a href="/local">no</a></p>');
    expect(safe).toContain('href="https://example.com"');
    expect(safe).toContain('rel="noopener noreferrer"');
    expect(safe).toContain('target="_blank"');
    expect(safe).not.toContain('href="/local"');
    expect(safe).not.toContain("title=");
  });

  it("wraps plain text in paragraphs", () => {
    expect(sanitizeArticleHtml("First line\n\nSecond line")).toBe("<p>First line</p><p>Second line</p>");
  });

  it("keeps safe gallery images and strips unsafe ones", () => {
    const html =
      '<figure data-attachment="abc123" onclick="x()"><img src="/api/media/abc123" alt="Chart" onerror="evil()" /><figcaption>Chart</figcaption></figure>' +
      '<img src="javascript:alert(1)" alt="bad" />' +
      '<img src="https://cdn.example.com/pic.png" alt="Remote" />' +
      '<figure data-attachment="bad id!"><img src="/api/media/abc" /></figure>';
    const safe = sanitizeArticleHtml(html);
    expect(safe).toContain('<figure data-attachment="abc123">');
    expect(safe).toContain('<img src="/api/media/abc123" alt="Chart" loading="lazy">');
    expect(safe).toContain('<img src="https://cdn.example.com/pic.png" alt="Remote" loading="lazy">');
    expect(safe).not.toMatch(/onclick|onerror|javascript:/i);
    expect(safe).not.toContain("bad id!");
  });

  it("builds escaped image figures", () => {
    const figure = imageFigure({ id: "m1", url: "/api/media/m1", alt: 'A "quoted" <caption>' });
    expect(figure).toContain('data-attachment="m1"');
    expect(figure).toContain('src="/api/media/m1"');
    expect(figure).toContain("&quot;quoted&quot;");
    expect(figure).not.toContain("<caption>");
  });
});

describe("article validation", () => {
  it("normalises a valid article and caps tags and categories", () => {
    const article = validateArticle({
      title: "A & B",
      content_html: "<h2>Intro</h2><script>x()</script><p>Body</p>",
      tags: Array.from({ length: 15 }, (_, i) => `Tag ${i}`),
      categories: ["News", "Guides", "News", "Health", "Tech", "More"],
    });
    expect(article.slug).toBe("a-b");
    expect(article.tags).toHaveLength(10);
    expect(article.categories).toEqual(["News", "Guides", "Health", "Tech", "More"]);
    expect(article.content).not.toContain("script");
    expect(article.excerpt.length).toBeGreaterThan(0);
    expect(article.seo_title).toBe("A & B");
    expect(article.featured_image_prompt).toBe("");
  });

  it("keeps an AI featured image prompt and ignores unsafe HTML", () => {
    const article = validateArticle({
      title: "Healthy habits",
      content_html: "<p>Body</p>",
      featured_image_prompt: "  A bright kitchen with fresh fruit, no text  ",
    });
    expect(article.featured_image_prompt).toBe("A bright kitchen with fresh fruit, no text");
  });

  it("rejects an article with no title or no readable content", () => {
    expect(() => validateArticle({ title: "", content_html: "<p>Body</p>" })).toThrow(ArticleError);
    expect(() => validateArticle({ title: "Title", content_html: "<script>x()</script>" })).toThrow(ArticleError);
  });
});

describe("article prompt and generation", () => {
  it("asks for the strict JSON shape and the HTML allowlist", () => {
    const { system, user } = buildArticlePrompt({
      topic: "First visit",
      audience: "Patients",
      tone: "Calm",
      keywords: "physio",
      word_count: 700,
      industry: "Healthcare",
    });
    expect(system).toContain('"content_html"');
    expect(system).toMatch(/scripts/i);
    expect(system).toContain("at most 10 tags");
    expect(system).toContain('"featured_image_prompt"');
    expect(user).toContain("First visit");
    expect(user).toContain("about 700 words");
    expect(user).toContain("Language: English");
  });

  it("asks for the chosen language, call to action and brand context", () => {
    const { system, user } = buildArticlePrompt({
      topic: "Erste Hilfe",
      language: "German",
      cta: "Termin buchen",
      brand_context: "Warm, direct, no medical claims",
      audience: "Eltern",
    });
    expect(system).toContain("in German");
    expect(system).toContain("Warm, direct, no medical claims");
    expect(user).toContain("End with this call to action: Termin buchen");
    expect(user).toContain("Language: German");
  });

  it("repairs an invalid answer once and then returns the validated article", async () => {
    const calls: string[] = [];
    const fakeRun = async () => {
      calls.push("call");
      return {
        text: calls.length === 1 ? "not json at all" : mockArticleResponse({ topic: "Second chance" }),
        providerName: "Test",
        ms: 5,
      };
    };
    const result = await generateArticle({ topic: "Second chance" }, null, fakeRun);
    expect(calls).toHaveLength(2);
    expect(result.article.title).toBe("Second chance");
    expect(result.article.content).toContain("<p>");
  });

  it("fails after one repair and reports that nothing was saved", async () => {
    const fakeRun = async () => ({ text: "still not json", providerName: "Test", ms: 1 });
    await expect(generateArticle({ topic: "Broken" }, null, fakeRun)).rejects.toThrow(/Nothing was saved/);
  });

  it("requires a topic before calling the provider", async () => {
    let called = false;
    const fakeRun = async () => {
      called = true;
      return { text: "{}" };
    };
    await expect(generateArticle({ topic: "  " }, null, fakeRun)).rejects.toThrow(/topic/i);
    expect(called).toBe(false);
  });
});
