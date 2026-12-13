# Privacy, versions and deletion

## Privacy: every query is scoped to its owner

- **One data-access layer.** `apps/api/src/data/` is the only code that queries the database. Every function there takes `userId` as its first argument and filters on it. Routes and services never write SQL.
  - The exceptions are the lookups that *establish* a userId: `createUser` and `findUserByEmail` (sign-up, login) and `findSessionUser` (resolving a session cookie).
  - And the ingestion worker's queue (`data/ingest-queue.ts`): `claimNextVersion` finds the oldest queued version across users and returns its userId, and `requeueInterruptedVersions` resets interrupted versions on startup. Everything the worker does after the claim goes through the userId-scoped functions in `data/versions.ts`.
- **The schema enforces ownership too.** Child tables reference their parent by `(id, user_id)`, so a page, chunk, version or message can't point at a parent owned by another user even if the data layer had a bug.
- **Every table carries `user_id`**, including pages and chunks, so even search queries filter by owner directly.
- **Files are served only through an authenticated route** that checks ownership. There are no public file URLs.
- **The isolation test** signs in as user B and tries to list, read, search, cite, download and delete user A's documents by guessing ids, and to create a chat scoped to one of A's document ids. Every attempt must return 404.
- **Next hardening step**, not built: Postgres row-level security as a second layer under the data layer.

## Versions: a new upload replaces the old one

1. The user picks "Upload new version" on an existing document.
2. The new version is processed fully while the old version stays live and answerable.
3. When the new version is `ready`, one transaction:
   - points `documents.current_version_id` at it
   - deletes the old version's row, which removes its file bytes, pages and chunks by cascade
4. If processing fails, the old version stays current and the user sees the error.

Search joins through `current_version_id`, so only current content can be retrieved. Citations show the version number.

Old chat messages that cited the replaced version keep their text, but their citations show "source replaced by version N". The swap transaction marks them (`replacedBy` on each stored source). An answer being written during the swap is stored after it: `addMessage` locks the cited documents and compares each source's version with the current one, so it gets `replacedBy` too. The quoted passage of the old version stays in the message, as the text that was cited at the time; it isn't searchable. Deleting the document scrubs it like any other snippet.

**How it's built:**
- `POST /api/docs/:id/versions` (multipart `file`, same 25 MB and content checks as a first upload) returns 201 with the document. It returns 404 for an unknown id or another user's document (checked before the file), 409 `version_in_progress` while a newer version is still queued or processing, and 415 for a file that isn't what its name says.
- Version numbers only go up. A new upload removes an earlier failed version that never became current (its error has been shown, and its bytes shouldn't linger), but its number isn't reused.
- The documents page shows the version in use ("Version 1 · … · in use"), a note while a newer one is processed ("Version 2 is being processed. Version 1 still answers questions until it's ready."), and a failed new version's error ending "Version 1 is still in use." "Upload new version" is disabled while a version is processing.

**Deleting while a version is processing.** The worker can be reading or embedding a version when its document is deleted. Every write it makes references the version row. Updates find no row and inserts fail their foreign key, and both are turned into `VersionGoneError`, so the worker stops quietly and moves on. The delete's cascade has already removed everything, so nothing is orphaned. Tests cover delete while queued, while embedding, and while a v2 is processing with v1 current.

### Documents from another embedding model

Vectors from two embedding models can't be compared, even at the same dimension (`text-embedding-3-small` and `gemini-embedding-2` are both 1536 here). So each version records the model its chunks were embedded with (`document_versions.embedding_model`, next to `chunks.embedding_model`), and both vector and keyword search only return chunks whose version and chunk were embedded with the configured model. A document from another model is simply not searched.

- **Documents page:** such a document says "Made with a different embedding model (…), so it isn't searched. Re-process it to use the current one", with a **Re-process** button.
- **Re-process** (`POST /api/docs/:id/reembed`, 202): re-embeds the current version's stored chunks with the configured model in the background. Nothing is re-read or re-parsed and the version number doesn't change. The version stays out of search until every chunk is done, then switches in one update. 404 for another user's document, 409 when it's already on the current model or a re-process is running. A failure keeps it out of search and shows the error with the button again; a restart marks a running one failed (`failInterruptedReembeds`).
- **Questions:** if every ready document in scope is from another model, the answer is a refusal that says to re-process them, not "no documents".
- Deleting or replacing the document during a re-process works as for ingestion: the writes find no rows.

Tests: `embedding-model.int.test.ts` (not searched, nothing mixed, re-process via the API, 404 for another user, failure and restart).

### Page viewer endpoints

`GET /api/docs/:id/versions/:versionNo/pages/:pageNo` returns the page's metadata (title, version, whether it is current, page count; page text only for files without a page image), and `…/image` returns a PDF page rendered to PNG from the stored file bytes. Both go through `data/versions.getVersionPage(userId, …)`, which joins document, version and page on the owner, and only finds **ready** versions. So another user's document, a replaced version (deleted at the swap), a version still processing and a page number past the end all return 404 (`routes/pages.int.test.ts`). The image response is `Cache-Control: private, max-age=300`.

## Deletion: delete means gone

One transaction:
1. Delete the document. The cascade removes all its versions, file bytes, pages, chunks and embeddings.
2. Scrub the stored snippets in `messages.citations` that point to it: each source's text and document title are blanked and it is marked `deleted`. The sources panel shows it as "Deleted document".

The delete runs before the scrub, so it holds the document's row lock. An answer being stored at the same moment takes a key-share lock on the documents it cites (`addMessage`). Either the answer is stored first and the scrub sees it, or the answer sees the document gone and stores its sources already scrubbed. A snippet can't slip in after the scrub.

**API and UI:** `DELETE /api/docs/:id` returns 204, or 404 for an unknown id or another user's document. On the documents page, each document has a Delete button that opens an inline confirmation saying what will be removed and that it can't be undone; Escape or Cancel closes it. An answer whose cited document was deleted shows "Checked against its sources when written; a cited document has since been deleted".

In a chat limited to selected documents, the deleted document drops out of the chat's scope by cascade (`chat_documents`). The thread stays readable with "source deleted" citations; new questions search only the scoped documents that remain, and if none remain the app says so instead of searching. Question and answer text, including the rewritten search query of a follow-up, is the user's conversation and stays; only the citation snippets are document content and are scrubbed.

Because file bytes live in Postgres, there is no file on disk left behind. Postgres frees the space on its normal vacuum.

**What we can't delete:** copies a model provider keeps under its own retention policy. The README says so plainly.

## Deleting a chat

`DELETE /api/chats/:id` (204, or 404 for an unknown id or another user's chat) deletes the chat row. The cascade removes its messages, with their stored citations and checks, and its scope rows (`chat_documents`). Documents are untouched. If an answer is still being written when the chat goes, storing it fails the foreign key, which becomes `ChatGoneError`: the stream just ends, and nothing is stored or logged as an error. In the chat list, each chat has a delete control (on hover or focus, always shown for the open chat) with an inline "Delete this chat and all its messages? This can't be undone." confirmation.

## Accounts

Deleting the account removes the user row, and everything above cascades from it.

- Passwords are hashed with argon2id. Login answers "email or password is incorrect" for both an unknown email and a wrong password, and verifies against a dummy hash for unknown emails so the timing matches.
- The session cookie (`sid`) is a random 32-byte token, signed with `SESSION_SECRET`, `httpOnly`, `sameSite=lax`, `secure` in production. The database stores only its SHA-256, so a database leak doesn't hand out live sessions. Logout deletes the session row.
- Not built: rate limiting on login, email verification, password reset.
