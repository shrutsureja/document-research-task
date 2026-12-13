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
import type { ChatSummary, DocumentSummary, Message, PageView, PublicUser, Segment, Source } from "@app/shared";
import { AppHeader, FOCUS } from "@/components/AppHeader";
import { InlineMarkdown, Markdown } from "@/components/Markdown";
import {
  ApiRequestError,
  askQuestion,
  createChat,
  deleteChat,
  getChat,
  getMe,
  getPageView,
  listChats,
  listDocuments,
  pageImageUrl,
} from "@/lib/api";


function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiRequestError ? err.message : fallback;
}

function when(iso: string): string {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days < 1) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (days < 7) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "numeric", month: "short" });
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
  const params = useSearchParams();
  const chatId = params.get("id");
  const preselect = params.get("doc");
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
    // A fixed-height shell: only the thread scrolls, so the question box is always visible.
    <div className="flex h-dvh flex-col overflow-hidden bg-slate-50">
      <AppHeader email={user.email} page="chat" />
      <div className="flex min-h-0 flex-1">
        <aside aria-label="Chats" className="hidden w-64 shrink-0 flex-col border-r border-slate-200 bg-white md:flex">
          <div className="p-3">
            <Link
              href="/chat/"
              className={`flex items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm font-medium text-slate-800 shadow-xs hover:bg-slate-50 ${FOCUS}`}
            >
              <span aria-hidden className="text-base leading-none">
                +
              </span>{" "}
              New chat
            </Link>
          </div>
          <p className="px-4 pb-1 text-xs font-medium uppercase tracking-wide text-slate-400">Recent</p>
          <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3 text-sm">
            {chats.length === 0 && <li className="px-2 py-1 text-slate-500">No chats yet.</li>}
            {chats.map((c) => (
              <ChatListItem
                key={c.id}
                chat={c}
                active={c.id === chatId}
                onDeleted={async () => {
                  await refreshChats();
                  if (c.id === chatId) router.push("/chat/");
                }}
              />
            ))}
          </ul>
        </aside>
        {chatId ? (
          <ChatThread key={chatId} chatId={chatId} onChanged={refreshChats} />
        ) : (
          <NewChat
            preselect={preselect}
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

function ChatListItem({
  chat: c,
  active,
  onDeleted,
}: {
  chat: ChatSummary;
  active: boolean;
  onDeleted: () => Promise<void>;
}): ReactNode {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  async function onDelete(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await deleteChat(c.id);
      await onDeleted();
    } catch (err: unknown) {
      setError(errorText(err, "Couldn't delete the chat."));
      setBusy(false);
    }
  }

  if (confirming) {
    return (
      <li
        role="alertdialog"
        aria-labelledby={titleId}
        className="rounded-md border border-red-200 bg-red-50 px-2 py-2 text-xs"
        onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) setConfirming(false);
        }}
      >
        <p id={titleId} className="text-red-900">
          Delete this chat and all its messages? This can&apos;t be undone.
        </p>
        {error && (
          <p role="alert" className="mt-1 text-red-700">
            {error}
          </p>
        )}
        <div className="mt-2 flex gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void onDelete();
            }}
            className="rounded bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
          >
            {busy ? "Deleting…" : "Delete"}
          </button>
          <button
            type="button"
            ref={cancelRef}
            disabled={busy}
            onClick={() => setConfirming(false)}
            className={`rounded border border-slate-200 bg-white px-2 py-1 hover:bg-slate-50 ${FOCUS}`}
          >
            Cancel
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="group relative">
      <Link
        href={`/chat/?id=${c.id}`}
        aria-current={active ? "page" : undefined}
        className={`block rounded-md py-1.5 pr-8 pl-2 ${active ? "bg-indigo-50 text-indigo-900" : "text-slate-700 hover:bg-slate-100"} ${FOCUS}`}
      >
        <span className="block truncate">{c.title || "New chat"}</span>
        <span className="flex justify-between gap-2 text-xs text-slate-500">
          <span className="truncate">
            {c.scope === "all" ? "All documents" : `${c.documents.length} document${c.documents.length === 1 ? "" : "s"}`}
          </span>
          <span className="shrink-0">{when(c.updatedAt)}</span>
        </span>
      </Link>
      <button
        type="button"
        onClick={() => setConfirming(true)}
        aria-label={`Delete chat: ${c.title || "New chat"}`}
        title="Delete chat"
        className={`absolute top-1.5 right-1.5 grid size-6 place-items-center rounded text-slate-400 hover:bg-red-50 hover:text-red-600 ${active ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"} ${FOCUS}`}
      >
        <svg aria-hidden viewBox="0 0 20 20" className="size-3.5" fill="currentColor">
          <path d="M8.75 1A2.75 2.75 0 0 0 6 3.75v.44c-.8.08-1.58.17-2.37.29a.75.75 0 1 0 .23 1.48l.15-.02.84 10.44A2.75 2.75 0 0 0 7.59 19h4.82a2.75 2.75 0 0 0 2.74-2.62l.84-10.44.15.02a.75.75 0 1 0 .23-1.48A41 41 0 0 0 14 4.19v-.44A2.75 2.75 0 0 0 11.25 1h-2.5ZM10 4c.84 0 1.67.02 2.5.06v-.31c0-.69-.56-1.25-1.25-1.25h-2.5c-.69 0-1.25.56-1.25 1.25v.31C8.33 4.02 9.16 4 10 4ZM8.58 7.72a.75.75 0 0 0-1.5.06l.3 7.5a.75.75 0 1 0 1.5-.06l-.3-7.5Zm4.34.06a.75.75 0 1 0-1.5-.06l-.3 7.5a.75.75 0 1 0 1.5.06l.3-7.5Z" />
        </svg>
      </button>
    </li>
  );
}

function NewChat({ preselect, onCreated }: { preselect: string | null; onCreated: (id: string) => void }): ReactNode {
  const id = useId();
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  // "Ask about this document" on the documents page opens this with that document picked.
  const [scope, setScope] = useState<"all" | "selected">(preselect ? "selected" : "all");
  const [selected, setSelected] = useState<Set<string>>(new Set(preselect ? [preselect] : []));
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

  const option = (value: "all" | "selected", title: string, hint: string): ReactNode => (
    <label
      className={`flex cursor-pointer gap-3 rounded-lg border p-3 has-focus-visible:outline-2 has-focus-visible:outline-indigo-600 ${scope === value ? "border-indigo-500 bg-indigo-50/60" : "border-slate-200 bg-white hover:bg-slate-50"}`}
    >
      <input
        type="radio"
        name={`${id}-scope`}
        checked={scope === value}
        onChange={() => setScope(value)}
        className="mt-0.5 accent-indigo-600"
      />
      <span>
        <span className="block text-sm font-medium text-slate-900">{title}</span>
        <span className="block text-xs text-slate-500">{hint}</span>
      </span>
    </label>
  );

  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-6 py-14">
        <h1 className="text-2xl font-semibold tracking-tight">Start a new chat</h1>
        <p className="mt-1 mb-8 text-sm text-slate-600">
          Answers come only from the documents you choose, and every sentence is checked against its source.
        </p>
        <form
          onSubmit={(e) => {
            void onSubmit(e);
          }}
          className="space-y-5"
        >
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium text-slate-800">Which documents should this chat use?</legend>
            {option("all", "All my documents", "Search everything you've uploaded, including documents added later.")}
            {option("selected", "Only the documents I pick", "Keep answers to a fixed set of documents.")}
          </fieldset>
          {scope === "selected" && (
            <fieldset className="rounded-lg border border-slate-200 bg-white p-3">
              <legend className="px-1 text-sm font-medium text-slate-800">Documents</legend>
              {docs === null ? (
                <p className="text-sm text-slate-500">Loading…</p>
              ) : docs.length === 0 ? (
                <p className="text-sm text-slate-600">
                  No processed documents yet.{" "}
                  <Link href="/documents/" className={`text-indigo-700 underline ${FOCUS}`}>
                    Upload one
                  </Link>
                  .
                </p>
              ) : (
                <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto text-sm">
                  {docs.map((d) => (
                    <li key={d.id}>
                      <label className="flex cursor-pointer items-center gap-3 px-1 py-2 hover:bg-slate-50">
                        <input
                          type="checkbox"
                          checked={selected.has(d.id)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(d.id);
                            else next.delete(d.id);
                            setSelected(next);
                          }}
                          className={`accent-indigo-600 ${FOCUS}`}
                        />
                        <span className="flex-1 truncate">{d.title}</span>
                        <span className="text-xs text-slate-500">v{d.current?.versionNo ?? 1}</span>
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
            className={`rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60 ${FOCUS}`}
          >
            {busy ? "Starting…" : "Start chat"}
          </button>
        </form>
      </div>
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
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    getChat(chatId)
      .then((d) => {
        setChat(d.chat);
        setMessages(d.messages);
        setSelectedId(d.messages.filter((m) => m.role === "assistant" && m.sources.length > 0).at(-1)?.id ?? null);
      })
      .catch((err: unknown) =>
        setLoadError(
          err instanceof ApiRequestError && err.status === 404
            ? "This chat doesn't exist."
            : errorText(err, "Couldn't load the chat."),
        ),
      );
  }, [chatId]);

  useEffect(() => {
    if (chat) input.current?.focus();
  }, [chat]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, pending?.text]);

  // Grow the question box with its text, up to a limit.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [question]);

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
          if (event.message.sources.length > 0) setSelectedId(event.message.id);
          setHighlight(null);
          setPending(null);
        }
      });
    } catch (err: unknown) {
      setAskError(errorText(err, "Couldn't send the question. Please try again."));
    } finally {
      setPending(null);
      void onChanged();
      input.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): void {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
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
  const last = messages.at(-1);
  const questionShown = last?.role === "user" && last.content === pending?.question;

  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-5 py-1.5 text-xs text-slate-600">
          <span className="font-medium text-slate-500">Searching</span>
          {chat.scope === "all" ? (
            <span className="rounded-full bg-slate-100 px-2 py-0.5">All your documents</span>
          ) : chat.documents.length === 0 ? (
            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-amber-800">
              The documents this chat was limited to have all been deleted
            </span>
          ) : (
            chat.documents.map((d) => (
              <span key={d.id} className="max-w-48 truncate rounded-full bg-slate-100 px-2 py-0.5">
                {d.title}
              </span>
            ))
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
          <div className="mx-auto w-full max-w-3xl space-y-7 px-5 py-8">
            {messages.length === 0 && !pending && (
              <div className="py-16 text-center">
                <p className="text-lg font-medium text-slate-800">Ask anything about your documents</p>
                <p className="mt-1 text-sm text-slate-500">
                  Every sentence of the answer is checked against the passage it cites.
                </p>
              </div>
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
                  onSelect={() => {
                    setSelectedId(m.id);
                    setHighlight(null);
                    setSourcesOpen(true);
                  }}
                  onLabel={(label) => {
                    setSelectedId(m.id);
                    setHighlight(label);
                    setSourcesOpen(true);
                  }}
                />
              ),
            )}
            {pending && (
              <>
                {!questionShown && <UserBubble text={pending.question} />}
                <div className="flex gap-3">
                  <Avatar />
                  <div className="min-w-0 flex-1 pt-1 text-[15px] leading-7 text-slate-800">
                    {pending.searchQuery && pending.searchQuery !== pending.question && (
                      <SearchedFor query={pending.searchQuery} />
                    )}
                    {pending.text ? (
                      <>
                        <p className="whitespace-pre-wrap">{pending.text}</p>
                        <p className="mt-2 text-xs text-slate-500" role="status">
                          Writing… each sentence is checked against its source when the answer is complete.
                        </p>
                      </>
                    ) : (
                      <p className="flex items-center gap-2 text-sm text-slate-500" role="status">
                        <span aria-hidden className="size-2 animate-pulse rounded-full bg-indigo-500" />
                        Searching your documents…
                      </p>
                    )}
                  </div>
                </div>
              </>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <div className="shrink-0 border-t border-slate-200 bg-white px-5 pt-3 pb-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
            className="mx-auto w-full max-w-3xl"
          >
            {askError && (
              <p role="alert" className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
                {askError}
              </p>
            )}
            <label htmlFor={`${id}-q`} className="sr-only">
              Your question
            </label>
            <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white p-2 shadow-sm focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-100">
              <textarea
                id={`${id}-q`}
                ref={input}
                rows={1}
                value={question}
                maxLength={2000}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={messages.length === 0 ? "Ask a question…" : "Ask a follow-up…"}
                className="max-h-[200px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[15px] outline-none placeholder:text-slate-400"
              />
              <button
                type="submit"
                disabled={pending !== null || question.trim() === ""}
                aria-label={pending ? "Answering" : "Send question"}
                className={`grid size-9 shrink-0 place-items-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 disabled:bg-slate-300 ${FOCUS}`}
              >
                {pending ? (
                  <span
                    aria-hidden
                    className="size-3.5 animate-spin rounded-full border-2 border-white border-t-transparent"
                  />
                ) : (
                  <svg aria-hidden viewBox="0 0 20 20" className="size-4" fill="currentColor">
                    <path d="M3.1 2.3a.75.75 0 0 1 .8-.1l14 7.1a.75.75 0 0 1 0 1.4l-14 7.1a.75.75 0 0 1-1-.9L4.6 10 2.9 3.1a.75.75 0 0 1 .2-.8Zm2.9 8.45-1.2 4.9L15.4 10 4.8 4.35l1.2 4.9h5.25a.75.75 0 0 1 0 1.5H6Z" />
                  </svg>
                )}
              </button>
            </div>
            <p className="mt-1.5 text-center text-xs text-slate-400">Enter to send · Shift+Enter for a new line</p>
          </form>
        </div>
      </main>
      <SourcesPanel message={selected} highlight={highlight} open={sourcesOpen} onClose={() => setSourcesOpen(false)} />
    </div>
  );
}

function Avatar(): ReactNode {
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full bg-indigo-100 text-xs font-semibold text-indigo-700"
    >
      AI
    </span>
  );
}

function SearchedFor({ query }: { query: string }): ReactNode {
  return (
    <p className="mb-1 flex items-center gap-1.5 text-xs text-slate-500">
      <svg aria-hidden viewBox="0 0 20 20" className="size-3.5 shrink-0" fill="currentColor">
        <path d="M9 3.5a5.5 5.5 0 1 0 3.4 9.83l3.64 3.63a.75.75 0 1 0 1.06-1.06l-3.63-3.64A5.5 5.5 0 0 0 9 3.5ZM5 9a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z" />
      </svg>
      <span>
        Searched for: <span className="text-slate-700">{query}</span>
      </span>
    </p>
  );
}

function UserBubble({ text }: { text: string }): ReactNode {
  return (
    <div className="flex justify-end">
      <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2.5 text-[15px] text-white shadow-sm">
        {text}
      </p>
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
  const cited = message.sources.filter((s) => s.cited).length;
  return (
    <article
      className="flex gap-3"
      aria-label={message.status === "complete" ? "Answer" : message.status === "refused" ? "Refusal" : "Error"}
    >
      <Avatar />
      <div className="min-w-0 flex-1 pt-1">
        {message.searchQuery && message.searchQuery !== question && <SearchedFor query={message.searchQuery} />}
        {message.status === "complete" && message.segments ? (
          <div className="text-[15px] leading-7 text-slate-800">
            <CheckedAnswer segments={message.segments} onLabel={onLabel} />
          </div>
        ) : message.status === "error" ? (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {message.content}
          </p>
        ) : (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="mb-0.5 font-medium">No answer from your documents</p>
            <p>{message.content}</p>
          </div>
        )}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          {message.status === "complete" && (
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${flagged === 0 ? "bg-emerald-50 text-emerald-800" : "bg-amber-50 text-amber-800"}`}
            >
              <span aria-hidden>{flagged === 0 ? "✓" : "!"}</span>
              {flagged === 0 && message.sources.some((s) => s.cited && s.deleted)
                ? "Checked against its sources when written; a cited document has since been deleted"
                : flagged === 0
                  ? "Every sentence matched to its source"
                : `${flagged} ${flagged === 1 ? "part" : "parts"} couldn't be matched to your documents (dotted underline)`}
            </span>
          )}
          {message.sources.length > 0 && (
            <button
              type="button"
              onClick={onSelect}
              aria-pressed={selected}
              className={`rounded-full border px-2 py-0.5 ${selected ? "border-indigo-300 bg-indigo-50 text-indigo-800" : "border-slate-200 text-slate-600 hover:bg-slate-50"} ${FOCUS}`}
            >
              {cited > 0 ? `${cited} cited · ` : ""}
              {message.sources.length} {message.sources.length === 1 ? "passage" : "passages"} searched
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

/** A sentence or cell with its [S#] labels turned into small buttons that open the source. */
function WithLabels({ text, onLabel }: { text: string; onLabel: (label: string) => void }): ReactNode {
  const parts = text.replace(/\s+(\[S\d+\])/g, "$1").split(/(\[S\d+\])/g);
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
            className={`relative -top-1.5 mx-0.5 rounded px-1 text-[10px] leading-4 font-semibold text-indigo-700 ring-1 ring-indigo-200 hover:bg-indigo-50 ${FOCUS}`}
          >
            {label.slice(1)}
          </button>
        );
      })}
    </>
  );
}

function Unit({ segment, onLabel }: { segment: Segment; onLabel: (label: string) => void }): ReactNode {
  if (segment.supported === false) {
    return (
      <span
        className="underline decoration-amber-500 decoration-dotted decoration-2 underline-offset-4"
        title={`Couldn't be matched to your documents: ${segment.reasons.join("; ")}`}
      >
        <WithLabels text={segment.text} onLabel={onLabel} />
        <span className="sr-only"> (not supported by your documents: {segment.reasons.join("; ")})</span>
      </span>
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
    <div className="space-y-3">
      {[...blocks.entries()].map(([index, units]) => {
        const kind = units[0]?.block;
        if (kind === "heading") {
          return (
            <p key={index} className="pt-1 font-semibold text-slate-900">
              <InlineMarkdown>{(units[0]?.text ?? "").replace(/^#+\s*/, "")}</InlineMarkdown>
            </p>
          );
        }
        if (kind === "list") {
          const ordered = /^\s*\d/.test(units[0]?.text ?? "");
          const items = units.map((u, i) => (
            <li key={i} className="pl-1">
              <Unit segment={{ ...u, text: u.text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "") }} onLabel={onLabel} />
            </li>
          ));
          return ordered ? (
            <ol key={index} className="list-decimal space-y-1 pl-6 marker:text-slate-400">
              {items}
            </ol>
          ) : (
            <ul key={index} className="list-disc space-y-1 pl-6 marker:text-slate-400">
              {items}
            </ul>
          );
        }
        if (kind === "table") {
          const [head, ...rows] = units;
          return (
            <div key={index} className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full border-collapse text-left text-sm">
                {head && (
                  <thead className="bg-slate-50">
                    <tr>
                      {cells(head.text).map((c, i) => (
                        <th key={i} scope="col" className="border-b border-slate-200 px-3 py-2 font-medium">
                          <InlineMarkdown>{c}</InlineMarkdown>
                        </th>
                      ))}
                    </tr>
                  </thead>
                )}
                <tbody className="divide-y divide-slate-100">
                  {rows.map((r, i) => (
                    <tr
                      key={i}
                      className={r.supported === false ? "bg-amber-50" : ""}
                      title={r.supported === false ? "Couldn't be matched to your documents" : undefined}
                    >
                      {cells(r.text).map((c, j) => (
                        <td key={j} className="px-3 py-2">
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

function SourcesPanel({
  message,
  highlight,
  open,
  onClose,
}: {
  message: Message | null;
  highlight: string | null;
  open: boolean;
  onClose: () => void;
}): ReactNode {
  const refs = useRef(new Map<string, HTMLLIElement>());
  const [showOthers, setShowOthers] = useState(false);
  const [viewing, setViewing] = useState<Source | null>(null);
  const cited = message?.sources.filter((s) => s.cited) ?? [];
  const others = message?.sources.filter((s) => !s.cited) ?? [];
  const othersVisible = showOthers || cited.length === 0 || others.some((s) => s.label === highlight);

  useEffect(() => {
    if (highlight) refs.current.get(highlight)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [highlight, message?.id, othersVisible]);

  const card = (s: Source): ReactNode => (
    <SourceCard
      key={s.label}
      source={s}
      highlighted={s.label === highlight}
      onView={() => setViewing(s)}
      refCallback={(el) => {
        if (el) refs.current.set(s.label, el);
        else refs.current.delete(s.label);
      }}
    />
  );

  return (
    <>
    <aside
      aria-label="Sources"
      className={`${open ? "fixed inset-y-0 right-0 z-20 flex max-w-md shadow-xl" : "hidden"} min-h-0 w-[26rem] shrink-0 flex-col border-l border-slate-200 bg-white lg:static lg:z-auto lg:flex lg:max-w-none lg:shadow-none`}
    >
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-slate-200 px-4">
        <h2 className="text-sm font-semibold">Sources</h2>
        <button
          type="button"
          onClick={onClose}
          className={`rounded px-2 text-sm text-slate-500 hover:bg-slate-100 lg:hidden ${FOCUS}`}
        >
          Close
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!message || message.sources.length === 0 ? (
          <p className="text-sm text-slate-500">Select an answer to see the passages it was given.</p>
        ) : (
          <>
            {cited.length > 0 && (
              <>
                <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">Cited in the answer</h3>
                <ul className="mb-5 space-y-3">{cited.map(card)}</ul>
              </>
            )}
            {others.length > 0 && (
              <>
                {cited.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setShowOthers(!othersVisible)}
                    aria-expanded={othersVisible}
                    className={`mb-2 flex w-full items-center justify-between text-xs font-medium uppercase tracking-wide text-slate-400 hover:text-slate-600 ${FOCUS}`}
                  >
                    Also searched, not cited ({others.length})<span aria-hidden>{othersVisible ? "−" : "+"}</span>
                  </button>
                ) : (
                  <h3 className="mb-2 text-xs font-medium uppercase tracking-wide text-slate-400">
                    Closest passages found
                  </h3>
                )}
                {othersVisible && <ul className="space-y-3">{others.map(card)}</ul>}
              </>
            )}
          </>
        )}
      </div>
    </aside>
    {viewing && <PageViewer source={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}

function SourceCard({
  source,
  highlighted,
  onView,
  refCallback,
}: {
  source: Source;
  highlighted: boolean;
  onView: () => void;
  refCallback: (el: HTMLLIElement | null) => void;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const long = source.content.length > 500;
  return (
    <li
      ref={refCallback}
      className={`rounded-lg border bg-white text-xs ${highlighted ? "border-indigo-400 ring-2 ring-indigo-100" : "border-slate-200"}`}
    >
      <div className="flex items-start gap-2 border-b border-slate-100 px-3 py-2">
        <span className="mt-0.5 rounded bg-indigo-50 px-1.5 font-semibold text-indigo-700">{source.label.slice(1)}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-slate-800">
            {source.deleted ? <span className="italic text-slate-500">Deleted document</span> : source.documentTitle}
          </p>
          <p className="text-slate-500">
            Version {source.versionNo} · page {source.pageNo} · {source.kind === "table" ? "table" : "text"} · match{" "}
            {source.similarity.toFixed(2)}
          </p>
        </div>
      </div>
      {source.replacedBy !== undefined && !source.deleted && (
        <p className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-slate-600">
          Source replaced by version {source.replacedBy}. This is the text of version {source.versionNo} at the time.
        </p>
      )}
      <div className="px-3 py-2">
        {source.deleted ? (
          <p className="text-slate-500">This document was deleted, so the passage is no longer stored.</p>
        ) : (
          <div className={`relative text-slate-700 ${long && !expanded ? "max-h-40 overflow-hidden" : ""}`}>
            {source.kind === "table" ? (
              <Markdown>{source.content}</Markdown>
            ) : (
              <p className="whitespace-pre-wrap leading-5">{source.content}</p>
            )}
            {long && !expanded && (
              <div aria-hidden className="absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-white" />
            )}
          </div>
        )}
        <div className="mt-1 flex flex-wrap gap-x-4">
          {long && !source.deleted && (
            <button
              type="button"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
              className={`text-indigo-700 hover:underline ${FOCUS}`}
            >
              {expanded ? "Show less" : "Show the whole passage"}
            </button>
          )}
          {!source.deleted && (
            <button
              type="button"
              onClick={onView}
              aria-haspopup="dialog"
              className={`text-indigo-700 hover:underline ${FOCUS}`}
            >
              {source.replacedBy === undefined ? `View page ${source.pageNo}` : "View the page"}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

type PageState =
  | { kind: "loading" }
  | { kind: "ready"; page: PageView }
  | { kind: "gone" }
  | { kind: "error"; message: string };

/**
 * A modal over the page of a cited version. The chunk's position on the page isn't stored,
 * so the cited passage is shown beside the page, not highlighted on it.
 */
function PageViewer({ source, onClose }: { source: Source; onClose: () => void }): ReactNode {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [pageNo, setPageNo] = useState(source.pageNo);
  const [state, setState] = useState<PageState>({ kind: "loading" });
  const [image, setImage] = useState<"loading" | "ready" | "error">("loading");
  // A replaced version's pages were deleted with it, and a deleted document has none.
  const unavailable = source.deleted === true || source.replacedBy !== undefined;

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (unavailable) return;
    let live = true;
    setState({ kind: "loading" });
    setImage("loading");
    getPageView(source.documentId, source.versionNo, pageNo)
      .then((page) => {
        if (live) setState({ kind: "ready", page });
      })
      .catch((err: unknown) => {
        if (!live) return;
        if (err instanceof ApiRequestError && err.status === 404) setState({ kind: "gone" });
        else setState({ kind: "error", message: errorText(err, "Couldn't load the page.") });
      });
    return () => {
      live = false;
    };
  }, [source.documentId, source.versionNo, pageNo, unavailable]);

  const page = state.kind === "ready" ? state.page : null;
  const onCited = pageNo === source.pageNo;
  const navButton = `rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40 ${FOCUS}`;

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current.close();
      }}
      className="m-auto flex h-[min(92dvh,60rem)] w-[min(96vw,72rem)] max-w-none flex-col overflow-hidden rounded-xl bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-900/50 [&:not([open])]:hidden"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-slate-200 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="truncate text-sm font-semibold">
            {source.deleted ? "Deleted document" : source.documentTitle}
          </h2>
          <p className="text-xs text-slate-500">
            Version {source.versionNo} · page {pageNo}
            {page ? ` of ${page.pageCount}` : ""}
            {onCited ? ` · cited as ${source.label}` : ""}
          </p>
        </div>
        {!unavailable && (
          <div className="flex items-center gap-1.5">
            <button type="button" className={navButton} disabled={pageNo <= 1} onClick={() => setPageNo(pageNo - 1)}>
              ‹ Previous
            </button>
            <button
              type="button"
              className={navButton}
              disabled={!page || pageNo >= page.pageCount}
              onClick={() => setPageNo(pageNo + 1)}
            >
              Next ›
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={() => dialog.current?.close()}
          className={`rounded-md px-2.5 py-1 text-sm text-slate-600 hover:bg-slate-100 ${FOCUS}`}
          aria-label="Close page viewer"
        >
          Close <span className="text-xs text-slate-400">Esc</span>
        </button>
      </div>

      {unavailable ? (
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="max-w-md text-center text-sm">
            {source.deleted ? (
              <p className="text-slate-700">This document was deleted, so its pages are no longer stored.</p>
            ) : (
              <>
                <p className="font-medium text-slate-800">Source replaced by version {source.replacedBy}</p>
                <p className="mt-1 text-slate-600">
                  Version {source.versionNo} was replaced, and its pages were removed with it. The passage it was cited
                  for is still in the sources panel, as it was when the answer was written.
                </p>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="min-h-0 flex-1 overflow-auto bg-slate-100 p-4">
            {state.kind === "loading" && <p className="text-sm text-slate-500">Loading the page…</p>}
            {state.kind === "gone" && (
              <p className="text-sm text-slate-700">
                This page is no longer available: the document was deleted or this version was replaced since.
              </p>
            )}
            {state.kind === "error" && (
              <p role="alert" className="text-sm text-red-700">
                {state.message}
              </p>
            )}
            {page?.hasImage && (
              <>
                {image === "loading" && <p className="text-sm text-slate-500">Rendering the page…</p>}
                {image === "error" && (
                  <p role="alert" className="text-sm text-red-700">
                    Couldn&apos;t render this page.
                  </p>
                )}
                <img
                  key={pageNo}
                  src={pageImageUrl(source.documentId, source.versionNo, pageNo)}
                  alt={`Page ${pageNo} of ${page.documentTitle}, version ${page.versionNo}`}
                  onLoad={() => setImage("ready")}
                  onError={() => setImage("error")}
                  className={`mx-auto max-w-full bg-white shadow ${image === "ready" ? "" : "hidden"}`}
                />
              </>
            )}
            {page && !page.hasImage && (
              <div className="mx-auto max-w-3xl rounded bg-white p-6 shadow">
                <p className="mb-3 text-xs text-slate-500">Text files have no page image; this is the page text.</p>
                <div className="text-sm text-slate-800">
                  <Markdown>{page.text ?? ""}</Markdown>
                </div>
              </div>
            )}
          </div>
          <section
            aria-label="Cited passage"
            className="max-h-[40%] shrink-0 overflow-y-auto border-t border-slate-200 p-4 text-xs lg:max-h-none lg:w-80 lg:border-t-0 lg:border-l"
          >
            <h3 className="mb-1 font-medium uppercase tracking-wide text-slate-400">
              {onCited ? `Passage ${source.label} on this page` : "Cited passage"}
            </h3>
            {onCited ? (
              <>
                <p className="mb-2 text-slate-500">
                  Its exact position on the page isn&apos;t stored, so it&apos;s shown here rather than highlighted.
                </p>
                <div className="rounded-md border border-indigo-200 bg-indigo-50/50 p-2 text-slate-800">
                  {source.kind === "table" ? (
                    <Markdown>{source.content}</Markdown>
                  ) : (
                    <p className="whitespace-pre-wrap leading-5">{source.content}</p>
                  )}
                </div>
              </>
            ) : (
              <p className="text-slate-600">
                {source.label} is on page {source.pageNo}.{" "}
                <button type="button" onClick={() => setPageNo(source.pageNo)} className={`text-indigo-700 hover:underline ${FOCUS}`}>
                  Back to page {source.pageNo}
                </button>
              </p>
            )}
          </section>
        </div>
      )}
    </dialog>
  );
}
