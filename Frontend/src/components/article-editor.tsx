import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Bold, Code, Italic, Link2, List, ListOrdered, Pilcrow, Quote, Redo2, Undo2 } from "lucide-react";
import { sanitizeArticleHtml } from "@/lib/article";
import { BACKEND_URL, getSessionToken } from "@/lib/db/python";
import { cn } from "@/lib/utils";

/** Stored article HTML keeps local gallery images as /api/media/<id>; the editor shows them through authenticated preview URLs. */
const LOCAL_MEDIA = /src="\/api\/media\/([A-Za-z0-9_-]{1,64})(?:\?[^"]*)?"/g;
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BACKEND_MEDIA = new RegExp(`src="${escapeRegExp(BACKEND_URL)}/api/media/([A-Za-z0-9_-]{1,64})(?:\\?[^"]*)?"`, "g");

function mediaPreviewUrl(id: string): string {
  const session = getSessionToken();
  const base = `${BACKEND_URL}/api/media/${encodeURIComponent(id)}`;
  return session ? `${base}?session=${encodeURIComponent(session)}` : base;
}

function toDisplay(html: string): string {
  return html.replace(LOCAL_MEDIA, (_m, id: string) => `src="${mediaPreviewUrl(id)}"`);
}

function toStored(html: string): string {
  return html.replace(BACKEND_MEDIA, (_m, id: string) => `src="/api/media/${id}"`);
}

export type ArticleEditorHandle = {
  /** Insert validated HTML at the caret (or append when editing source). */
  insertHtml: (html: string) => void;
  focus: () => void;
};

type Props = {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  className?: string;
};

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Turn pasted plain text into safe paragraphs. */
function plainTextToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/**
 * WordPress-style visual editor for a blog article. Edits happen in a
 * contentEditable surface with a formatting toolbar (like the block editor),
 * with a one-click switch to the raw HTML source. Everything leaving the
 * editor is passed through the article HTML allowlist.
 */
export const ArticleEditor = forwardRef<ArticleEditorHandle, Props>(function ArticleEditor(
  { value, onChange, placeholder = "Start writing your article…", className },
  ref,
) {
  const [mode, setMode] = useState<"visual" | "html">("visual");
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [block, setBlock] = useState("p");
  const editable = useRef<HTMLDivElement | null>(null);
  const savedRange = useRef<Range | null>(null);
  const linkInput = useRef<HTMLInputElement | null>(null);

  const emit = () => {
    const el = editable.current;
    if (!el) return;
    onChange(toStored(sanitizeArticleHtml(el.innerHTML)));
  };

  // Keep the DOM in sync with external changes (load post, generate, undo from source).
  useEffect(() => {
    const el = editable.current;
    if (!el || mode !== "visual") return;
    if (document.activeElement === el) return;
    const display = toDisplay(value);
    if (el.innerHTML !== display) el.innerHTML = display;
  }, [value, mode]);

  useEffect(() => {
    if (mode !== "visual") return;
    try {
      document.execCommand("defaultParagraphSeparator", false, "p");
    } catch {
      /* not supported: paragraphs fall back to browser default */
    }
  }, [mode]);

  const saveSelection = () => {
    const el = editable.current;
    const sel = window.getSelection();
    if (!el || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (el.contains(range.commonAncestorContainer)) savedRange.current = range.cloneRange();
  };

  const restoreSelection = () => {
    const range = savedRange.current;
    const sel = window.getSelection();
    if (!range || !sel) return;
    sel.removeAllRanges();
    sel.addRange(range);
  };

  const insertHtmlAtCaret = (html: string) => {
    const el = editable.current;
    if (!el) return;
    el.focus();
    restoreSelection();
    if (typeof document.execCommand === "function") {
      document.execCommand("insertHTML", false, toDisplay(html));
    } else {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) {
        el.insertAdjacentHTML("beforeend", toDisplay(html));
      } else {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        const fragment = range.createContextualFragment(toDisplay(html));
        const last = fragment.lastChild;
        range.insertNode(fragment);
        if (last) {
          range.setStartAfter(last);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
    }
    saveSelection();
    emit();
  };

  useImperativeHandle(ref, () => ({
    insertHtml(html) {
      const safe = sanitizeArticleHtml(html);
      if (mode === "html") {
        onChange(sanitizeArticleHtml(value + safe));
        return;
      }
      insertHtmlAtCaret(safe);
    },
    focus() {
      editable.current?.focus();
    },
  }));

  const command = (name: string, arg?: string) => {
    if (mode !== "visual") return;
    const el = editable.current;
    if (!el) return;
    el.focus();
    restoreSelection();
    try {
      if (typeof document.execCommand === "function") document.execCommand(name, false, arg);
    } catch {
      /* ignore unsupported commands */
    }
    saveSelection();
    emit();
  };

  const onBlockChange = (next: string) => {
    setBlock(next);
    command("formatBlock", next === "p" ? "P" : next.toUpperCase());
  };

  const openLink = () => {
    saveSelection();
    setLinkUrl("");
    setLinkOpen(true);
    requestAnimationFrame(() => linkInput.current?.focus());
  };

  const applyLink = () => {
    const url = linkUrl.trim();
    if (!/^https?:\/\//i.test(url)) return;
    command("createLink", url);
    setLinkOpen(false);
    setLinkUrl("");
    const sel = window.getSelection();
    sel?.removeAllRanges();
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (mode !== "visual") return;
    const data = e.clipboardData;
    const html = data.getData("text/html");
    const text = data.getData("text/plain");
    e.preventDefault();
    if (html && /<[a-z]/i.test(html)) {
      insertHtmlAtCaret(sanitizeArticleHtml(html));
    } else if (text) {
      insertHtmlAtCaret(plainTextToHtml(text));
    }
  };

  const toolButton =
    "inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-md px-2 text-sm text-foreground/80 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40";

  return (
    <div className={cn("overflow-hidden rounded-xl border bg-background", className)}>
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 px-2 py-1.5" role="toolbar" aria-label="Article formatting">
        <button type="button" className={toolButton} title="Undo" aria-label="Undo" onMouseDown={(e) => e.preventDefault()} onClick={() => command("undo")}>
          <Undo2 className="h-4 w-4" />
        </button>
        <button type="button" className={toolButton} title="Redo" aria-label="Redo" onMouseDown={(e) => e.preventDefault()} onClick={() => command("redo")}>
          <Redo2 className="h-4 w-4" />
        </button>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <select
          aria-label="Text style"
          className="h-8 rounded-md border bg-background px-2 text-sm"
          value={block}
          onChange={(e) => onBlockChange(e.target.value)}
          onMouseDown={() => saveSelection()}
        >
          <option value="p">Paragraph</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
          <option value="blockquote">Quote</option>
        </select>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <button type="button" className={toolButton} title="Bold (Ctrl+B)" aria-label="Bold" onMouseDown={(e) => e.preventDefault()} onClick={() => command("bold")}>
          <Bold className="h-4 w-4" />
        </button>
        <button type="button" className={toolButton} title="Italic (Ctrl+I)" aria-label="Italic" onMouseDown={(e) => e.preventDefault()} onClick={() => command("italic")}>
          <Italic className="h-4 w-4" />
        </button>
        <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
        <button type="button" className={toolButton} title="Bulleted list" aria-label="Bulleted list" onMouseDown={(e) => e.preventDefault()} onClick={() => command("insertUnorderedList")}>
          <List className="h-4 w-4" />
        </button>
        <button type="button" className={toolButton} title="Numbered list" aria-label="Numbered list" onMouseDown={(e) => e.preventDefault()} onClick={() => command("insertOrderedList")}>
          <ListOrdered className="h-4 w-4" />
        </button>
        <button type="button" className={toolButton} title="Quote" aria-label="Blockquote" onMouseDown={(e) => e.preventDefault()} onClick={() => command("formatBlock", "BLOCKQUOTE")}>
          <Quote className="h-4 w-4" />
        </button>
        <button type="button" className={toolButton} title="Insert link" aria-label="Insert link" onMouseDown={(e) => e.preventDefault()} onClick={openLink}>
          <Link2 className="h-4 w-4" />
        </button>
        <div className="ml-auto flex items-center gap-1 rounded-md border bg-background p-0.5 text-xs">
          <button
            type="button"
            className={cn("inline-flex items-center gap-1 rounded px-2 py-1", mode === "visual" ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}
            onClick={() => setMode("visual")}
            aria-pressed={mode === "visual"}
          >
            <Pilcrow className="h-3.5 w-3.5" /> Visual
          </button>
          <button
            type="button"
            className={cn("inline-flex items-center gap-1 rounded px-2 py-1", mode === "html" ? "bg-muted font-medium text-foreground" : "text-muted-foreground")}
            onClick={() => {
              if (mode === "visual") emit();
              setMode("html");
            }}
            aria-pressed={mode === "html"}
          >
            <Code className="h-3.5 w-3.5" /> Code
          </button>
        </div>
      </div>

      {linkOpen && (
        <div className="flex flex-wrap items-center gap-2 border-b bg-background px-2 py-2">
          <Link2 className="h-4 w-4 text-muted-foreground" />
          <input
            ref={linkInput}
            type="url"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                applyLink();
              }
              if (e.key === "Escape") setLinkOpen(false);
            }}
            placeholder="https://example.com/page"
            aria-label="Link URL"
            className="h-8 min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
          />
          <button
            type="button"
            className="h-8 rounded-md border px-3 text-sm font-medium hover:bg-muted disabled:opacity-40"
            disabled={!/^https?:\/\//i.test(linkUrl.trim())}
            onClick={applyLink}
          >
            Add link
          </button>
          <button type="button" className="h-8 rounded-md px-2 text-sm text-muted-foreground hover:bg-muted" onClick={() => setLinkOpen(false)}>
            Cancel
          </button>
        </div>
      )}

      {mode === "visual" ? (
        <div
          ref={editable}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label="Article content"
          data-placeholder={placeholder}
          className="we-editor min-h-[24rem] w-full px-5 py-4 text-base leading-relaxed outline-none sm:px-8 sm:py-6"
          onInput={emit}
          onBlur={() => {
            saveSelection();
            const el = editable.current;
            if (!el) return;
            const clean = sanitizeArticleHtml(el.innerHTML);
            const display = toDisplay(toStored(clean));
            if (el.innerHTML !== display) el.innerHTML = display;
            onChange(toStored(clean));
          }}
          onKeyUp={saveSelection}
          onMouseUp={saveSelection}
          onPaste={onPaste}
        />
      ) : (
        <textarea
          aria-label="Article HTML source"
          className="min-h-[24rem] w-full resize-y bg-background px-4 py-4 font-mono text-xs outline-none"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
});
