"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { MAX_UPLOAD_MB, type DocumentSummary, type PageList, type PageSummary, type PublicUser } from "@app/shared";
import { ApiRequestError, deleteDocument, getDocumentPages, uploadVersion, getMe, listDocuments, logOut, uploadDocument } from "@/lib/api";

type State = { kind: "loading" } | { kind: "ready"; user: PublicUser } | { kind: "error"; message: string };

const POLL_MS = 2000;
const ACCEPT = ".pdf,.txt,.md,application/pdf,text/plain,text/markdown";

function isActive(doc: DocumentSummary): boolean {
  const status = doc.latest?.status;
  return status === "queued" || status === "processing";
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiRequestError ? err.message : fallback;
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

  async function onLogout(): Promise<void> {
    try {
      await logOut();
    } finally {
      router.replace("/login/");
    }
  }

  if (state.kind === "loading") return <p className="p-6 text-sm text-slate-500">Loading…</p>;
  if (state.kind === "error")
    return (
      <p role="alert" className="p-6 text-sm text-red-700">
        {state.message}
      </p>
    );

  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <span className="font-semibold">Document research</span>
        <nav aria-label="Main" className="flex items-center gap-4 text-sm">
          <Link href="/chat/" className="text-blue-700 underline focus-visible:outline-2 focus-visible:outline-blue-700">
            Chat
          </Link>
          <span className="text-slate-600">{state.user.email}</span>
          <button
            type="button"
            onClick={() => {
              void onLogout();
            }}
            className="rounded-md border border-slate-300 px-3 py-1.5 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700"
          >
            Sign out
          </button>
        </nav>
      </header>
      <main className="mx-auto max-w-3xl space-y-8 px-6 py-10">
        <h1 className="text-xl font-semibold">Your documents</h1>
        <UploadForm onUploaded={refresh} />
        <section aria-labelledby="doc-list-heading">
          <h2 id="doc-list-heading" className="mb-3 text-base font-semibold">
            Uploaded
          </h2>
          {listError && (
            <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {listError}
            </p>
          )}
          {docs === null ? (
            <p className="text-sm text-slate-500">Loading…</p>
          ) : docs.length === 0 ? (
            <p className="text-sm text-slate-600">No documents yet. Upload one above.</p>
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
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!file) {
      setError("Choose a file to upload.");
      return;
    }
    // The server enforces the cap too; checking here saves sending a file that will be refused.
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setError(`This file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files can be at most ${MAX_UPLOAD_MB} MB.`);
      return;
    }
    setBusy(true);
    try {
      const doc = await uploadDocument(file);
      setNotice(`Uploaded "${doc.title}". Processing has started.`);
      setFile(null);
      if (input.current) input.current.value = "";
      await onUploaded();
    } catch (err: unknown) {
      setError(errorText(err, "Upload failed. Please try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm">
      <h2 id={`${id}-heading`} className="mb-3 text-base font-semibold">
        Upload a document
      </h2>
      <form
        onSubmit={(e) => {
          void onSubmit(e);
        }}
        className="space-y-3"
      >
        <div>
          <label htmlFor={`${id}-file`} className="mb-1 block text-sm font-medium">
            File
          </label>
          <input
            ref={input}
            id={`${id}-file`}
            type="file"
            accept={ACCEPT}
            aria-describedby={`${id}-hint`}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              setError(null);
              setNotice(null);
            }}
            className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-slate-100 file:px-3 file:py-1.5 file:text-sm file:font-medium hover:file:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-700"
          />
          <p id={`${id}-hint`} className="mt-1 text-xs text-slate-500">
            PDF, .txt or .md, up to {MAX_UPLOAD_MB} MB.
          </p>
        </div>
        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="rounded-md bg-green-50 px-3 py-2 text-sm text-green-800">
            {notice}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 disabled:opacity-60"
        >
          {busy ? "Uploading…" : "Upload"}
        </button>
      </form>
    </section>
  );
}

const STATUS_STYLE: Record<string, string> = {
  queued: "bg-slate-100 text-slate-700",
  processing: "bg-blue-50 text-blue-800",
  ready: "bg-green-50 text-green-800",
  failed: "bg-red-50 text-red-800",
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

function DocumentRow({ doc, onChanged }: { doc: DocumentSummary; onChanged: () => Promise<void> }): ReactNode {
  const v = doc.latest;
  const cur = doc.current;
  // A newer version than the one in use: queued, processing or failed.
  const pendingNew = v !== null && cur !== null && v.id !== cur.id ? v : null;
  const busy = v?.status === "queued" || v?.status === "processing";
  const fileInput = useRef<HTMLInputElement>(null);
  const [versionBusy, setVersionBusy] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);

  async function onNewVersion(file: File | undefined): Promise<void> {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setVersionError(null);
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      setVersionError(`This file is ${(file.size / 1024 / 1024).toFixed(1)} MB. Files can be at most ${MAX_UPLOAD_MB} MB.`);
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
  const confirmId = useId();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
  }, [confirming]);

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
  const status = v?.status ?? "queued";
  const progress = progressLabel(doc);
  const pct = v?.pageCount ? Math.round((v.pagesDone / v.pageCount) * 100) : 0;
  return (
    <li className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="font-medium">{doc.title}</h3>
          <p className="text-xs text-slate-500">
            {(() => {
              const shown = cur ?? v;
              if (!shown) return "No version";
              const pages = shown.pageCount ? ` · ${shown.pageCount} ${shown.pageCount === 1 ? "page" : "pages"}` : "";
              return `Version ${shown.versionNo} · ${shown.fileName}${pages}${cur ? " · in use" : ""}`;
            })()}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[status] ?? ""}`}>
            {pendingNew ? `v${pendingNew.versionNo} ${status}` : status}
          </span>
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
          {cur && !confirming && (
            <button
              type="button"
              disabled={busy || versionBusy}
              title={busy ? "Wait until the version being processed is finished" : undefined}
              onClick={() => fileInput.current?.click()}
              aria-label={`Upload a new version of ${doc.title}`}
              className="rounded-md px-2 py-1 text-xs text-slate-600 hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              {versionBusy ? "Uploading…" : "Upload new version"}
            </button>
          )}
          {!confirming && (
            <button
              type="button"
              onClick={() => setConfirming(true)}
              aria-label={`Delete ${doc.title}`}
              className="rounded-md px-2 py-1 text-xs text-slate-500 hover:bg-red-50 hover:text-red-700 focus-visible:outline-2 focus-visible:outline-red-600"
            >
              Delete
            </button>
          )}
        </div>
      </div>
      {confirming && (
        <div
          role="alertdialog"
          aria-labelledby={`${confirmId}-t`}
          aria-describedby={`${confirmId}-d`}
          className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-3 text-sm"
          onKeyDown={(e) => {
            if (e.key === "Escape" && !deleting) setConfirming(false);
          }}
        >
          <p id={`${confirmId}-t`} className="font-medium text-red-900">
            Delete “{doc.title}” permanently?
          </p>
          <p id={`${confirmId}-d`} className="mt-0.5 text-red-800">
            This removes the file, every version, its pages and search data, and the passages quoted from it in your
            chats. Chats keep your questions and answers, with its sources shown as deleted. This can&apos;t be undone.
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
            <button
              type="button"
              ref={cancelRef}
              disabled={deleting}
              onClick={() => setConfirming(false)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
      {versionError && (
        <p role="alert" className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {versionError}
        </p>
      )}
      {pendingNew && cur && pendingNew.status !== "failed" && (
        <p className="mt-3 rounded-md bg-blue-50 px-3 py-2 text-sm text-blue-900">
          Version {pendingNew.versionNo} ({pendingNew.fileName}) is being processed. Version {cur.versionNo} still answers
          questions until it&apos;s ready.
        </p>
      )}
      {progress && (
        <div className="mt-3">
          <p className="mb-1 text-xs text-slate-600">{progress}</p>
          {v?.status === "processing" && v.stage === "reading" && v.pageCount !== null && (
            <div
              role="progressbar"
              aria-label={`Processing ${doc.title}`}
              aria-valuemin={0}
              aria-valuemax={v.pageCount}
              aria-valuenow={v.pagesDone}
              className="h-1.5 overflow-hidden rounded-full bg-slate-100"
            >
              <div className="h-full bg-blue-600 transition-[width]" style={{ width: `${pct}%` }} />
            </div>
          )}
        </div>
      )}
      {v?.status === "failed" && (
        <p className="mt-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {pendingNew && cur ? `Version ${v.versionNo} failed: ` : ""}
          {v.error ?? "Processing failed."}
          {pendingNew && cur ? ` Version ${cur.versionNo} is still in use.` : ""}
        </p>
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
    <details className="mt-3 text-sm" onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary className="cursor-pointer text-slate-700 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-700">
        Page details
      </summary>
      <div className="mt-2">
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
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500">
                <tr>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Page
                  </th>
                  <th scope="col" className="py-1 pr-3 font-medium">
                    Layout confidence
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Vision model
                  </th>
                </tr>
              </thead>
              <tbody>
                {notable.map((p) => (
                  <tr key={p.pageNo} className="border-t border-slate-100">
                    <td className="py-1 pr-3">{p.pageNo}</td>
                    <td className="py-1 pr-3">{p.tableConfidence === null ? "–" : p.tableConfidence.toFixed(2)}</td>
                    <td className="py-1">{p.layer2 ? LAYER2_TEXT[p.layer2] : "Not needed"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </details>
  );
}
