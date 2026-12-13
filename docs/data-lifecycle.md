# Privacy, versions and deletion

## Privacy: every query is scoped to its owner

- **One data-access layer.** `apps/api/src/data/` is the only code that queries the database. Every function there takes `userId` as its first argument and filters on it. Routes and services never write SQL.
- **Every table carries `user_id`**, including pages and chunks, so even search queries filter by owner directly.
- **Files are served only through an authenticated route** that checks ownership. There are no public file URLs.
- **The isolation test** signs in as user B and tries to list, read, search, cite, download and delete user A's documents by guessing ids. Every attempt must return 404.
- **Next hardening step**, not built: Postgres row-level security as a second layer under the data layer.

## Versions: a new upload replaces the old one

1. The user picks "Upload new version" on an existing document.
2. The new version is processed fully while the old version stays live and answerable.
3. When the new version is `ready`, one transaction:
   - points `documents.current_version_id` at it
   - deletes the old version's row, which removes its file bytes, pages and chunks by cascade
4. If processing fails, the old version stays current and the user sees the error.

Search joins through `current_version_id`, so only current content can be retrieved. Citations show the version number.

Old chat messages that cited the replaced version keep their text, but their citations show "source replaced by version N".

## Deletion: delete means gone

One transaction:
1. Delete the document. The cascade removes all its versions, file bytes, pages, chunks and embeddings.
2. Scrub the stored snippets in `messages.citations` that point to it. They show as "source deleted".

Because file bytes live in Postgres, there is no file on disk left behind. Postgres frees the space on its normal vacuum.

**What we can't delete:** copies a model provider keeps under its own retention policy. The README says so plainly.

## Accounts

Deleting the account removes the user row, and everything above cascades from it.
