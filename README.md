# Bereshit Press — free illustrated Torah library

Remote MCP server for [Bereshit Press](https://bereshitpress.com/), a free illustrated Torah library: Tanach, Mishnah, Talmud, halacha, mussar and more, with original English elucidation and labeled illustrations.

- **Endpoint:** `https://mcp.bereshitpress.com/mcp`
  
- **Protocol:** MCP streamable HTTP — JSON-RPC 2.0 over POST, JSON responses, stateless. Protocol versions 2025-03-26 and 2024-11-05.
- **Server name:** `bereshit-mcp` · **Registry name:** `com.bereshitpress/bereshit-mcp`

## Open library only

This server serves only the open (free) part of the library — the ids in `books/tier_manifest.json`'s `free_ids` minus the ids hidden in `books/controls.json`, resolved live at runtime. Held books are refused with a clean tool error and are never returned by search. Every response carries the book's canonical URL (`https://bereshitpress.com/sefer/<id>`) and its attribution/license lines; licensed texts (for example CC-BY-NC) are never presented as Bereshit Press originals.

## Tools

| Tool | What it does |
|---|---|
| `search_library` | Search open books by English/Hebrew title, author or category |
| `lookup_book` | Metadata, canonical URL, attribution, and text/elucidation/illustration availability |
| `get_text` | Hebrew text by chapter (English where available), or the chapter outline |
| `get_elucidation` | The Bereshit Press English elucidation, decoded per piece |
| `get_illustrations` | Illustration image/thumbnail URLs and English/Hebrew captions |
| `get_this_week` | This week's parsha (via Hebcal) mapped to its illustrated Chumash book |

All tools are read-only (`readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: true`).

## Install

**Claude (custom connector):** Settings → Connectors → Add custom connector → paste the endpoint URL `https://mcp.bereshitpress.com/mcp`. No auth required.

**ChatGPT:** Settings → Connectors → Create → name it Bereshit Press, server URL `https://mcp.bereshitpress.com/mcp`, no authentication.

**Cursor:** add to `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "bereshit-mcp": {
      "url": "https://mcp.bereshitpress.com/mcp"
    }
  }
}
```

## Source

`index.js` is the complete single-file Cloudflare Worker — no dependencies, no build step. It fetches the live catalog, tier manifest and controls from bereshitpress.com at runtime (Cache API, ~1 hour TTL) so it self-updates as the library grows.

Registry listing file: `server.json` in this folder.

