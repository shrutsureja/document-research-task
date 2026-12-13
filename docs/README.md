# Docs

What we're building, how, and why. Update the matching doc in the same commit as the code change it describes.

| Doc | Covers |
|---|---|
| [requirements.md](requirements.md) | Each user quote → design → the test that proves it |
| [architecture.md](architecture.md) | Components, repo layout, data model, request flows |
| [table-extraction.md](table-extraction.md) | Ingestion: pages, two-layer table extraction, chunking, embeddings |
| [answers-and-citations.md](answers-and-citations.md) | Search, refusal gates, prompt, citation checking, rendering safety |
| [data-lifecycle.md](data-lifecycle.md) | Privacy scoping, versions, deletion |
| [model-providers.md](model-providers.md) | Provider adapters and their rules |
| [deployment.md](deployment.md) | One container plus Postgres, local run, Render, env vars |
| [evals.md](evals.md) | Eval set, cutoff tuning, tests |
| [decisions.md](decisions.md) | Decisions and trade-offs |

The build order and timeline are in [../PLAN.md](../PLAN.md). The log of AI mistakes is in [../AI_NOTES.md](../AI_NOTES.md).
