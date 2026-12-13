import { getPool, withTransaction } from "../db/pool";

/**
 * The ingestion worker's queue. These are the documented exceptions to "userId first"
 * (docs/data-lifecycle.md): the worker has no user, so it finds work across users and
 * then does everything else through the userId-scoped functions in versions.ts.
 */
export interface IngestJob {
  userId: string;
  versionId: string;
}

/** Claims the oldest queued version and marks it processing. SKIP LOCKED keeps claims exclusive. */
export async function claimNextVersion(): Promise<IngestJob | undefined> {
  const { rows } = await getPool().query<IngestJob>(
    `UPDATE document_versions SET status = 'processing', stage = 'reading', updated_at = now()
      WHERE id = (SELECT id FROM document_versions WHERE status = 'queued'
                   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING user_id AS "userId", id AS "versionId"`,
  );
  return rows[0];
}

/**
 * Startup recovery: a version left 'processing' was interrupted by a restart (one app
 * instance, so nothing else is working on it). Its partial pages and chunks are removed
 * and it goes back to the queue. Returns how many were requeued.
 */
export async function requeueInterruptedVersions(): Promise<number> {
  return withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `UPDATE document_versions
          SET status = 'queued', stage = NULL, pages_done = 0, page_count = NULL, updated_at = now()
        WHERE status = 'processing' RETURNING id`,
    );
    const ids = rows.map((r) => r.id);
    if (ids.length > 0) {
      await client.query("DELETE FROM chunks WHERE version_id = ANY($1::uuid[])", [ids]);
      await client.query("DELETE FROM pages WHERE version_id = ANY($1::uuid[])", [ids]);
    }
    return ids.length;
  });
}

/**
 * Startup recovery for re-embeds (one app instance assumed): a job that was running when
 * the app stopped is marked failed, so the user can start it again.
 */
export async function failInterruptedReembeds(): Promise<number> {
  const { rowCount } = await getPool().query(
    `UPDATE document_versions SET reembed_status = 'failed',
            reembed_error = 'Interrupted by a restart. Re-process it again.', updated_at = now()
      WHERE reembed_status = 'running'`,
  );
  return rowCount ?? 0;
}
