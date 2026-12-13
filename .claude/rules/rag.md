---
paths:
  - "apps/api/src/ingest/**"
  - "apps/api/src/retrieval/**"
  - "apps/api/src/answer/**"
  - "apps/api/src/providers/**"
  - "evals/**"
---

# Retrieval and answering rules

> Read `docs/answers-and-citations.md` and `docs/table-extraction.md` before changing this code.

## Grounding
- The similarity gate uses **raw cosine similarity**, never a merged or rank-based score. The cutoff comes from config, set by `pnpm eval --sweep`.
- The citation checker runs on every answer, for every provider. Never skip it for speed or for a "trusted" model.
- An unsupported sentence is flagged, never silently kept. If no sentence is supported, the result is the refusal.
- A provider error returns an error to the user. Never fall back to another way of answering.

## Prompt safety
- Document text goes only inside the source delimiters, after escaping delimiter text.
- No tools or function calling for the answering model.
- The system prompt is a constant in `answer/prompt.ts`. Never interpolate document text into it.

## Ingestion
- Tables: layer 1 (layout) first. Layer 2 (vision) only for scans and low-confidence pages, and its output is checked against the text layer.
- The chunker never splits a table mid-row, and repeats the header and caption in every row group.
- Every chunk stores page number, kind, version id, user id and embedding model.

## Providers
- Use only features every provider supports: system + user messages, streamed text, image input. No vendor-only citation, file or tool features.
- Each adapter is one file. Add or change one only together with an eval run on it.

## Evals
- Any change here needs `pnpm eval` before and after. Put the numbers in the commit message when they move.
