import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  BookOpen,
  CalendarClock,
  CheckCircle2,
  CloudUpload,
  Eye,
  FileText,
  Globe2,
  KeyRound,
  ImagePlus,
  Loader2,
  RefreshCw,
  Server,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Unplug,
} from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { OAuthAppDialog } from "@/components/oauth-app-dialog";
import { Button } from "@/components/ui/button";
import { ProgressButton } from "@/components/action-buttons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { generateArticle, htmlToText, imageFigure, sanitizeArticleHtml, validateArticle, type Article } from "@/lib/article";
import { backendFetch } from "@/lib/db/python";
import { pad } from "@/lib/dates";
import { envQuery } from "@/lib/hooks";
import { OAUTH_PLATFORMS } from "@/lib/platform-oauth";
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

const IMAGE_ACCEPT = "image/jpeg,image/png,image/gif,image/webp";

/** One gallery image kept separate from the featured image. */
type Attachment = { id: string; filename: string; url: string };

function parseAttachments(raw: string | undefined | null): Attachment[] {
  try {
    const value = JSON.parse(raw || "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter((item): item is { id: string } => !!item && typeof item.id === "string" && item.id.length > 0)
      .map((item) => ({ id: item.id, filename: String((item as { filename?: string }).filename ?? "Image"), url: repo.mediaUrl(item.id) }));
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
  const [cta, setCta] = useState("");
  const [brandContext, setBrandContext] = useState("");
  const [language, setLanguage] = useState("English");
  const [article, setArticle] = useState<Article | null>(null);
  const [approved, setApproved] = useState(false);
  const [postId, setPostId] = useState<string | null>(null);
  const [scheduledAt, setScheduledAt] = useState(localDateTime(15));
  const [image, setImage] = useState<File | null>(null);
  const [mediaId, setMediaId] = useState<string | null>(null);
  const [busy, setBusy] = useState<"generate" | "draft" | "publish" | "schedule" | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [attachBusy, setAttachBusy] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const contentRef = useRef<HTMLTextAreaElement | null>(null);

  const [appDialog, setAppDialog] = useState(false);
  const [connBusy, setConnBusy] = useState<"oauth" | "basic" | "test" | "disconnect" | null>(null);
  const [siteUrl, setSiteUrl] = useState("https://");
  const [wpUser, setWpUser] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [testResult, setTestResult] = useState<string | null>(null);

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
  const { data: env } = useQuery(envQuery);
  const isPython = env?.mode === "python";
  const { data: apps = [] } = useQuery({ queryKey: ["social-oauth-apps"], queryFn: repo.listSocialOAuthApps });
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
    setApproved(false);
    setAttachments([]);
    setAttachError(null);
  }

  const wordpressApp =
    apps.find((a) => a.platform === "wordpress" && a.client_id === clientId) ??
    apps.find((a) => a.platform === "wordpress" && !a.client_id) ??
    null;

  function refreshConnections() {
    qc.invalidateQueries({ queryKey: ["client-social-connections", clientId] });
    qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
    qc.invalidateQueries({ queryKey: ["social-oauth-apps"] });
  }

  async function connectWordpressCom() {
    if (!isPython) return void toast.error("WordPress.com OAuth needs the local Python backend.");
    if (!clientId) return void toast.error("Choose a client first.");
    if (!wordpressApp?.app_client_id || !wordpressApp.has_client_secret) {
      setAppDialog(true);
      return void toast.error("Add the WordPress.com OAuth app credentials first.");
    }
    setConnBusy("oauth");
    const popup = window.open("about:blank", "_blank");
    try {
      const conn = await repo.ensureSocialConnection(clientId, "wordpress");
      const res = await backendFetch("/api/oauth/start", {
        method: "POST",
        body: JSON.stringify({ connection_id: conn.id }),
      });
      const { authorize_url } = (await res.json()) as { authorize_url: string };
      if (popup) {
        popup.opener = null;
        popup.location.href = authorize_url;
      } else {
        location.assign(authorize_url);
        return;
      }
      toast.info("Approve WordPress.com in the new tab, then choose the site if asked.");
    } catch (e) {
      popup?.close();
      toast.error((e as Error).message);
    } finally {
      setConnBusy(null);
    }
  }

  async function testSelfHosted() {
    if (!siteUrl.trim() || !wpUser.trim() || !appPassword.trim()) {
      return void toast.error("Enter the site URL, username and Application Password.");
    }
    setConnBusy("test");
    setTestResult(null);
    try {
      const result = await repo.testWordpressBasic({
        site_url: siteUrl,
        username: wpUser,
        app_password: appPassword,
      });
      setTestResult(`${result.site_name} · ${result.user} · REST ${result.rest_base}`);
      toast.success("WordPress accepted the Application Password");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setConnBusy(null);
    }
  }

  async function connectSelfHosted() {
    if (!isPython) return void toast.error("Self-hosted WordPress needs the local Python backend.");
    if (!clientId) return void toast.error("Choose a client first.");
    if (!siteUrl.trim() || !wpUser.trim() || !appPassword.trim()) {
      return void toast.error("Enter the site URL, username and Application Password.");
    }
    setConnBusy("basic");
    try {
      const result = await repo.connectWordpressBasic({
        client_id: clientId,
        site_url: siteUrl,
        username: wpUser,
        app_password: appPassword,
      });
      setAppPassword("");
      setTestResult(`${result.site_name} · ${result.user}`);
      refreshConnections();
      toast.success(`Connected ${result.site_name}`, { description: "The Application Password is stored encrypted on this PC." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setConnBusy(null);
    }
  }

  async function disconnectWordpress() {
    if (!wordpressConnection) return;
    if (!window.confirm("Disconnect WordPress from this client? The stored credentials will be deleted.")) return;
    setConnBusy("disconnect");
    try {
      await backendFetch("/api/oauth/disconnect", {
        method: "POST",
        body: JSON.stringify({ connection_id: wordpressConnection.id }),
      });
      refreshConnections();
      toast.success("WordPress disconnected");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setConnBusy(null);
    }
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
          cta,
          brand_context: brandContext || null,
          language,
          client_name: selectedClient?.name ?? null,
          client_description: selectedClient?.description ?? null,
          industry: selectedClient?.industry ?? null,
        },
        providerId === "default" ? null : providerId,
      );
      setArticle(result.article);
      setApproved(false);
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
      attachments: JSON.stringify(attachments.map((a) => ({ id: a.id, filename: a.filename }))),
    });
    setArticle(clean);
    setPostId(id);
    return id;
  }

  async function onSaveDraft() {
    if (!siteReady) return void toast.error("Connect WordPress first, then try again.");
    if (!approved) return void toast.error("Approve the article before saving it to WordPress.");
    setBusy("draft");
    try {
      const id = await saveLocal("draft", null);
      const result = await repo.saveWordpressDraft(id);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("WordPress draft created", {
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
    if (!siteReady) return void toast.error("Connect WordPress first, then try again.");
    if (!approved) return void toast.error("Approve the article before publishing.");
    setBusy("publish");
    try {
      // Save as a local draft first: if WordPress rejects the publish, the worker
      // must not retry it later as a scheduled post.
      const id = await saveLocal("draft", null);
      const result = await repo.publishWordpressNow(id);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("Published to WordPress", {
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
    if (!siteReady) return void toast.error("Connect WordPress first, then try again.");
    if (!approved) return void toast.error("Approve the article before scheduling.");
    if (!scheduledAt) return void toast.error("Choose a date and time.");
    if (new Date(scheduledAt).getTime() <= Date.now() + 30_000) {
      return void toast.error("Choose a time at least a minute in the future.");
    }
    setBusy("schedule");
    try {
      await saveLocal("scheduled", scheduledAt);
      qc.invalidateQueries({ queryKey: ["blog-posts", clientId] });
      toast.success("Scheduled — the worker will create the WordPress future post", {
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
      featured_image_prompt: "",
    });
    setScheduledAt(post.scheduled_at ? post.scheduled_at.slice(0, 16) : localDateTime(15));
    setImage(null);
    setMediaId(post.media_asset_id);
    setAttachments(parseAttachments(post.attachments));
    setAttachError(null);
    setApproved(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const updateArticle = (patch: Partial<Article>) => {
    setApproved(false);
    setArticle((current) => (current ? { ...current, ...patch } : current));
  };

  /** Upload one or more gallery images (never the featured image) and list them. */
  async function addAttachments(files: FileList | null) {
    const picked = Array.from(files ?? []).filter((f) => f.type.startsWith("image/"));
    if (picked.length === 0) {
      if (files && files.length > 0) setAttachError("Only JPEG, PNG, GIF and WebP images can be attached.");
      return;
    }
    setAttachBusy(true);
    setAttachError(null);
    const added: Attachment[] = [];
    const failed: string[] = [];
    for (const file of picked) {
      try {
        const asset = await repo.uploadMedia(file);
        added.push({ id: asset.id, filename: asset.filename || file.name, url: repo.mediaUrl(asset.id) });
      } catch (e) {
        failed.push(`${file.name}: ${(e as Error).message}`);
      }
    }
    if (added.length > 0) {
      setAttachments((current) => [...current, ...added]);
      setApproved(false);
    }
    if (failed.length > 0) setAttachError(failed.join(" · "));
    setAttachBusy(false);
  }

  function removeAttachment(id: string) {
    setAttachments((current) => current.filter((a) => a.id !== id));
    setApproved(false);
  }

  /** Insert a gallery image into the article HTML at the cursor. */
  function insertAttachment(attachment: Attachment) {
    if (!article) return;
    // Relative path, not the preview URL: never write the local session token into article HTML.
    const snippet = imageFigure({ id: attachment.id, url: `/api/media/${attachment.id}`, alt: attachment.filename.replace(/\.[a-z0-9]+$/i, "") });
    const area = contentRef.current;
    const content = article.content;
    const start = area?.selectionStart ?? content.length;
    const end = area?.selectionEnd ?? content.length;
    const next = `${content.slice(0, start)}${snippet}${content.slice(end)}`;
    updateArticle({ content: next });
    const caret = start + snippet.length;
    requestAnimationFrame(() => {
      if (!contentRef.current) return;
      contentRef.current.focus();
      contentRef.current.setSelectionRange(caret, caret);
    });
  }

  /** Swap local /api/media paths for authenticated preview URLs in the safe-HTML preview only. */
  const previewHtml = (html: string) =>
    sanitizeArticleHtml(html).replace(/src="\/api\/media\/([A-Za-z0-9_-]+)(?:\?[^"]*)?"/g, (_m, id: string) => `src="${repo.mediaUrl(id)}"`);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Blog"
        subtitle="Generate a WordPress article, review and approve it, then save a draft, publish now or schedule it."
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
          <Label>WordPress site</Label>
          <div className="rounded-md border bg-background px-3 py-2 text-sm">
            {siteReady && wordpressConnection ? (
              <span>
                <span className="font-medium">{wordpressConnection.display_name || "WordPress"}</span>
                <span className="text-muted-foreground">
                  {" "}
                  · {siteDomain(wordpressConnection.auth_kind === "basic" ? wordpressConnection.site_url : wordpressConnection.handle)}
                  {" · "}
                  {wordpressConnection.auth_kind === "basic" ? "self-hosted" : "WordPress.com"}
                </span>
              </span>
            ) : (
              <span className="text-muted-foreground">No site connected</span>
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

      <section className="space-y-3 rounded-2xl border bg-card p-4 shadow-soft sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="inline-flex items-center gap-2 text-lg font-semibold">
              <Globe2 className="h-4 w-4" /> WordPress connection
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              WordPress.com and self-hosted WordPress use the same publisher. Credentials stay encrypted on this PC.
            </p>
          </div>
          {siteReady && (
            <Button
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              onClick={disconnectWordpress}
              disabled={connBusy !== null}
            >
              {connBusy === "disconnect" ? <Loader2 className="animate-spin" /> : <Unplug />} Disconnect
            </Button>
          )}
        </div>

        <Tabs defaultValue={wordpressConnection?.auth_kind === "basic" ? "selfhosted" : "wpcom"}>
          <TabsList>
            <TabsTrigger value="wpcom">
              <Globe2 className="mr-1.5 h-3.5 w-3.5" /> WordPress.com
            </TabsTrigger>
            <TabsTrigger value="selfhosted">
              <Server className="mr-1.5 h-3.5 w-3.5" /> Self-hosted
            </TabsTrigger>
          </TabsList>

          <TabsContent value="wpcom" className="space-y-2 pt-3">
            <p className="text-sm text-muted-foreground">{OAUTH_PLATFORMS["wordpress"]?.setup}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setAppDialog(true)} disabled={!clientId}>
                <KeyRound /> Configure OAuth app
              </Button>
              <Button size="sm" variant="highlight" onClick={connectWordpressCom} disabled={!clientId || !isPython || connBusy !== null}>
                {connBusy === "oauth" ? <Loader2 className="animate-spin" /> : <ShieldCheck />}
                {wordpressConnection?.auth_kind === "oauth" && siteReady ? "Reconnect" : "Connect WordPress.com"}
              </Button>
            </div>
            {wordpressConnection?.auth_kind === "oauth" && siteReady ? (
              <p className="text-xs text-success">Selected site: {wordpressConnection.display_name} · {siteDomain(wordpressConnection.handle)}</p>
            ) : (
              <p className="text-xs text-muted-foreground">Connect, then choose a site if the account has more than one.</p>
            )}
          </TabsContent>

          <TabsContent value="selfhosted" className="space-y-3 pt-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="wp-site-url">Site URL</Label>
                <Input id="wp-site-url" value={siteUrl} onChange={(e) => setSiteUrl(e.target.value)} placeholder="https://blog.example.com" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wp-username">Username</Label>
                <Input id="wp-username" value={wpUser} onChange={(e) => setWpUser(e.target.value)} autoComplete="username" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="wp-app-password">Application Password</Label>
                <Input
                  id="wp-app-password"
                  type="password"
                  value={appPassword}
                  onChange={(e) => setAppPassword(e.target.value)}
                  autoComplete="new-password"
                  placeholder="xxxx xxxx xxxx xxxx"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={testSelfHosted} disabled={!isPython || connBusy !== null}>
                {connBusy === "test" ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} Test connection
              </Button>
              <Button size="sm" variant="highlight" onClick={connectSelfHosted} disabled={!clientId || !isPython || connBusy !== null}>
                {connBusy === "basic" ? <Loader2 className="animate-spin" /> : <ShieldCheck />} Connect site
              </Button>
            </div>
            {testResult && <p className="rounded-md border bg-background px-3 py-2 text-xs">{testResult}</p>}
            <p className="text-xs text-muted-foreground">
              Paste the generated Application Password, not your normal WordPress login password. Create it in
              WordPress → Users → Profile → Application Passwords (name it “SocialAI Studio”). HTTPS is required
              except for localhost. The password is sent only to your local backend.
            </p>
          </TabsContent>
        </Tabs>
      </section>

      {!siteReady && clientId && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
          <p className="font-medium">WordPress is not ready for this client.</p>
          <p className="mt-1 text-muted-foreground">
            {wordpressConnection?.last_error || "Use either tab above to connect WordPress.com or a self-hosted site."}
          </p>
          <Link to="/clients/$clientId" params={{ clientId }} className="mt-2 inline-block text-primary underline">
            Open client settings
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
                <Label htmlFor="blog-language">Language</Label>
                <Input id="blog-language" value={language} onChange={(e) => setLanguage(e.target.value)} placeholder="English" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-keywords">Keywords</Label>
                <Input id="blog-keywords" value={keywords} onChange={(e) => setKeywords(e.target.value)} placeholder="physiotherapy, first visit" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="blog-words">Target words</Label>
                <Input id="blog-words" type="number" min={350} max={2000} value={wordCount} onChange={(e) => setWordCount(e.target.value)} />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="blog-cta">Call to action</Label>
                <Input id="blog-cta" value={cta} onChange={(e) => setCta(e.target.value)} placeholder="Book a first appointment" />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="blog-brand">Brand context</Label>
                <Textarea id="blog-brand" value={brandContext} onChange={(e) => setBrandContext(e.target.value)} rows={2} placeholder="Brand voice, services, audience, things to avoid…" />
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
                  {mediaId && savedPost?.id === postId && savedPost.media_mime?.startsWith("image/") && (
                    <img className="mt-2 max-h-40 w-full rounded-xl object-contain" src={repo.mediaUrl(mediaId)} alt="Featured media preview" />
                  )}
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-image-prompt">Featured image prompt</Label>
                  <Textarea
                    id="blog-image-prompt"
                    value={article.featured_image_prompt}
                    onChange={(e) => updateArticle({ featured_image_prompt: e.target.value })}
                    rows={2}
                    placeholder="Describe the image to create for this article…"
                  />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-excerpt">Excerpt</Label>
                  <Textarea id="blog-excerpt" value={article.excerpt} onChange={(e) => updateArticle({ excerpt: e.target.value })} rows={2} />
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="blog-content">Article HTML</Label>
                  <Textarea id="blog-content" ref={contentRef} className="min-h-[22rem] font-mono text-xs" value={article.content} onChange={(e) => updateArticle({ content: e.target.value })} />
                </div>
                <div className="space-y-2 rounded-xl border bg-background p-3 sm:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="inline-flex items-center gap-1.5 text-sm font-medium">
                        <ImagePlus className="h-4 w-4" /> Attachments ({attachments.length})
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Extra images for the article body, separate from the featured image. Insert one to place it at the cursor in the HTML.
                      </p>
                    </div>
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent">
                      {attachBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ImagePlus className="h-4 w-4" />}
                      {attachBusy ? "Uploading…" : "Add images"}
                      <input
                        type="file"
                        accept={IMAGE_ACCEPT}
                        multiple
                        className="sr-only"
                        disabled={attachBusy}
                        aria-label="Add attachment images"
                        onChange={(e) => {
                          void addAttachments(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                  {attachError && <p className="text-xs text-destructive">{attachError}</p>}
                  {attachments.length === 0 ? (
                    <p className="text-xs text-muted-foreground">No attachments yet. Add JPEG, PNG, GIF or WebP images (multiple at once is fine).</p>
                  ) : (
                    <ul className="grid gap-2 sm:grid-cols-2">
                      {attachments.map((attachment) => {
                        const inArticle = article.content.includes(`data-attachment="${attachment.id}"`) || article.content.includes(`/api/media/${attachment.id}`);
                        return (
                          <li key={attachment.id} className="flex gap-2 rounded-lg border p-2">
                            <img className="h-16 w-16 shrink-0 rounded-md object-cover" src={attachment.url} alt={attachment.filename} />
                            <div className="min-w-0 flex-1 space-y-1">
                              <p className="truncate text-xs font-medium">{attachment.filename}</p>
                              <p className="text-[11px] text-muted-foreground">{inArticle ? "In article" : "Not inserted yet"}</p>
                              <div className="flex flex-wrap gap-1">
                                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => insertAttachment(attachment)} disabled={!article}>
                                  <ImagePlus className="h-3.5 w-3.5" /> Insert
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                  onClick={() => removeAttachment(attachment.id)}
                                  aria-label={`Remove ${attachment.filename}`}
                                >
                                  <Trash2 className="h-3.5 w-3.5" /> Remove
                                </Button>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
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
                  dangerouslySetInnerHTML={{ __html: previewHtml(article.content) }}
                />
              </details>

              <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-background p-3">
                {approved ? (
                  <span className="inline-flex items-center gap-1.5 text-sm font-medium text-success">
                    <CheckCircle2 className="h-4 w-4" /> Approved for publishing
                  </span>
                ) : (
                  <>
                    <span className="text-sm text-muted-foreground">Review the title, HTML, tags and image, then approve.</span>
                    <Button size="sm" variant="outline" onClick={() => setApproved(true)}>
                      <CheckCircle2 /> Approve article
                    </Button>
                  </>
                )}
                {approved && (
                  <Button size="sm" variant="ghost" onClick={() => setApproved(false)}>
                    Revoke
                  </Button>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-3 border-t pt-4">
                <Button variant="outline" onClick={onSaveDraft} disabled={busy !== null || !clientId || !approved}>
                  {busy === "draft" ? <Loader2 className="animate-spin" /> : <Upload />} Save WordPress draft
                </Button>
                <ProgressButton
                  variant="highlight"
                  onClick={onPublishNow}
                  loading={busy === "publish"}
                  loadingLabel="Publishing…"
                  disabled={busy !== null || !clientId || !approved}
                >
                  <CloudUpload /> Publish now
                </ProgressButton>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="blog-scheduled">Schedule</Label>
                    <Input id="blog-scheduled" type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} />
                  </div>
                  <Button variant="outline" onClick={onSchedule} disabled={busy !== null || !clientId || !approved}>
                    {busy === "schedule" ? <Loader2 className="animate-spin" /> : <CalendarClock />} Schedule
                  </Button>
                </div>
                <p className="w-full text-xs text-muted-foreground">
                  Scheduling 15 minutes ahead creates a WordPress <code>future</code> post. The worker checks it and flips this app to published when WordPress publishes it.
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
                  {parseAttachments(post.attachments).length > 0 && (
                    <p className="text-xs text-muted-foreground">{parseAttachments(post.attachments).length} attachment image{parseAttachments(post.attachments).length === 1 ? "" : "s"}</p>
                  )}
                  {post.media_asset_id && (post.media_mime?.startsWith("image/") ? (
                    <img className="max-h-44 w-full rounded-xl object-contain" src={repo.mediaUrl(post.media_asset_id)} alt="Post media" />
                  ) : (
                    <video className="max-h-44 w-full rounded-xl bg-black" controls preload="metadata" src={repo.mediaUrl(post.media_asset_id)} />
                  ))}
                  <Button size="sm" variant="outline" onClick={() => onEditSaved(post)}>
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>

      {appDialog && clientId && (
        <OAuthAppDialog
          open={appDialog}
          onOpenChange={(open) => !open && setAppDialog(false)}
          platform="wordpress"
          clientId={clientId}
          clientName={selectedClient?.name ?? "Client"}
          apps={apps}
          onSaved={() => {
            setAppDialog(false);
            refreshConnections();
          }}
        />
      )}
    </div>
  );
}
