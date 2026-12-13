# Ingestion and table extraction

Tables are where document Q&A usually goes wrong, so they get a dedicated pipeline. It doesn't depend on any one model vendor.

## Pipeline per uploaded version

1. **Split into pages** and read each page's text items with their x/y positions (pdfjs).
2. **Layer 1: layout-based table detection (no AI)**
   1. Group text items into lines by y-position.
   2. Find column boundaries from x-positions that repeat across consecutive lines.
   3. A run of 3 or more lines sharing column boundaries is a table region. Convert it to a markdown table, using the first row as the header.
   4. Score each table's confidence from column consistency, the empty-cell ratio and numeric alignment.
3. **Layer 2: vision transcription (any vision model).** It runs only on:
   - pages with almost no text layer (scans), and
   - pages where layer 1 found a table with low confidence (merged cells, no borders, wrapped cells).

   Steps:
   1. Render the page to an image.
   2. Send the image plus the page's text layer to `ChatProvider.transcribePage`, which returns markdown with tables.
   3. **Validate the result:** every number in the transcription must appear in the page's text layer. If too many don't, keep the layer 1 result and mark the page "table may be imperfect".
   4. Scans have no text layer to check against. Their transcriptions are labelled as transcriptions in the UI.
4. **Chunking**
   - Text is split along paragraphs and headings, to a target size.
   - **A table is never split mid-row.** Large tables are split into row groups, and each group repeats the header row and the table's caption or heading.
   - Each chunk records document, version, page and kind (`text` / `table`).
5. **Embedding** in batches through the `EmbeddingProvider`. Each chunk stores the embedding model it was made with.
6. **Progress:** the status and the pages done / total are written to the version row as processing goes, and the UI polls them.

## Why two layers

- **Layer 1 first:** it's free, deterministic, fast, and exact for most digitally created PDFs.
- **The vision model only where layer 1 is weak:**
  - **Cost:** a 200-page report doesn't need 200 vision calls.
  - **Accuracy:** a model reading an image can invent a cell, so its output is checked against the text layer wherever one exists.

## Unsupported, and how it shows

- Encrypted PDFs, and PDFs over the size cap, get a clear error on upload.
- Scanned PDFs are supported through layer 2 but labelled as transcribed. If no vision model is configured, the user is told the scan can't be read instead of getting an empty document.

## Measuring it

`evals/tables/` holds a few public PDFs with hard tables (financial statements, a spec sheet, a scanned page) and questions whose answers are cell values. The README reports accuracy for layer 1 alone and for layer 1 + layer 2.
