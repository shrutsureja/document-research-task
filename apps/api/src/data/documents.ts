import { getPool } from "../db/pool";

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
export async function deleteDocument(userId: string, documentId: string): Promise<boolean> {
  const { rowCount } = await getPool().query("DELETE FROM documents WHERE user_id = $1 AND id = $2", [
    userId,
    documentId,
  ]);
  return (rowCount ?? 0) > 0;
}
