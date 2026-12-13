import { getPool, withTransaction } from "../db/pool";

/**
 * Documents. The pattern for all of data/: userId is the first argument and every query
 * filters on it, so another user's id simply finds nothing (and the route answers 404).
 */
export interface DocumentSummary {
  id: string;
  title: string;
  currentVersionId: string | null;
  createdAt: Date;
}

export async function createDocument(userId: string, title: string): Promise<DocumentSummary> {
  const { rows } = await getPool().query<DocumentSummary>(
    `INSERT INTO documents (user_id, title) VALUES ($1, $2)
     RETURNING id, title, current_version_id AS "currentVersionId", created_at AS "createdAt"`,
    [userId, title],
  );
  const row = rows[0];
  if (!row) throw new Error("insert returned no row");
  return row;
}

export async function listDocuments(userId: string): Promise<DocumentSummary[]> {
  const { rows } = await getPool().query<DocumentSummary>(
    `SELECT id, title, current_version_id AS "currentVersionId", created_at AS "createdAt"
       FROM documents WHERE user_id = $1 ORDER BY created_at DESC`,
    [userId],
  );
  return rows;
}

export async function getDocument(userId: string, documentId: string): Promise<DocumentSummary | undefined> {
  const { rows } = await getPool().query<DocumentSummary>(
    `SELECT id, title, current_version_id AS "currentVersionId", created_at AS "createdAt"
       FROM documents WHERE user_id = $1 AND id = $2`,
    [userId, documentId],
  );
  return rows[0];
}

/** Returns false when there is no such document for this user. */
/**
 * Delete means gone (docs/data-lifecycle.md), in one transaction:
 * 1. Delete the document. The cascade removes its versions (with the file bytes), pages,
 *    chunks and embeddings, and its rows in chat scopes (chat_documents).
 * 2. Scrub what chat history quoted from it: each stored source's text and title are
 *    blanked and it is marked deleted. Questions and answers are the user's conversation
 *    and stay.
 * The delete runs first: it locks the row, so an answer being stored at the same moment
 * (addMessage takes a key-share lock on the documents it cites) either finishes before
 * the scrub, which then sees it, or sees the document gone and stores no snippet.
 */
export async function deleteDocument(userId: string, documentId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const { rowCount } = await client.query("DELETE FROM documents WHERE user_id = $1 AND id = $2", [
      userId,
      documentId,
    ]);
    if ((rowCount ?? 0) === 0) return false;
    await client.query(
      `UPDATE messages m
          SET citations = (
            SELECT jsonb_agg(
                     CASE WHEN e->>'documentId' = $2
                          THEN e || '{"content": "", "documentTitle": "", "deleted": true}'::jsonb
                          ELSE e END
                     ORDER BY ord)
              FROM jsonb_array_elements(m.citations) WITH ORDINALITY AS t(e, ord))
        WHERE m.user_id = $1
          AND m.citations @> jsonb_build_array(jsonb_build_object('documentId', $2::text))`,
      [userId, documentId],
    );
    return true;
  });
}
