-- Chat scope and follow-up questions. See docs/answers-and-citations.md.

-- A chat covers all the user's documents, or only those listed in chat_documents.
ALTER TABLE chats
  ADD COLUMN scope text NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'selected'));

-- The documents a 'selected' chat covers. Deleting the document removes it from the scope
-- by cascade; the chat itself stays readable.
CREATE TABLE chat_documents (
  chat_id     uuid NOT NULL,
  document_id uuid NOT NULL,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  PRIMARY KEY (chat_id, document_id),
  FOREIGN KEY (chat_id, user_id) REFERENCES chats (id, user_id) ON DELETE CASCADE,
  FOREIGN KEY (document_id, user_id) REFERENCES documents (id, user_id) ON DELETE CASCADE
);
CREATE INDEX chat_documents_user_id_idx ON chat_documents (user_id);
CREATE INDEX chat_documents_document_id_idx ON chat_documents (document_id);

-- search_query: for a follow-up, the standalone question that was searched (shown as
-- "Searched for: ..."). checked: the citation check's per-sentence result for an answer.
ALTER TABLE messages
  ADD COLUMN search_query text,
  ADD COLUMN checked jsonb;

ALTER TABLE chats ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
