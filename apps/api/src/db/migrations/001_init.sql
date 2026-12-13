-- Initial schema. See docs/architecture.md (data model) and docs/data-lifecycle.md.
-- Rules: every table carries user_id; every foreign key is ON DELETE CASCADE.
-- Child tables reference their parent by (id, user_id), so a row can never point at a
-- parent owned by a different user.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- The cookie holds a random token; only its SHA-256 is stored.
CREATE TABLE sessions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);

CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title              text NOT NULL,
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);
CREATE INDEX documents_user_id_idx ON documents (user_id);

CREATE TABLE document_versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version_no  integer NOT NULL CHECK (version_no >= 1),
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  file_name   text NOT NULL,
  mime_type   text NOT NULL,
  byte_size   integer NOT NULL CHECK (byte_size >= 0),
  sha256      bytea NOT NULL,
  file_bytes  bytea NOT NULL,
  page_count  integer,
  pages_done  integer NOT NULL DEFAULT 0,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_id, version_no),
  UNIQUE (id, user_id),
  UNIQUE (id, document_id, user_id),
  FOREIGN KEY (document_id, user_id) REFERENCES documents (id, user_id) ON DELETE CASCADE
);
CREATE INDEX document_versions_user_id_idx ON document_versions (user_id);
CREATE INDEX document_versions_status_idx ON document_versions (status) WHERE status IN ('queued', 'processing');

-- The current version must belong to the same document and user. Deleting it deletes the
-- document too (the swap points at the new version before deleting the old one).
ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id, id, user_id)
  REFERENCES document_versions (id, document_id, user_id)
  ON DELETE CASCADE
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE pages (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id       uuid NOT NULL,
  user_id          uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  page_no          integer NOT NULL CHECK (page_no >= 1),
  text             text NOT NULL DEFAULT '',
  transcription    text,
  table_confidence real,
  UNIQUE (version_id, page_no),
  FOREIGN KEY (version_id, user_id) REFERENCES document_versions (id, user_id) ON DELETE CASCADE
);
CREATE INDEX pages_user_id_idx ON pages (user_id);

-- The embedding column has no fixed dimension: it follows EMBEDDING_MODEL, and each row
-- records the model and dimension it was made with. The HNSW index is an expression index
-- per dimension, added with ingestion.
CREATE TABLE chunks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id      uuid NOT NULL,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  page_no         integer NOT NULL CHECK (page_no >= 1),
  ordinal         integer NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('text', 'table')),
  content         text NOT NULL,
  tsv             tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,
  embedding       vector,
  embedding_model text,
  embedding_dims  integer,
  UNIQUE (version_id, ordinal),
  FOREIGN KEY (version_id, user_id) REFERENCES document_versions (id, user_id) ON DELETE CASCADE
);
CREATE INDEX chunks_user_id_idx ON chunks (user_id);
CREATE INDEX chunks_version_id_idx ON chunks (version_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

CREATE TABLE chats (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, user_id)
);
CREATE INDEX chats_user_id_idx ON chats (user_id);

-- citations: [{ chunkId, documentId, versionNo, pageNo, snippet }]; snippets are scrubbed
-- when their document is deleted.
CREATE TABLE messages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chat_id    uuid NOT NULL,
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('user', 'assistant')),
  content    text NOT NULL,
  status     text NOT NULL DEFAULT 'complete' CHECK (status IN ('complete', 'refused', 'error')),
  citations  jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (chat_id, user_id) REFERENCES chats (id, user_id) ON DELETE CASCADE
);
CREATE INDEX messages_chat_id_idx ON messages (chat_id, created_at);
CREATE INDEX messages_user_id_idx ON messages (user_id);
