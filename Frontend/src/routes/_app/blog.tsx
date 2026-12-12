import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import {
  BookOpen,
  CalendarClock,
  CloudUpload,
  Eye,
  FileText,
  Loader2,
  RefreshCw,
  Sparkles,
  Upload,
} from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { generateArticle, htmlToText, sanitizeArticleHtml, validateArticle, type Article } from "@/lib/article";
import { pad } from "@/lib/dates";
import * as repo from "@/lib/repo";

export const Route = createFileRoute("/_app/blog")({
  head: () => ({ meta: [{ title: "Blog — SocialAI Studio" }] }),
  component: BlogPage,
});

function localDateTime(offsetMinutes = 0): string {
  const d = new Date(Date.now() + offsetMinutes * 60_000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function siteDomain(handle: string | null | undefined): string {
  return (handle ?? "").replace(/^https?:\/\//, "").replace(/\/.*$/, "");
}

function parseArray(raw: string | undefined | null): string[] {
  try {
    const value = JSON.parse(raw || "[]");
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "published"
      ? "bg-success/15 text-success"
      : status === "failed"
        ? "bg-destructive/15 text-destructive"
        : status === "scheduled"
          ? "bg-highlight/20 text-highlight-foreground"
          : "bg-muted text-muted-foreground";
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone}`}>{status || "draft"}</span>;
}

function BlogPage() {
  const qc = useQueryClient();
  const { data: clients = [] } = useQuery({ queryKey: ["clients"], queryFn: repo.listClients });
  const { data: providers = [] } = useQuery({ queryKey: ["providers"], queryFn: repo.listProviders });
  const [clientId, setClientId] = useState("");
  const [providerId, setProviderId] = useState("default");
  const [topic, setTopic] = useState("");
  const [prompt, setPrompt] = useState("");
  const [audience, setAudience] = useState("");
  const [tone, setTone] = useState("Helpful, clear and practical");
  const [keywords, setKeywords] = useState("");
  const [wordCount, setWordCount] = useState("900");
  const [article, setArticle] = useState<Article | null>(null);
  const [postId, setPostId] = useState<string | null>(null);
  const [scheduledAt, setScheduledAt] = useState(localDateTime(15));
  const [image, setImage] = useState<File | null>(null);
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"generate" | "draft" | "publish" | "schedule" | null>(null);

  useEffect(() => {
    if (!clientId && clients[0]) setClientId(clients[0].id);
  }, [clientId, clients]);

  const selectedClient = clients.find((c) => c.id === clientId) ?? null;
  const { data: connections = [] } = useQuery({
    queryKey: ["client-social-connections", clientId],
    queryFn: () => repo.listClientSocialConnections(clientId),
    enabled: !!clientId,
  });
  const wordpressConnection = connections.find((c) => c.platform === "wordpress") ?? null;
  const siteReady = wordpressConnection?.status === "connected";
  const { data: posts = [] } = useQuery({
    queryKey: ["blog-posts", clientId],
    queryFn: () => repo.listClientPosts(clientId),
    enabled: !!clientId,
    refetchInterval: 15_000,
  });
  const blogPosts = posts.filter((p) => p.platform === "wordpress");
  const savedPost = postId ? blogPosts.find((p) => p.id === postId) : undefined;

  function resetEditor() {
    setPostId(null);
    setImage(null);
    setMediaId(null);
  }

  async function onGenerate() {
    if (!topic.trim()) return void toast.error("Add an article topic first.");
    setBusy("generate");
    try {
      const result = await generateArticle(
        {
          topic,
          prompt,
          audience,
          tone,
          keywords,
          word_count: Number(wordCount) || 900,
          client_name: selectedClient?.name ?? null,
          client_description: selectedClient?.description ?? null,
          industry: selectedClient?.industry ?? null,
        },
        providerId === "default" ? null : providerId,
      );
      setArticle(result.article);
      resetEditor();
      toast.success("Article drafted — review every field before publishing", {
        description: `${result.providerName}${result.ms ? ` · ${(result.ms / 1000).toFixed(1)}s` : ""}`,
      });
    } catch (e) {
      toast.error((e as Error).message || "Generation failed. Nothing was saved.");
    } finally {
      setBusy(null);
    }
  }

  async function saveLocal(status: "draft" | "scheduled", scheduled: string | null): Promise<string> {
    if (!article) throw new Error("Generate or load an article first.");
    const clean = validateArticle(article);
    let assetId = mediaId;
    if (image) {
      const asset = await repo.uploadMedia(image);
      assetId = asset.id;
      setMediaId(asset.id);
      setImage(null);
    }
    const id = await repo.savePost({
      ...(postId ? { id: postId } : {}),
      client_id: clientId,
      platform: "wordpress",
      body: clean.excerpt,
      status,
      scheduled_at: scheduled,
      topic: clean.title,
      pillar: "Blog",
      content_format: "Blog article",
      title: clean.title,
      description: clean.content,
      excerpt: clean.excerpt,
      slug: clean.slug,
      tags: JSON.stringify(clean.tags),
      categories: JSON.stringify(clean.categories),
      seo_title: clean.seo_title,
      seo_description: clean.seo_description,
      media_asset_id: assetId,
      media_required: 0,
      external_status: savedPost?.external_status ?? "",
      fail_reason: savedPost?.fail_reason ?? null,
    });
    setArticle(clean);
    setPostId(id);
    return id;
  }

  async function onSaveDraft() {
    if (!siteReady) return void toast.error("Connect WordPress.com and choose a site first.");
    setBusy("draft");
    try {
      const id = await saveLocal("draft", null);
      const result = await repo.saveWordpressDraft(id);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("WordPress.com draft created", {
        description: result.url || `WordPress post ${result.external_post_id}`,
      });
    } catch (e) {
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function onPublishNow() {
    if (!siteReady) return void toast.error("Connect WordPress.com and choose a site first.");
    setBusy("publish");
    try {
      // Save as a local draft first: if WordPress rejects the publish, the worker
      // must not retry it later as a scheduled post.
      const id = await saveLocal("draft", null);
      const result = await repo.publishWordpressNow(id);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("Published to WordPress.com", {
        description: result.url || `WordPress post ${result.external_post_id}`,
      });
    } catch (e) {
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function onSchedule() {
    if (!siteReady) return void toast.error("Connect WordPress.com and choose a site first.");
    if (!scheduledAt) return void toast.error("Choose a date and time.");
    if (new Date(scheduledAt).getTime() <= Date.now() + 30_000) {
      return void toast.error("Choose a time at least a minute in the future.");
    }
    setBusy("schedule");
    try {
      await saveLocal("scheduled", scheduledAt);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("Scheduled — the worker will create the WordPress.com future post", {
        description: `${scheduledAt.replace("T", " ")} · it will flip to published at that time.`,
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function onEditSaved(post: repo.PostRow) {
    setPostId(post.id);
    setArticle({
      title: post.title || post.topic || "",
      slug: post.slug || "",
      excerpt: post.excerpt || "",
      content: post.description || "",
      tags: parseArray(post.tags),
      categories: parseArray(post.categories),
      seo_title: post.seo_title || "",
      seo_description: post.seo_description || "",
    });
    setScheduledAt(post.scheduled_at ? post.scheduled_at.slice(0, 16) : localDateTime(15));
    setImage(null);
    setMediaId(post.media_asset_id);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const updateArticle = (patch: Partial<Article>) => setArticle((current) => (current ? { ...current, ...patch } : current));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Blog"
        subtitle="Generate a WordPress.com article, review it, then save a draft, publish now or schedule it."
        actions={
          <Button variant="outline" size="sm" onClick={() => qc.invalidateQueries({ queryKey: ["blog-posts", clientId] })}>
            <RefreshCw /> Refresh
          </Button>
        }
      />

      <section className="grid gap-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5 lg:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="blog-client">Client</Label>
          <Select value={clientId} onValueChange={setClientId}>
            <SelectTrigger id="blog-client">
              <SelectValue placeholder="Choose a client" />
            </SelectTrigger>
            <SelectContent>
              {clients.map((client) => (
                <SelectItem key={client.id} value={client.id}>
                  {client.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>WordPress.com site</Label>
          <div className="rounded-md border bg-background px-3 py-2 text-sm">
            {siteReady && wordpressConnection ? (
              <span>
                <span className="font-medium">{wordpressConnection.display_name || "WordPress.com"}</span>
                <span className="text-muted-foreground"> · {siteDomain(wordpressConnection.handle)}</span>
              </span>
            ) : (
              <span className="text-muted-foreground">No site selected</span>
            )}
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="blog-provider">AI provider</Label>
          <Select value={providerId} onValueChange={setProviderId}>
            <SelectTrigger id="blog-provider">
              <SelectValue placeholder="Default provider" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">Use default provider</SelectItem>
              {providers
                .filter((p) => p.enabled)
                .map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      </section>

      {!siteReady && clientId && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">WordPress.com is not ready for this client.</p>
          <p className="mt-1 text-muted-foreground">
            {wordpressConnection?.last_error ||
              "Open the client, add a WordPress.com OAuth app, then press Connect and choose the site."}
          </p>
          <Link to="/clients/$clientId" params={{ clientId }} className="mt-2 inline-block text-primary underline">
            Open connection settings
          </Link>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <div className="space-y-6">
          <section className="space-y-3 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
            <h2 className="inline-flex items-center gap-2 text-lg font-semibold">
              <Sparkles className="h-4 w-4" /> AI article
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="blog-topic">Topic</Label>
                <Input id="blog-topic" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="e.g. How to prepare for a first physiotherapy visit" />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="blog-prompt">Extra direction</Label>
                <Textarea id="blog-prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} placeholder="Angle, must-cover points, examples to use…" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-audience">Audience</Label>
                <Input id="blog-audience" value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="e.g. New patients" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-tone">Tone</Label>
                <Input id="blog-tone" value={tone} onChange={(e) => setTone(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-keywords">Keywords</Label>
                <Input id="blog-keywords" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="physiotherapy, first visit" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-words">Target words</Label>
                <Input id="blog-words" type="number" min={350} max={2000} value={wordCount} onChange={(e) => setWordCount(e.target.value)} />
              </div>
            </div>
            <Button variant="highlight" onClick={onGenerate} disabled={busy !== null || !clientId}>
              {busy === "generate" ? <Loader2 className="animate-spin" /> : <Sparkles />}
              {article ? "Generate again" : "Generate article"}
            </Button>
          </section>

          {article ? (
            <section className="space-y-4 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="inline-flex items-center gap-2 text-lg font-semibold">
                  <FileText className="h-4 w-4" /> Editable article
                </h2>
                <span className="text-xs text-muted-foreground">{htmlToText(article.content).split(/\s+/).filter(Boolean).length} words</span>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-title">Title</Label>
                  <Input id="blog-title" value={article.title} onChange={(e) => updateArticle({ title: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-slug">Slug</Label>
                  <Input id="blog-slug" value={article.slug} onChange={(e) => updateArticle({ slug: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-image">Featured image</Label>
                  <Input id="blog-image" type="file" accept="image/jpeg,image/png,image/gif,image/webp" onChange={(e) => setImage(e.target.files?.[0] ?? null)} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-excerpt">Excerpt</Label>
                  <Textarea id="blog-excerpt" value={article.excerpt} onChange={(e) => updateArticle({ excerpt: e.target.value })} rows={2} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-content">Article HTML</Label>
                  <Textarea id="blog-content" className="min-h-[22rem] font-mono text-xs" value={article.content} onChange={(e) => updateArticle({ content: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-tags">Tags (max 10)</Label>
                  <Input id="blog-tags" value={article.tags.join(", ")} onChange={(e) => updateArticle({ tags: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-categories">Categories (max 5)</Label>
                  <Input id="blog-categories" value={article.categories.join(", ")} onChange={(e) => updateArticle({ categories: e.target.value.split(",").map((v) => v.trim()).filter(Boolean) })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-seo-title">SEO title</Label>
                  <Input id="blog-seo-title" value={article.seo_title} onChange={(e) => updateArticle({ seo_title: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="blog-seo-description">SEO description</Label>
                  <Input id="blog-seo-description" value={article.seo_description} onChange={(e) => updateArticle({ seo_description: e.target.value })} />
                </div>
              </div>

              <details className="rounded-xl border bg-background p-3">
                <summary className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
                  <Eye className="h-4 w-4" /> Preview safe HTML
                </summary>
                <div
                  className="mt-3 space-y-3 text-sm [&_h2]:text-xl [&_h2]:font-semibold [&_h3]:text-lg [&_h3]:font-semibold [&_li]:ml-5 [&_li]:list-disc [&_p]:leading-relaxed [&_a]:text-primary [&_a]:underline"
                  dangerouslySetInnerHTML={{ __html: sanitizeArticleHtml(article.content) }}
                />
              </details>

              <div className="flex flex-wrap items-end gap-3 border-t pt-4">
                <Button variant="outline" onClick={onSaveDraft} disabled={busy !== null || !clientId}>
                  {busy === "draft" ? <Loader2 className="animate-spin" /> : <Upload />} Save WordPress draft
                </Button>
                <Button variant="highlight" onClick={onPublishNow} disabled={busy !== null || !clientId}>
                  {busy === "publish" ? <Loader2 className="animate-spin" /> : <CloudUpload />} Publish now
                </Button>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="blog-scheduled">Schedule</Label>
                    <Input id="blog-scheduled" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
                  </div>
                  <Button variant="outline" onClick={onSchedule} disabled={busy !== null || !clientId}>
                    {busy === "schedule" ? <Loader2 className="animate-spin" /> : <CalendarClock />} Schedule
                  </Button>
                </div>
                <p className="w-full text-xs text-muted-foreground">
                  Scheduling 15 minutes ahead creates a WordPress.com <code>future</code> post. The worker checks it and flips this app to published when WordPress publishes it.
                </p>
              </div>
            </section>
          ) : (
            <section className="rounded-2xl border border-dashed bg-card/60 px-6 py-14 text-center">
              <BookOpen className="mx-auto h-8 w-8 text-muted-foreground" />
              <h3 className="mt-3 text-lg font-semibold">No article in the editor</h3>
              <p className="mt-1 text-sm text-muted-foreground">Generate one above, or edit an existing WordPress post below.</p>
            </section>
          )}
        </div>

        <aside className="space-y-3 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold">WordPress posts</h2>
            <span className="text-xs text-muted-foreground">{blogPosts.length}</span>
          </div>
          {blogPosts.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet for this client.</p>
          ) : (
            <ul className="divide-y rounded-xl border">
              {blogPosts.map((post) => (
                <li key={post.id} className="space-y-2 p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1 truncate font-medium">{post.title || post.topic || "Untitled"}</span>
                    <StatusPill status={post.status} />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {post.scheduled_at ? post.scheduled_at.replace("T", " ").slice(0, 16) : "No schedule"}
                    {post.external_post_id ? ` · WP #${post.external_post_id}` : ""}
                    {post.external_status ? ` · ${post.external_status}` : ""}
                  </p>
                  {post.fail_reason && <p className="text-xs text-destructive">{post.fail_reason}</p>}
                  <Button size="sm" variant="outline" onClick={() => onEditSaved(post)}>
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}
