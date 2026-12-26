import { createRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ArticleEditor, type ArticleEditorHandle } from "@/components/article-editor";

describe("ArticleEditor", () => {
  it("renders the WordPress-style visual surface with a formatting toolbar", () => {
    render(<ArticleEditor value="<h2>Hello</h2><p>World</p>" onChange={() => {}} />);
    expect(screen.getByRole("toolbar", { name: /Article formatting/i })).toBeInTheDocument();
    const surface = screen.getByRole("textbox", { name: /Article content/i });
    expect(surface.innerHTML).toContain("<h2>Hello</h2>");
    expect(screen.getByRole("button", { name: /Bold/i })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Heading 2" })).toBeInTheDocument();
    expect(screen.getByLabelText(/Text style/i)).toBeInTheDocument();
  });

  it("emits sanitized HTML when the surface is edited", () => {
    const onChange = vi.fn();
    render(<ArticleEditor value="<p>Start</p>" onChange={onChange} />);
    const surface = screen.getByRole("textbox", { name: /Article content/i });
    surface.innerHTML = '<p>Safe<script>alert(1)</script><strong>bold</strong></p>';
    fireEvent.input(surface);
    expect(onChange).toHaveBeenCalledTimes(1);
    const html = String(onChange.mock.calls[0]?.[0] ?? "");
    expect(html).toContain("<strong>bold</strong>");
    expect(html).not.toMatch(/script|alert/i);
  });

  it("switches to Code mode for raw HTML editing", () => {
    const onChange = vi.fn();
    render(<ArticleEditor value="<p>Start</p>" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Code/i }));
    const source = screen.getByLabelText(/Article HTML source/i);
    expect(source).toHaveValue("<p>Start</p>");
    fireEvent.change(source, { target: { value: "<p>Edited</p>" } });
    expect(onChange).toHaveBeenCalledWith("<p>Edited</p>");
  });

  it("inserts attachment HTML through the imperative handle", () => {
    const onChange = vi.fn();
    const ref = createRef<ArticleEditorHandle>();
    render(<ArticleEditor ref={ref} value="<p>Start</p>" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: /Code/i }));
    ref.current?.insertHtml('<figure data-attachment="m1"><img src="/api/media/m1" /></figure>');
    expect(onChange).toHaveBeenCalled();
    const html = onChange.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain('data-attachment="m1"');
    expect(html).toContain('src="/api/media/m1"');
  });
});
