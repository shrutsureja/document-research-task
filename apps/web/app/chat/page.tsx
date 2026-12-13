"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Fragment,
  Suspense,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { ChatSummary, DocumentSummary, Message, PublicUser, Segment, Source } from "@app/shared";
import { InlineMarkdown, Markdown } from "@/components/Markdown";
import { ApiRequestError, askQuestion, createChat, getChat, getMe, listChats, listDocuments } from "@/lib/api";

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiRequestError ? err.message : fallback;
}

export default function ChatPage(): ReactNode {
  // useSearchParams needs a Suspense boundary in a static export.
  return (
    <Suspense fallback={<p className="p-6 text-sm text-slate-500">Loading…</p>}>
      <ChatApp />
    </Suspense>
  );
}

function ChatApp(): ReactNode {
  const router = useRouter();
  const chatId = useSearchParams().get("id");
  const [user, setUser] = useState<PublicUser | null>(null);
  const [chats, setChats] = useState<ChatSummary[]>([]);

  useEffect(() => {
    getMe()
      .then((u) => {
        if (u) setUser(u);
        else router.replace("/login/");
      })
      .catch(() => router.replace("/login/"));
  }, [router]);

  const refreshChats = useCallback(async (): Promise<void> => {
    try {
      setChats(await listChats());
    } catch {
      // The list is a convenience; the open chat still works without it.
    }
  }, []);

  useEffect(() => {
    if (user) void refreshChats();
  }, [user, refreshChats]);

  if (!user) return <p className="p-6 text-sm text-slate-500">Loading…</p>;

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <span className="font-semibold">Document research</span>
        <nav aria-label="Main" className="flex items-center gap-4 text-sm">
          <Link href="/documents/" className="text-blue-700 underline">
            Documents
          </Link>
          <span className="text-slate-600">{user.email}</span>
        </nav>
      </header>
      <div className="flex flex-1">
        <aside aria-label="Chats" className="w-60 shrink-0 border-r border-slate-200 bg-white p-4">
          <Link
            href="/chat/"
            className="mb-4 block rounded-md bg-blue-700 px-3 py-2 text-center text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            New chat
          </Link>
          <ul className="space-y-1 text-sm">
            {chats.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/chat/?id=${c.id}`}
                  aria-current={c.id === chatId ? "page" : undefined}
                  className={`block truncate rounded px-2 py-1 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700 ${c.id === chatId ? "bg-slate-100 font-medium" : ""}`}
                >
                  {c.title || "New chat"}
                </Link>
              </li>
            ))}
          </ul>
        </aside>
        {chatId ? (
          <ChatThread key={chatId} chatId={chatId} onChanged={refreshChats} />
        ) : (
          <NewChat
            onCreated={(id) => {
              void refreshChats();
              router.push(`/chat/?id=${id}`);
            }}
          />
        )}
      </div>
    </div>
  );
}

function NewChat({ onCreated }: { onCreated: (id: string) => void }): ReactNode {
  const id = useId();
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [scope, setScope] = useState<"all" | "selected">("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    listDocuments()
      .then((all) => setDocs(all.filter((d) => d.currentVersionId !== null)))
      .catch((err: unknown) => setError(errorText(err, "Couldn't load your documents.")));
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    if (scope === "selected" && selected.size === 0) {
      setError("Choose at least one document, or ask across all documents.");
      return;
    }
    setBusy(true);
    try {
      const chat = await createChat({ scope, documentIds: scope === "selected" ? [...selected] : [] });
      onCreated(chat.id);
    } catch (err: unknown) {
      setError(errorText(err, "Couldn't start the chat."));
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto w-full max-w-xl px-6 py-10">
      <h1 className="mb-1 text-xl font-semibold">New chat</h1>
      <p className="mb-6 text-sm text-slate-600">Answers come only from the documents you choose, with their sources.</p>
      <form
        onSubmit={(e) => {
          void onSubmit(e);
        }}
        className="space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
      >
        <fieldset>
          <legend className="mb-2 text-sm font-medium">Which documents should this chat use?</legend>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-scope`}
                checked={scope === "all"}
                onChange={() => setScope("all")}
                className="focus-visible:outline-2 focus-visible:outline-blue-700"
              />
              All my documents
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name={`${id}-scope`}
                checked={scope === "selected"}
                onChange={() => setScope("selected")}
                className="focus-visible:outline-2 focus-visible:outline-blue-700"
              />
              Only the documents I select
            </label>
          </div>
        </fieldset>
        {scope === "selected" && (
          <fieldset>
            <legend className="mb-2 text-sm font-medium">Documents</legend>
            {docs === null ? (
              <p className="text-sm text-slate-500">Loading…</p>
            ) : docs.length === 0 ? (
              <p className="text-sm text-slate-600">
                No processed documents yet.{" "}
                <Link href="/documents/" className="text-blue-700 underline">
                  Upload one
                </Link>
                .
              </p>
            ) : (
              <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
                {docs.map((d) => (
                  <li key={d.id}>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selected.has(d.id)}
                        onChange={(e) => {
                          const next = new Set(selected);
                          if (e.target.checked) next.add(d.id);
                          else next.delete(d.id);
                          setSelected(next);
                        }}
                        className="focus-visible:outline-2 focus-visible:outline-blue-700"
                      />
                      {d.title}
                      <span className="text-xs text-slate-500">v{d.latest?.versionNo ?? 1}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </fieldset>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
        >
          {busy ? "Starting…" : "Start chat"}
        </button>
      </form>
    </main>
  );
}

interface Pending {
  question: string;
  text: string;
  searchQuery: string | null | undefined;
}

function ChatThread({ chatId, onChanged }: { chatId: string; onChanged: () => Promise<void> }): ReactNode {
  const id = useId();
  const [chat, setChat] = useState<ChatSummary | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    getChat(chatId)
      .then((d) => {
        setChat(d.chat);
        setMessages(d.messages);
        setSelectedId(d.messages.filter((m) => m.role === "assistant").at(-1)?.id ?? null);
      })
      .catch((err: unknown) =>
        setLoadError(err instanceof ApiRequestError && err.status === 404 ? "This chat doesn't exist." : errorText(err, "Couldn't load the chat.")),
      );
  }, [chatId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, pending?.text]);

  async function send(): Promise<void> {
    const q = question.trim();
    if (q === "" || pending) return;
    setAskError(null);
    setQuestion("");
    setPending({ question: q, text: "", searchQuery: undefined });
    try {
      await askQuestion(chatId, q, (event) => {
        if (event.type === "question") {
          setMessages((m) => [...m, event.message]);
        } else if (event.type === "search") {
          setPending((p) => (p ? { ...p, searchQuery: event.searchQuery } : p));
        } else if (event.type === "delta") {
          setPending((p) => (p ? { ...p, text: p.text + event.text } : p));
        } else {
          setMessages((m) => [...m, event.message]);
          setSelectedId(event.message.id);
          setHighlight(null);
          setPending(null);
        }
      });
    } catch (err: unknown) {
      setAskError(errorText(err, "Couldn't send the question. Please try again."));
    } finally {
      setPending(null);
      void onChanged();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  }

  if (loadError)
    return (
      <p role="alert" className="p-6 text-sm text-red-700">
        {loadError}
      </p>
    );
  if (!chat) return <p className="p-6 text-sm text-slate-500">Loading…</p>;

  const selected = messages.find((m) => m.id === selectedId) ?? null;

  return (
    <div className="flex min-w-0 flex-1">
      <main className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-slate-200 bg-white px-6 py-2 text-xs text-slate-600">
          {chat.scope === "all" ? (
            <>Searching: all your documents</>
          ) : chat.documents.length === 0 ? (
            <>Searching: the documents this chat was limited to have all been deleted</>
          ) : (
            <>Searching only: {chat.documents.map((d) => d.title).join(", ")}</>
          )}
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-6" aria-live="polite">
          {messages.length === 0 && !pending && (
            <p className="text-sm text-slate-600">Ask a question about your documents.</p>
          )}
          {messages.map((m, i) =>
            m.role === "user" ? (
              <UserBubble key={m.id} text={m.content} />
            ) : (
              <AssistantMessage
                key={m.id}
                message={m}
                question={messages[i - 1]?.role === "user" ? (messages[i - 1]?.content ?? "") : ""}
                selected={m.id === selectedId}
                onSelect={() => setSelectedId(m.id)}
                onLabel={(label) => {
                  setSelectedId(m.id);
                  setHighlight(label);
                }}
              />
            ),
          )}
          {pending && (
            <>
              {!messages.some((m) => m.role === "user" && m.content === pending.question && m === messages.at(-1)) && (
                <UserBubble text={pending.question} />
              )}
              <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm shadow-sm">
                {pending.searchQuery && pending.searchQuery !== pending.question && (
                  <p className="mb-2 text-xs text-slate-500">Searched for: {pending.searchQuery}</p>
                )}
                <p className="whitespace-pre-wrap text-slate-800">{pending.text || "Searching your documents…"}</p>
                <p className="mt-2 text-xs text-slate-500" role="status">
                  {pending.text ? "Writing… sources are checked when the answer is complete." : ""}
                </p>
              </div>
            </>
          )}
          <div ref={bottom} />
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
          className="border-t border-slate-200 bg-white px-6 py-3"
        >
          {askError && (
            <p role="alert" className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {askError}
            </p>
          )}
          <label htmlFor={`${id}-q`} className="sr-only">
            Your question
          </label>
          <div className="flex gap-2">
            <textarea
              id={`${id}-q`}
              rows={2}
              value={question}
              maxLength={2000}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Ask a question (Enter to send, Shift+Enter for a new line)"
              className="flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
            />
            <button
              type="submit"
              disabled={pending !== null || question.trim() === ""}
              className="self-end rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
            >
              {pending ? "Answering…" : "Ask"}
            </button>
          </div>
        </form>
      </main>
      <SourcesPanel message={selected} highlight={highlight} />
    </div>
  );
}

function UserBubble({ text }: { text: string }): ReactNode {
  return (
    <div className="flex justify-end">
      <p className="max-w-[80%] whitespace-pre-wrap rounded-lg bg-blue-700 px-4 py-2 text-sm text-white">{text}</p>
    </div>
  );
}

function AssistantMessage({
  message,
  question,
  selected,
  onSelect,
  onLabel,
}: {
  message: Message;
  question: string;
  selected: boolean;
  onSelect: () => void;
  onLabel: (label: string) => void;
}): ReactNode {
  const flagged = message.segments?.filter((s) => s.supported === false).length ?? 0;
  const tone =
    message.status === "error"
      ? "border-red-200 bg-red-50"
      : message.status === "refused"
        ? "border-amber-200 bg-amber-50"
        : "border-slate-200 bg-white";
  return (
    <article
      className={`rounded-lg border p-4 text-sm shadow-sm ${tone} ${selected ? "ring-2 ring-blue-200" : ""}`}
      aria-label={message.status === "complete" ? "Answer" : message.status === "refused" ? "Refusal" : "Error"}
    >
      {message.searchQuery && message.searchQuery !== question && (
        <p className="mb-2 text-xs text-slate-500">Searched for: {message.searchQuery}</p>
      )}
      {message.status === "complete" && message.segments ? (
        <CheckedAnswer segments={message.segments} onLabel={onLabel} />
      ) : message.status === "error" ? (
        <p role="alert" className="text-red-800">
          {message.content}
        </p>
      ) : (
        <p className="text-amber-900">{message.content}</p>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500">
        {message.status === "complete" && flagged > 0 && (
          <span className="text-amber-800">
            {flagged} {flagged === 1 ? "part is" : "parts are"} not supported by your documents (marked)
          </span>
        )}
        {message.sources.length > 0 && (
          <button
            type="button"
            onClick={onSelect}
            className="text-blue-700 underline focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            {selected ? "Sources shown" : `Show ${message.sources.length} sources`}
          </button>
        )}
      </div>
    </article>
  );
}

/** A sentence or cell with its [S#] labels turned into buttons that open the source. */
function WithLabels({ text, onLabel }: { text: string; onLabel: (label: string) => void }): ReactNode {
  const parts = text.split(/(\[S\d+\])/g);
  return (
    <>
      {parts.map((part, i) => {
        const m = /^\[(S\d+)\]$/.exec(part);
        if (!m?.[1]) return part === "" ? null : <InlineMarkdown key={i}>{part}</InlineMarkdown>;
        const label = m[1];
        return (
          <button
            key={i}
            type="button"
            onClick={() => onLabel(label)}
            aria-label={`Show source ${label}`}
            className="mx-0.5 rounded bg-blue-50 px-1 text-xs font-medium text-blue-800 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            {label}
          </button>
        );
      })}
    </>
  );
}

function Unit({ segment, onLabel }: { segment: Segment; onLabel: (label: string) => void }): ReactNode {
  if (segment.supported === false) {
    return (
      <mark
        className="rounded bg-amber-100 text-slate-900 underline decoration-amber-500 decoration-dotted"
        title={`Not supported by your documents: ${segment.reasons.join("; ")}`}
      >
        <WithLabels text={segment.text} onLabel={onLabel} />
        <span className="ml-1 text-xs font-medium text-amber-800">[not supported by your documents]</span>
      </mark>
    );
  }
  return <WithLabels text={segment.text} onLabel={onLabel} />;
}

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/** Renders the checked answer block by block, marking each unsupported unit. */
function CheckedAnswer({ segments, onLabel }: { segments: Segment[]; onLabel: (label: string) => void }): ReactNode {
  const blocks = new Map<number, Segment[]>();
  for (const s of segments) blocks.set(s.blockIndex, [...(blocks.get(s.blockIndex) ?? []), s]);
  return (
    <div className="space-y-2 text-slate-800">
      {[...blocks.entries()].map(([index, units]) => {
        const kind = units[0]?.block;
        if (kind === "heading") {
          return (
            <p key={index} className="font-semibold">
              <InlineMarkdown>{(units[0]?.text ?? "").replace(/^#+\s*/, "")}</InlineMarkdown>
            </p>
          );
        }
        if (kind === "list") {
          const ordered = /^\s*\d/.test(units[0]?.text ?? "");
          const items = units.map((u, i) => (
            <li key={i}>
              <Unit segment={{ ...u, text: u.text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "") }} onLabel={onLabel} />
            </li>
          ));
          return ordered ? (
            <ol key={index} className="list-decimal space-y-1 pl-5">
              {items}
            </ol>
          ) : (
            <ul key={index} className="list-disc space-y-1 pl-5">
              {items}
            </ul>
          );
        }
        if (kind === "table") {
          const [head, ...rows] = units;
          return (
            <div key={index} className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                {head && (
                  <thead>
                    <tr>
                      {cells(head.text).map((c, i) => (
                        <th key={i} scope="col" className="border border-slate-200 bg-slate-50 px-2 py-1 font-medium">
                          <InlineMarkdown>{c}</InlineMarkdown>
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody>
                  {rows.map((r, i) => (
                    <tr
                      key={i}
                      className={r.supported === false ? "bg-amber-100" : ""}
                      title={r.supported === false ? "Not supported by your documents" : undefined}
                    >
                      {cells(r.text).map((c, j) => (
                        <td key={j} className="border border-slate-200 px-2 py-1">
                          <WithLabels text={c} onLabel={onLabel} />
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={index}>
            {units.map((u, i) => (
              <Fragment key={i}>
                {i > 0 && " "}
                <Unit segment={u} onLabel={onLabel} />
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

function SourcesPanel({ message, highlight }: { message: Message | null; highlight: string | null }): ReactNode {
  const refs = useRef(new Map<string, HTMLLIElement>());
  useEffect(() => {
    if (highlight) refs.current.get(highlight)?.scrollIntoView({ block: "nearest" });
  }, [highlight, message?.id]);

  const sources = message ? [...message.sources].sort((a, b) => Number(b.cited) - Number(a.cited)) : [];
  return (
    <aside aria-label="Sources" className="hidden w-96 shrink-0 overflow-y-auto border-l border-slate-200 bg-white p-4 lg:block">
      <h2 className="mb-3 text-sm font-semibold">Sources</h2>
      {sources.length === 0 ? (
        <p className="text-sm text-slate-500">Select an answer to see the passages it was given.</p>
      ) : (
        <ul className="space-y-3">
          {sources.map((s) => (
            <SourceCard
              key={s.label}
              source={s}
              highlighted={s.label === highlight}
              refCallback={(el) => {
                if (el) refs.current.set(s.label, el);
                else refs.current.delete(s.label);
              }}
            />
          ))}
        </ul>
      )}
    </aside>
  );
}

function SourceCard({
  source,
  highlighted,
  refCallback,
}: {
  source: Source;
  highlighted: boolean;
  refCallback: (el: HTMLLIElement | null) => void;
}): ReactNode {
  return (
    <li
      ref={refCallback}
      className={`rounded-md border p-3 text-xs ${highlighted ? "border-blue-400 ring-2 ring-blue-200" : "border-slate-200"}`}
    >
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="font-medium text-slate-800">
          [{source.label}] {source.documentTitle}
        </span>
        {source.cited && <span className="rounded bg-green-50 px-1.5 text-green-800">cited</span>}
      </div>
      <p className="mb-2 text-slate-500">
        Version {source.versionNo} · page {source.pageNo} · {source.kind === "table" ? "table" : "text"} · similarity{" "}
        {source.similarity.toFixed(2)}
      </p>
      {source.deleted ? (
        <p className="text-slate-500">Source deleted.</p>
      ) : source.kind === "table" ? (
        <div className="text-slate-800">
          <Markdown>{source.content}</Markdown>
        </div>
      ) : (
        <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-slate-800">{source.content}</p>
      )}
    </li>
  );
}
