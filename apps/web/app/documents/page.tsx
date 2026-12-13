"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { MAX_UPLOAD_MB, type DocumentSummary, type PageList, type PageSummary, type PublicUser } from "@app/shared";
import { AppHeader, FOCUS } from "@/components/AppHeader";
import {
  ApiRequestError,
  deleteDocument,
  getDocumentPages,
  getMe,
  listDocuments,
  reembedDocument,
  uploadDocument,
  uploadVersion,
} from "@/lib/api";

type State = { kind: "loading" } | { kind: "ready"; user: PublicUser } | { kind: "error"; message: string };

const POLL_MS = 2000;
const ACCEPT = ".pdf,.txt,.md,application/pdf,text/plain,text/markdown";

function isActive(doc: DocumentSummary): boolean {
  const status = doc.latest?.status;
  return status === "queued" || status === "processing" || doc.current?.reembedStatus === "running";
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiRequestError ? err.message : fallback;
}

/** The server enforces the cap too; checking here saves sending a file that will be refused. */
function tooBig(file: File): string | null {
  return file.size > MAX_UPLOAD_MB * 1024 * 1024
    ? `This file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files can be at most ${MAX_UPLOAD_MB} MB.`
    : null;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export default function DocumentsPage(): ReactNode {
  const router = useRouter();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);

  useEffect(() => {
    getMe()
      .then((user) => {
        if (user) setState({ kind: "ready", user });
        else router.replace("/login/");
      })
      .catch(() => setState({ kind: "error", message: "Couldn't load your account. Please refresh." }));
  }, [router]);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setDocs(await listDocuments());
      setListError(null);
    } catch (err: unknown) {
      if (err instanceof ApiRequestError && err.status === 401) {
        router.replace("/login/");
        return;
      }
      setListError(errorText(err, "Couldn't load your documents."));
    }
  }, [router]);

  useEffect(() => {
    if (state.kind === "ready") void refresh();
  }, [state.kind, refresh]);

  // Poll only while something is queued or processing.
  const anyActive = docs?.some(isActive) ?? false;
  useEffect(() => {
    if (!anyActive) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [anyActive, refresh]);

  if (state.kind === "loading") return <p className="p-6 text-sm text-slate-500">Loading…</p>;
  if (state.kind === "error")
    return (
      <p role="alert" className="p-6 text-sm text-red-700">
        {state.message}
      </p>
    );

  const ready = docs?.filter((d) => d.currentVersionId !== null).length ?? 0;

  return (
    <div className="flex min-h-dvh flex-col bg-slate-50">
      <AppHeader email={state.user.email} page="documents" />
      <main className="mx-auto w-full max-w-4xl space-y-8 px-5 py-10">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Your documents</h1>
            <p className="mt-1 text-sm text-slate-600">
              Only you can see these. Answers in chat come from the version in use of each document.
            </p>
          </div>
          {ready > 0 && (
            <Link
              href="/chat/"
              className={`rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-indigo-700 ${FOCUS}`}
            >
              Ask a question
            </Link>
          )}
        </div>

        <UploadForm onUploaded={refresh} />

        <section aria-labelledby="doc-list-heading">
          <h2 id="doc-list-heading" className="mb-3 flex items-baseline gap-2 text-sm font-semibold text-slate-800">
            Uploaded
            {docs && docs.length > 0 && <span className="font-normal text-slate-500">{docs.length}</span>}
          </h2>
          {listError && (
            <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {listError}
            </p>
          )}
          {docs === null ? (
            <p className="text-sm text-slate-500">Loading…</p>
          ) : docs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
              <p className="font-medium text-slate-800">No documents yet</p>
              <p className="mt-1 text-sm text-slate-500">Upload a PDF, text or Markdown file above to get started.</p>
            </div>
          ) : (
            <ul className="space-y-3">
              {docs.map((doc) => (
                <DocumentRow key={doc.id} doc={doc} onChanged={refresh} />
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}

function UploadForm({ onUploaded }: { onUploaded: () => Promise<void> }): ReactNode {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function upload(file: File | undefined): Promise<void> {
    if (input.current) input.current.value = "";
    if (!file) return;
    setError(null);
    setNotice(null);
    const big = tooBig(file);
    if (big) {
      setError(big);
      return;
    }
    setBusy(true);
    try {
      const doc = await uploadDocument(file);
      setNotice(`Uploaded “${doc.title}”. Processing has started.`);
      await onUploaded();
    } catch (err: unknown) {
      setError(errorText(err, "Upload failed. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  function onDrop(e: DragEvent<HTMLLabelElement>): void {
    e.preventDefault();
    setDragging(false);
    if (!busy) void upload(e.dataTransfer.files[0]);
  }

  return (
    <section aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`} className="sr-only">
        Upload a document
      </h2>
      <label
        htmlFor={`${id}-file`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-indigo-600 ${dragging ? "border-indigo-500 bg-indigo-50" : "border-slate-300 bg-white hover:border-indigo-400 hover:bg-slate-50"} ${busy ? "pointer-events-none opacity-70" : ""}`}
      >
        <span aria-hidden className="grid size-10 place-items-center rounded-full bg-indigo-50 text-indigo-600">
          <svg viewBox="0 0 20 20" className="size-5" fill="currentColor">
            <path d="M10 3a.75.75 0 0 1 .53.22l3.5 3.5a.75.75 0 0 1-1.06 1.06l-2.22-2.22v7.69a.75.75 0 0 1-1.5 0V5.56L7.03 7.78a.75.75 0 0 1-1.06-1.06l3.5-3.5A.75.75 0 0 1 10 3ZM3.75 13a.75.75 0 0 1 .75.75v1.5c0 .14.11.25.25.25h10.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 15.25 17H4.75A1.75 1.75 0 0 1 3 15.25v-1.5a.75.75 0 0 1 .75-.75Z" />
          </svg>
        </span>
        <span className="text-sm font-medium text-slate-800">
          {busy ? (
            "Uploading…"
          ) : (
            <>
              <span className="text-indigo-700">Choose a file</span> or drag it here
            </>
          )}
        </span>
        <span id={`${id}-hint`} className="text-xs text-slate-500">
          PDF, .txt or .md, up to {MAX_UPLOAD_MB} MB
        </span>
        <input
          ref={input}
          id={`${id}-file`}
          type="file"
          accept={ACCEPT}
          disabled={busy}
          aria-describedby={`${id}-hint`}
          onChange={(e) => {
            void upload(e.target.files?.[0]);
          }}
          className="sr-only"
        />
      </label>
      {error && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="mt-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {notice}
        </p>
      )}
    </section>
  );
}

const STATUS: Record<string, { label: string; style: string }> = {
  queued: { label: "Queued", style: "bg-slate-100 text-slate-700" },
  processing: { label: "Processing", style: "bg-indigo-50 text-indigo-800" },
  ready: { label: "Ready", style: "bg-emerald-50 text-emerald-800" },
  failed: { label: "Failed", style: "bg-red-50 text-red-800" },
};

function progressLabel(doc: DocumentSummary): string | null {
  const v = doc.latest;
  if (!v) return null;
  if (v.status === "queued") return "Waiting to start";
  if (v.status !== "processing") return null;
  if (v.stage === "embedding") return "Indexing for search";
  if (v.pageCount === null) return "Opening the file";
  return `Reading pages: ${v.pagesDone} of ${v.pageCount}`;
}

const ACTION = `rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS}`;

function DocumentRow({ doc, onChanged }: { doc: DocumentSummary; onChanged: () => Promise<void> }): ReactNode {
  const v = doc.latest;
  const cur = doc.current;
  // A newer version than the one in use: queued, processing or failed.
  const pendingNew = v !== null && cur !== null && v.id !== cur.id ? v : null;
  const busy = v?.status === "queued" || v?.status === "processing";
  const fileInput = useRef<HTMLInputElement>(null);
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const confirmId = useId();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const [reembedBusy, setReembedBusy] = useState(false);
  const [reembedError, setReembedError] = useState<string | null>(null);
  const reembedding = cur?.reembedStatus === "running";

  async function onReembed(): Promise<void> {
    setReembedBusy(true);
    setReembedError(null);
    try {
      await reembedDocument(doc.id);
      await onChanged();
    } catch (err: unknown) {
      setReembedError(errorText(err, "Couldn't start re-processing. Please try again."));
    } finally {
      setReembedBusy(false);
    }
  }

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

  async function onNewVersion(file: File | undefined): Promise<void> {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setVersionError(null);
    const big = tooBig(file);
    if (big) {
      setVersionError(big);
      return;
    }
    setVersionBusy(true);
    try {
      await uploadVersion(doc.id, file);
      await onChanged();
    } catch (err: unknown) {
      setVersionError(errorText(err, "Couldn't upload the new version. Please try again."));
    } finally {
      setVersionBusy(false);
    }
  }

  async function onDelete(): Promise<void> {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteDocument(doc.id);
      await onChanged();
    } catch (err: unknown) {
      setDeleteError(errorText(err, "Couldn't delete the document. Please try again."));
      setDeleting(false);
    }
  }

  const status = STATUS[v?.status ?? "queued"] ?? { label: "Queued", style: "" };
  const progress = progressLabel(doc);
  const pct = v?.pageCount ? Math.round((v.pagesDone / v.pageCount) * 100) : 0;
  const shown = cur ?? v;

  return (
    <li className="rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-start gap-4 p-4">
        <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-lg bg-slate-100 text-slate-500">
          <svg viewBox="0 0 20 20" className="size-5" fill="currentColor">
            <path d="M4.5 2A1.5 1.5 0 0 0 3 3.5v13A1.5 1.5 0 0 0 4.5 18h11a1.5 1.5 0 0 0 1.5-1.5V7.62a1.5 1.5 0 0 0-.44-1.06l-4.12-4.12A1.5 1.5 0 0 0 11.38 2H4.5Zm2.25 8.5a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-6.5Zm0 3a.75.75 0 0 0 0 1.5h6.5a.75.75 0 0 0 0-1.5h-6.5Z" />
          </svg>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-medium text-slate-900">{doc.title}</h3>
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${status.style}`}>
              {pendingNew ? `Version ${pendingNew.versionNo}: ${status.label.toLowerCase()}` : status.label}
            </span>
          </div>
          <p className="mt-0.5 truncate text-xs text-slate-500">
            {shown
              ? [
                  `Version ${shown.versionNo}${cur ? " in use" : ""}`,
                  shown.fileName,
                  shown.pageCount ? `${shown.pageCount} ${shown.pageCount === 1 ? "page" : "pages"}` : null,
                  formatSize(shown.byteSize),
                ]
                  .filter(Boolean)
                  .join(" · ")
              : "No version"}
          </p>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          className="hidden"
          tabIndex={-1}
          aria-hidden
          onChange={(e) => {
            void onNewVersion(e.target.files?.[0]);
          }}
        />
        {!confirming && (
          <div className="flex flex-wrap items-center gap-2">
            {cur && (
              <Link href={`/chat/?doc=${doc.id}`} className={ACTION} aria-label={`Ask about ${doc.title}`}>
                Ask about this
              </Link>
            )}
            {cur && (
              <button
                type="button"
                disabled={busy || versionBusy}
                title={busy ? "Wait until the version being processed is finished" : undefined}
                onClick={() => fileInput.current?.click()}
                aria-label={`Upload a new version of ${doc.title}`}
                className={ACTION}
              >
                {versionBusy ? "Uploading…" : "New version"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={`Delete ${doc.title}`}
              className={`rounded-md px-2.5 py-1 text-xs text-slate-500 hover:bg-red-50 hover:text-red-700 ${FOCUS}`}
            >
              Delete
            </button>
          </div>
        )}
      </div>

      {(confirming || versionError || (pendingNew && cur) || progress || v?.status === "failed" || doc.needsReembed) && (
        <div className="space-y-3 border-t border-slate-100 px-4 py-3">
          {confirming && (
            <div
              role="alertdialog"
              aria-labelledby={`${confirmId}-t`}
              aria-describedby={`${confirmId}-d`}
              className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm"
              onKeyDown={(e) => {
                if (e.key === "Escape" && !deleting) setConfirming(false);
              }}
            >
              <p id={`${confirmId}-t`} className="font-medium text-red-900">
                Delete “{doc.title}” permanently?
              </p>
              <p id={`${confirmId}-d`} className="mt-0.5 text-red-800">
                This removes the file, every version, its pages and search data, and the passages quoted from it in your
                chats. Chats keep your questions and answers, with its sources shown as deleted. This can&apos;t be
                undone.
              </p>
              {deleteError && (
                <p role="alert" className="mt-2 text-red-700">
                  {deleteError}
                </p>
              )}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    void onDelete();
                  }}
                  className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                >
                  {deleting ? "Deleting…" : "Delete permanently"}
                </button>
                <button type="button" ref={cancelRef} disabled={deleting} onClick={() => setConfirming(false)} className={ACTION}>
                  Cancel
                </button>
              </div>
            </div>
          )}
          {doc.needsReembed && (
            <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
              {reembedding ? (
                <p role="status">Re-processing for search with the current embedding model…</p>
              ) : (
                <>
                  <p>
                    Made with a different embedding model ({cur?.embeddingModel}), so it isn&apos;t searched. Re-process it
                    to use the current one. Its pages aren&apos;t read again; only the search index is rebuilt.
                  </p>
                  {cur?.reembedStatus === "failed" && cur.reembedError && (
                    <p role="alert" className="mt-1 text-red-700">
                      Last attempt failed: {cur.reembedError}
                    </p>
                  )}
                  {reembedError && (
                    <p role="alert" className="mt-1 text-red-700">
                      {reembedError}
                    </p>
                  )}
                  <button
                    type="button"
                    disabled={reembedBusy}
                    onClick={() => {
                      void onReembed();
                    }}
                    className={`mt-2 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-60 ${FOCUS}`}
                  >
                    {reembedBusy ? "Starting…" : "Re-process"}
                  </button>
                </>
              )}
            </div>
          )}
          {versionError && (
            <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {versionError}
            </p>
          )}
          {pendingNew && cur && pendingNew.status !== "failed" && (
            <p className="rounded-md bg-indigo-50 px-3 py-2 text-sm text-indigo-900">
              Version {pendingNew.versionNo} ({pendingNew.fileName}) is being processed. Version {cur.versionNo} still
              answers questions until it&apos;s ready.
            </p>
          )}
          {progress && (
            <div>
              <p className="mb-1 text-xs text-slate-600" role="status">
                {progress}
              </p>
              {v?.status === "processing" && v.stage === "reading" && v.pageCount !== null && (
                <div
                  role="progressbar"
                  aria-label={`Processing ${doc.title}`}
                  aria-valuemin={0}
                  aria-valuemax={v.pageCount}
                  aria-valuenow={v.pagesDone}
                  className="h-1.5 overflow-hidden rounded-full bg-slate-100"
                >
                  <div className="h-full bg-indigo-600 transition-[width]" style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
          )}
          {v?.status === "failed" && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {pendingNew && cur ? `Version ${v.versionNo} failed: ` : ""}
              {v.error ?? "Processing failed."}
              {pendingNew && cur ? ` Version ${cur.versionNo} is still in use.` : ""}
            </p>
          )}
        </div>
      )}

      {v && (v.status === "ready" || v.status === "failed") && v.pagesDone > 0 && <PageDetails documentId={doc.id} />}
    </li>
  );
}

const LAYER2_TEXT: Record<NonNullable<PageSummary["layer2"]>, string> = {
  accepted: "Table read by the vision model; passed the number check",
  rejected: "Table may be imperfect: the vision transcription failed the number check",
  unavailable: "Table may be imperfect: the vision model was unavailable",
  scan: "Scanned page, transcribed by the vision model",
  unreadable: "Scanned page that couldn't be read",
};

/** Loads page outcomes when opened. Lists only pages with a table or a vision step. */
function PageDetails({ documentId }: { documentId: string }): ReactNode {
  const [data, setData] = useState<PageList | null>(null);
  const [error, setError] = useState<string | null>(null);

  function onToggle(open: boolean): void {
    if (!open || data) return;
    getDocumentPages(documentId)
      .then(setData)
      .catch((err: unknown) => setError(errorText(err, "Couldn't load page details.")));
  }

  const notable = data?.pages.filter((p) => p.tableConfidence !== null || p.layer2 !== null) ?? [];
  const visionPages = notable.filter((p) => p.layer2 !== null).length;

  return (
    <details className="group border-t border-slate-100 text-sm" onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary
        className={`flex cursor-pointer list-none items-center gap-1.5 px-4 py-2 text-xs text-slate-500 hover:text-slate-800 ${FOCUS}`}
      >
        <span aria-hidden className="transition-transform group-open:rotate-90">
          ›
        </span>
        Page details
      </summary>
      <div className="px-4 pb-3">
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        {!data && !error && <p className="text-slate-500">Loading…</p>}
        {data && notable.length === 0 && <p className="text-slate-600">No tables found; plain text only.</p>}
        {data && notable.length > 0 && (
          <>
            <p className="mb-2 text-slate-600">
              {notable.length} {notable.length === 1 ? "page has" : "pages have"} tables; {visionPages} went to the
              vision model.
            </p>
            <div className="overflow-hidden rounded-lg border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-500">
                  <tr>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Page
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Layout confidence
                    </th>
                    <th scope="col" className="px-3 py-1.5 font-medium">
                      Vision model
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {notable.map((p) => (
                    <tr key={p.pageNo}>
                      <td className="px-3 py-1.5">{p.pageNo}</td>
                      <td className="px-3 py-1.5">{p.tableConfidence === null ? "–" : p.tableConfidence.toFixed(2)}</td>
                      <td className="px-3 py-1.5">{p.layer2 ? LAYER2_TEXT[p.layer2] : "Not needed"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </details>
  );
}
