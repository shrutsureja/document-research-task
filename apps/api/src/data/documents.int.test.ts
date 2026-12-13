import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closePool } from "../db/pool";
import { truncateAll, useTestPool } from "../../test/db";
import { createDocument, deleteDocument, getDocument, listDocuments } from "./documents";
import { createUser } from "./users";

beforeAll(() => {
  useTestPool();
});
afterAll(async () => {
  await closePool();
});
beforeEach(async () => {
  await truncateAll();
});

describe("data layer owner scoping (documents)", () => {
  it("user B can't list, read or delete user A's documents", async () => {
    const a = await createUser("a@example.com", "x");
    const b = await createUser("b@example.com", "x");
    const doc = await createDocument(a.id, "A's report");

    expect(await listDocuments(b.id)).toEqual([]);
    expect(await getDocument(b.id, doc.id)).toBeUndefined();
    expect(await deleteDocument(b.id, doc.id)).toBe(false);

    expect((await listDocuments(a.id)).map((d) => d.id)).toEqual([doc.id]);
    expect(await getDocument(a.id, doc.id)).toMatchObject({ id: doc.id, title: "A's report" });
  });

  it("a child row can't point at another user's parent", async () => {
    const a = await createUser("a@example.com", "x");
    const b = await createUser("b@example.com", "x");
    const doc = await createDocument(a.id, "A's report");
    await expect(
      useTestPool().query(
        `INSERT INTO document_versions (document_id, user_id, version_no, file_name, mime_type, byte_size, sha256, file_bytes)
         VALUES ($1, $2, 1, 'f.pdf', 'application/pdf', 1, '\\x00', '\\x00')`,
        [doc.id, b.id],
      ),
    ).rejects.toThrow(/foreign key/);
  });

  it("deleting the user removes everything they own", async () => {
    const a = await createUser("a@example.com", "x");
    await createDocument(a.id, "doc");
    await useTestPool().query("DELETE FROM users WHERE id = $1", [a.id]);
    const { rows } = await useTestPool().query<{ n: string }>("SELECT count(*) AS n FROM documents");
    expect(rows[0]?.n).toBe("0");
  });
});
