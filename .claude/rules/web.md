---
paths:
  - "apps/web/**"
---

# Web rules (Next.js + Tailwind)

- **Static export only** (`output: "export"`): Express serves the build. So no Route Handlers, Server Actions, middleware, or anything that needs a Next server at runtime.
- All API calls go through one client module (`lib/api.ts`) using same-origin `/api/...` paths with cookies included. No API base URL in the frontend.
- Render model answers with markdown, with **images and raw HTML disabled**, and links shown as plain text. Never use `dangerouslySetInnerHTML`.
- Show every answer state clearly: streaming, checked, partially unsupported (flagged sentences), refused, error.
- Citations always show document name, version and page, and open the page image.
- Tailwind utilities in markup. A component file only when markup is reused.
- Accessible by default: labelled inputs, keyboard-usable controls, visible focus.
