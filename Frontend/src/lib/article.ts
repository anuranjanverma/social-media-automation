// WordPress article planning: prompt, strict JSON validation, one repair retry and
// an HTML allowlist. The AI never gets to inject scripts or event handlers into a
// published post.
import { runAi } from "@/lib/ai/client";
import { parseModelJson } from "@/lib/planner";

export type ArticleRequest = {
  topic: string;
  prompt?: string;
  audience?: string;
  tone?: string;
  keywords?: string;
  word_count?: number;
  cta?: string;
  brand_context?: string | null;
  language?: string;
  client_name?: string | null;
  client_description?: string | null;
  industry?: string | null;
  guidelines?: string | null;
};

export type Article = {
  title: string;
  slug: string;
  excerpt: string;
  content: string;
  tags: string[];
  categories: string[];
  seo_title: string;
  seo_description: string;
  featured_image_prompt: string;
};

export type ArticleRun = (opts: {
  providerId: string | null;
  task: string;
  system: string;
  user: string;
  json: boolean;
  mock?: () => string;
}) => Promise<{ text: string; finishReason?: string | null; providerName?: string; ms?: number }>;

export class ArticleError extends Error {}

const MAX_TAGS = 10;
const MAX_CATEGORIES = 5;
const ALLOWED_TAGS = new Set([
  "p",
  "h2",
  "h3",
  "h4",
  "strong",
  "em",
  "b",
  "i",
  "ul",
  "ol",
  "li",
  "blockquote",
  "a",
  "br",
  "hr",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
  "img",
]);
const DROP_TAGS = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "svg",
  "math",
  "link",
  "meta",
  "base",
  "video",
  "audio",
  "source",
  "canvas",
]);

const str = (v: unknown, max = 20_000) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
}

function names(value: unknown, max: number): string[] {
  const raw = Array.isArray(value)
    ? value.map((v) => str(v, 60))
    : typeof value === "string"
      ? value.split(/[,;]/).map((v) => v.trim())
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = item.replace(/^#+/, "").replace(/\s+/g, " ").trim();
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
    if (out.length >= max) break;
  }
  return out;
}

export function htmlToText(html: string): string {
  return new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

const MEDIA_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Keep only safe article markup. Unknown tags are unwrapped, dangerous tags are
 * removed, and every attribute is stripped except http(s) hrefs on links and
 * the article image allowlist (gallery images inserted from the post's
 * attachments, either an http(s) URL or the local /api/media/<id> path).
 */
export function sanitizeArticleHtml(value: string): string {
  let html = str(value, 200_000);
  if (!html) return "";
  if (!/[<>]/.test(html)) {
    html = html
      .split(/\n{2,}/)
      .map((paragraph) => `<p>${paragraph.replace(/\n/g, "<br>")}</p>`)
      .join("");
  }
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const walk = (parent: Element) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === Node.TEXT_NODE) continue;
      if (node.nodeType !== Node.ELEMENT_NODE) {
        node.remove();
        continue;
      }
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (DROP_TAGS.has(tag)) {
        el.remove();
        continue;
      }
      walk(el);
      if (!ALLOWED_TAGS.has(tag)) {
        el.replaceWith(...Array.from(el.childNodes));
        continue;
      }
      const href = tag === "a" ? (el.getAttribute("href") ?? "").trim() : "";
      const src = tag === "img" ? (el.getAttribute("src") ?? "").trim() : "";
      const alt = tag === "img" ? (el.getAttribute("alt") ?? "").trim().slice(0, 200) : "";
      const attachment = tag === "figure" ? (el.getAttribute("data-attachment") ?? "").trim() : "";
      for (const attr of Array.from(el.attributes)) el.removeAttribute(attr.name);
      if (tag === "a" && /^https?:\/\//i.test(href)) {
        el.setAttribute("href", href);
        el.setAttribute("rel", "noopener noreferrer");
        el.setAttribute("target", "_blank");
      }
      if (tag === "img" && (/^https?:\/\//i.test(src) || /^\/api\/media\/[A-Za-z0-9_-]{1,64}(?:\?[^"']*)?$/.test(src))) {
        el.setAttribute("src", src);
        if (alt) el.setAttribute("alt", alt);
        el.setAttribute("loading", "lazy");
      }
      if (tag === "figure" && MEDIA_ID.test(attachment)) el.setAttribute("data-attachment", attachment);
    }
  };
  walk(doc.body);
  return doc.body.innerHTML.trim();
}

const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Markup for a gallery image inserted into the article. The attachment id is
 * carried on the figure so the image can be traced back to its local asset.
 */
export function imageFigure(attachment: { id: string; url: string; alt?: string }): string {
  const alt = escapeAttr((attachment.alt ?? "").slice(0, 200));
  return (
    `<figure data-attachment="${escapeAttr(attachment.id)}">` +
    `<img src="${escapeAttr(attachment.url)}" alt="${alt}" loading="lazy" />` +
    (alt ? `<figcaption>${alt}</figcaption>` : "") +
    `</figure>`
  );
}

export function buildArticlePrompt(req: ArticleRequest): { system: string; user: string } {
  const words = Math.max(350, Math.min(2000, Number(req.word_count) || 900));
  const language = (req.language || "English").trim() || "English";
  const system = [
    "You are an experienced blog editor and SEO writer.",
    `Write a complete, factual article in ${language} for a WordPress blog. Never invent statistics, studies, awards or quotes.`,
    "Use clear headings, short paragraphs and a useful conclusion. Never promise results in the call to action.",
    req.industry ? `Industry: ${req.industry}.` : "",
    req.client_description ? `Client profile: ${req.client_description}` : "",
    req.brand_context ? `Brand context: ${req.brand_context}` : "",
    req.guidelines ? `Brand guidelines: ${req.guidelines}` : "",
    "content_html must be clean semantic HTML using only: p, h2, h3, h4, ul, ol, li, strong, em, blockquote, a, br, hr, figure, figcaption, table, thead, tbody, tr, th, td.",
    "Do not use scripts, styles, inline event handlers, images, iframes or markdown fences. Links must be absolute http(s) URLs.",
    "Reply with one JSON object and nothing else. No markdown, no explanation before or after it.",
    'Exact shape: {"title":"","slug":"","excerpt":"","content_html":"","tags":[""],"categories":[""],"seo_title":"","seo_description":"","featured_image_prompt":""}',
    "Use at most 10 tags and 5 categories. seo_title under 60 characters, seo_description under 160 characters.",
    "featured_image_prompt must describe one safe, photorealistic featured image with no text, logos or recognizable people.",
  ]
    .filter(Boolean)
    .join(" ");
  const user = [
    `Article topic: ${req.topic || req.prompt || "A useful article for this client"}.`,
    req.prompt ? `Extra direction: ${req.prompt}` : "",
    req.audience ? `Audience: ${req.audience}.` : "",
    req.tone ? `Tone: ${req.tone}.` : "",
    req.keywords ? `Keywords to work in naturally: ${req.keywords}.` : "",
    req.cta ? `End with this call to action: ${req.cta}.` : "",
    req.client_name ? `Client: ${req.client_name}.` : "",
    `Language: ${language}.`,
    `Target length: about ${words} words.`,
    "Return the article as JSON with an editable title, slug, excerpt, HTML content, tags, categories, SEO fields and a featured image prompt.",
  ]
    .filter(Boolean)
    .join("\n");
  return { system, user };
}

function extractObject(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const article = (raw as { article?: unknown }).article;
    if (article && typeof article === "object" && !Array.isArray(article)) return article as Record<string, unknown>;
    return raw as Record<string, unknown>;
  }
  throw new ArticleError("The AI answer was not a JSON object.");
}

/** Strict validation of a generated article. Throws with a human-readable reason. */
export function validateArticle(raw: unknown): Article {
  const obj = extractObject(raw);
  const title = str(obj["title"], 180);
  if (!title) throw new ArticleError("The article has no title.");
  const content = sanitizeArticleHtml(
    str(obj["content_html"]) || str(obj["content"]) || str(obj["html"]) || str(obj["body"]),
  );
  if (!content || !htmlToText(content)) throw new ArticleError("The article has no readable content.");
  const slug = slugify(str(obj["slug"], 160) || title);
  if (!slug) throw new ArticleError("The article has no usable slug.");
  const text = htmlToText(content);
  const excerpt = str(obj["excerpt"], 300) || `${text.slice(0, 197).trim()}…`;
  const tags = names(obj["tags"] ?? obj["hashtags"], MAX_TAGS);
  const categories = names(obj["categories"] ?? obj["category"], MAX_CATEGORIES);
  const seoTitle = (str(obj["seo_title"] ?? obj["seoTitle"], 70) || title).slice(0, 70);
  const seoDescription = (str(obj["seo_description"] ?? obj["seoDescription"], 170) || excerpt).slice(0, 170);
  const imagePrompt = str(obj["featured_image_prompt"] ?? obj["image_prompt"], 500);
  return {
    title,
    slug,
    excerpt,
    content,
    tags,
    categories,
    seo_title: seoTitle,
    seo_description: seoDescription,
    featured_image_prompt: imagePrompt,
  };
}

/** Deterministic valid answer for the built-in Test provider. */
export function mockArticleResponse(req: ArticleRequest): string {
  const topic = req.topic || "A practical guide";
  return JSON.stringify({
    title: topic,
    slug: slugify(topic),
    excerpt: `A practical, editable article about ${topic}.`,
    content_html:
      `<p>This is a test article about ${topic.replace(/[<>]/g, "")}. It is deliberately simple so you can edit every field before publishing.</p>` +
      `<h2>What to know</h2><p>The Test provider returns deterministic content. Replace it with your own words or generate again with a real provider.</p>` +
      `<ul><li>Plan the article</li><li>Review the facts</li><li>Publish or schedule</li></ul>`,
    tags: ["test", "blog"],
    categories: ["Guides"],
    seo_title: topic.slice(0, 60),
    seo_description: `A short test article about ${topic}.`.slice(0, 160),
    featured_image_prompt: `A clean, bright editorial photo that represents ${topic}, no text or logos.`,
  });
}

/**
 * Generate a validated article. If the first answer is not strict JSON or fails
 * validation, ask once more with the exact reason; afterwards the error is shown.
 */
export async function generateArticle(
  req: ArticleRequest,
  providerId: string | null,
  run: ArticleRun = runAi,
): Promise<{ article: Article; providerName: string; ms: number }> {
  if (!req.topic.trim() && !req.prompt?.trim()) throw new ArticleError("Add a topic first.");
  const { system, user } = buildArticlePrompt(req);
  let repair = "";
  let lastReason = "The AI answer was not valid.";
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = repair ? `${user}\n\nYour previous answer was rejected: ${repair}\nReply with ONLY the corrected JSON object.` : user;
    const res = await run({
      providerId,
      task: "wordpress_article",
      system,
      user: prompt,
      json: true,
      mock: () => mockArticleResponse(req),
    });
    const parsed = parseModelJson(res.text, res.finishReason);
    if (!parsed.ok) {
      lastReason = `The AI did not return strict JSON (${parsed.reason}): ${parsed.detail}`;
      repair = lastReason;
      continue;
    }
    try {
      return {
        article: validateArticle(parsed.value),
        providerName: res.providerName ?? "AI provider",
        ms: res.ms ?? 0,
      };
    } catch (error) {
      lastReason = (error as Error).message;
      repair = lastReason;
    }
  }
  throw new ArticleError(lastReason + " Nothing was saved.");
}
