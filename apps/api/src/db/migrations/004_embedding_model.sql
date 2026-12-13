-- Vectors from different embedding models aren't comparable (docs/model-providers.md).
-- Each version records the model its chunks were embedded with, and search only uses
-- versions made with the configured model. A version made with another model can be
-- re-embedded from its stored chunks (no re-parsing); reembed_status tracks that job.
ALTER TABLE document_versions
  ADD COLUMN embedding_model text,
  ADD COLUMN reembed_status text CHECK (reembed_status IN ('running', 'failed')),
  ADD COLUMN reembed_error text;

UPDATE document_versions v
   SET embedding_model = (SELECT c.embedding_model FROM chunks c
                           WHERE c.version_id = v.id AND c.embedding_model IS NOT NULL LIMIT 1)
 WHERE v.status = 'ready';
