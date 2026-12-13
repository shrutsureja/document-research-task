import { Fragment, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Markdown from documents and models, rendered safely (.claude/rules/web.md): raw HTML is
 * dropped, images are never rendered (so nothing can make the browser fetch a URL), and
 * links are shown as plain text. No dangerouslySetInnerHTML anywhere.
 */
const plainLinks: Components = {
  a: ({ children }) => <span>{children}</span>,
  img: () => null,
  table: ({ children }) => (
    <div className="overflow-x-auto">
      <table className="my-2 w-full border-collapse text-left text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => <th className="border border-slate-200 bg-slate-50 px-2 py-1 font-medium">{children}</th>,
  td: ({ children }) => <td className="border border-slate-200 px-2 py-1">{children}</td>,
  p: ({ children }) => <p className="my-1">{children}</p>,
};

/** Block markdown: paragraphs, lists and GFM tables. */
export function Markdown({ children }: { children: string }): ReactNode {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]} components={plainLinks}>
      {children}
    </ReactMarkdown>
  );
}

const INLINE = ["p", "strong", "em", "code", "del", "span"];

/** Inline markdown only (bold, italic, code), for one sentence or table cell. */
export function InlineMarkdown({ children }: { children: string }): ReactNode {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      skipHtml
      allowedElements={INLINE}
      unwrapDisallowed
      components={{ p: ({ children: c }) => <Fragment>{c}</Fragment>, a: ({ children: c }) => <span>{c}</span> }}
    >
      {children}
    </ReactMarkdown>
  );
}
