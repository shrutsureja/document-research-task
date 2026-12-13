-- Ingestion progress and layer 2 results. See docs/table-extraction.md.

-- Which part of processing a version is in, for the progress display, and a stable error
-- code next to the human-readable error (e.g. not_configured when a provider key is missing).
ALTER TABLE document_versions
  ADD COLUMN stage text CHECK (stage IN ('reading', 'embedding')),
  ADD COLUMN error_code text;

-- layer2: what happened with the vision model on this page, null when it wasn't needed.
--   accepted     transcription passed the number check and is the page's content
--   rejected     transcription failed the number check; layer 1 is kept ("table may be imperfect")
--   unavailable  the vision call failed or isn't configured; layer 1 is kept ("table may be imperfect")
--   scan         page had no text layer and was transcribed; labelled as a transcription
--   unreadable   page had no text layer and couldn't be transcribed
ALTER TABLE pages
  ADD COLUMN layer2 text CHECK (layer2 IN ('accepted', 'rejected', 'unavailable', 'scan', 'unreadable')),
  ADD COLUMN layer2_detail jsonb;
