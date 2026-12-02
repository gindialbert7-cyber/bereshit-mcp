// Bereshit Press — free illustrated Torah library (MCP server "bereshit-mcp")
// Remote MCP server: streamable HTTP, JSON-RPC 2.0 over POST, JSON responses.
// Single-file Cloudflare Worker, no dependencies, stateless.
// Serves ONLY the open library: tier_manifest free_ids MINUS controls hidden_ids,
// resolved live at runtime (Cache API, ~1h TTL) before any per-book fetch.

const SITE = "https://bereshitpress.com";
const SERVER_NAME = "bereshit-mcp";
const SERVER_TITLE = "Bereshit Press — free illustrated Torah library";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOLS = ["2025-03-26", "2024-11-05"];
const CAP = 24000;
const INSTRUCTIONS =
  "Bereshit Press is a free illustrated Torah library: Tanach, Mishnah, Talmud, halacha, mussar and more, " +
  "with original English elucidation and labeled illustrations, at https://bereshitpress.com/. " +
  "This server serves only the open (free) part of the library. Use search_library to find books, lookup_book for metadata and attribution, " +
  "get_text for the Hebrew text (with English where available), get_elucidation for the Bereshit Press English elucidation, " +
  "get_illustrations for illustration images and captions, and get_this_week for this week's Torah portion. " +
  "Always cite the Bereshit URL returned with each book (https://bereshitpress.com/sefer/<id>) in your answers, " +
  "and respect the attribution and license lines returned with each text: some texts are licensed (for example CC-BY-NC, non-commercial) " +
  "and must never be presented as Bereshit Press originals.";

const ANN = { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
const TOOLS = [
  {
    name: "search_library",
    title: "Search the Bereshit Press library",
    description:
      "Search the open Bereshit Press library by title (English or Hebrew), author, or category. Returns only open (free) books, each with its Bereshit URL.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to match against English/Hebrew title, author and category." },
        limit: { type: "number", description: "Maximum results (default 10, max 50)." },
      },
      required: ["query"],
    },
    annotations: ANN,
  },
  {
    name: "lookup_book",
    title: "Look up a book in the Bereshit Press library",
    description:
      "Resolve a book id or title in the open Bereshit Press library. Returns metadata, the canonical Bereshit URL, attribution/license, and whether text, elucidation and illustrations are available.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "Book id (e.g. mishnah-berakhot) or a title to match." },
        title: { type: "string", description: "Alternative to book_id: a title to match." },
      },
    },
    annotations: ANN,
  },
  {
    name: "get_text",
    title: "Get a book's text from Bereshit Press",
    description:
      "Get the Hebrew text of an open Bereshit Press book. With unit (chapter number), returns that chapter's segments plus the English translation where the book has one. Without unit, returns the chapter outline. Always includes attribution and the Bereshit URL.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "Book id, e.g. mishnah-berakhot or genesis." },
        unit: { type: "number", description: "Optional chapter number (1-based)." },
      },
      required: ["book_id"],
    },
    annotations: ANN,
  },
  {
    name: "get_elucidation",
    title: "Get the Bereshit Press elucidation of a book",
    description:
      "Get the Bereshit Press English elucidation for an open book, by chapter/perek number (unit). Decoded into readable form: each piece's Hebrew followed by its English elucidation. Includes the Bereshit URL.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "Book id, e.g. mishnah-berakhot." },
        unit: { type: "number", description: "Optional perek/chapter number (1-based). Defaults to the first." },
      },
      required: ["book_id"],
    },
    annotations: ANN,
  },
  {
    name: "get_illustrations",
    title: "Get illustrations for a Bereshit Press book",
    description:
      "Get illustrations indexed for an open Bereshit Press book. unit is a \"<chapter>:<unit>\" key (e.g. \"1:1\") or a chapter number for all of that chapter's illustrations. Without unit, returns per-chapter counts and the total. Includes absolute image URLs, captions in English and Hebrew, and the Bereshit URL.",
    inputSchema: {
      type: "object",
      properties: {
        book_id: { type: "string", description: "Book id, e.g. mishnah-berakhot." },
        unit: { type: "string", description: "Optional \"<chapter>:<unit>\" key or a chapter number as a string." },
      },
      required: ["book_id"],
    },
    annotations: ANN,
  },
  {
    name: "get_this_week",
    title: "Get this week's Torah portion (parsha)",
    description:
      "Returns this week's Torah portion (parsha) from Hebcal, with its name in English and Hebrew, the date, and the Bereshit Press URL of the Chumash book it is read from.",
    inputSchema: { type: "object", properties: {} },
    annotations: ANN,
  },
];

// ---------- live data with Cache API ----------
async function fetchCachedText(url, ttlSec) {
  const cache = caches.default;
  const key = new Request(url, { method: "GET" });
  const hit = await cache.match(key);
  if (hit) return await hit.text();
  const res = await fetch(url, { headers: { "user-agent": "bereshit-mcp/1.0" } });
  if (!res.ok) throw new Error("fetch " + url + " -> " + res.status);
  const text = await res.text();
  const toStore = new Response(text, {
    headers: { "content-type": res.headers.get("content-type") || "text/plain", "cache-control": "public, max-age=" + ttlSec },
  });
  await cache.put(key, toStore);
  return text;
}
async function fetchJson(url, ttlSec) {
  return JSON.parse(await fetchCachedText(url, ttlSec || 3600));
}
async function fetchJsonOrNull(url) {
  try {
    return await fetchJson(url, 3600);
  } catch (e) {
    return null;
  }
}

let memCatalog = null; // {books: Map, list: [], open: Set, at: number}
async function getCatalog() {
  if (memCatalog && Date.now() - memCatalog.at < 3600e3) return memCatalog;
  const [booksJs, tier, controls] = await Promise.all([
    fetchCachedText(SITE + "/books/books.js", 3600),
    fetchJson(SITE + "/books/tier_manifest.json", 3600),
    fetchJson(SITE + "/books/controls.json", 3600),
  ]);
  const start = booksJs.indexOf("[");
  const end = booksJs.lastIndexOf("]");
  const arr = JSON.parse(booksJs.slice(start, end + 1));
  const hidden = new Set((controls && controls.hidden_ids) || []);
  const open = new Set(((tier && tier.free_ids) || []).filter((id) => !hidden.has(id) || id === "talmud-shekalim")); // Albert ruling 2026-11-29: shekalim is in free_ids AND the AEO hold, but the site serves it - mirror the site
  const books = new Map(arr.map((b) => [b.id, b]));
  memCatalog = { books, list: arr, open, at: Date.now() };
  return memCatalog;
}

function seferUrl(id) {
  return SITE + "/sefer/" + id;
}
function heldError(id) {
  return {
    isError: true,
    text:
      'Book "' + id + '" is not part of the open library served by this MCP. ' +
      "Only open (free) Bereshit Press books are served here. Browse the open library at " + SITE + "/",
  };
}
async function requireOpen(id) {
  const cat = await getCatalog();
  if (!id || !cat.open.has(id)) return null;
  return cat;
}

async function attributionFor(id, entry) {
  const lines = [];
  const manifest = await fetchJsonOrNull(SITE + "/books/" + id + "/manifest.json");
  if (manifest) {
    if (manifest.license) lines.push("License: " + manifest.license);
    if (manifest.source) lines.push("Source: " + manifest.source);
    if (manifest.attribution) lines.push("Attribution: " + manifest.attribution);
  }
  if (entry) {
    if (entry.source && !lines.some((l) => l.indexOf(entry.source) >= 0)) lines.push("Source: " + entry.source);
    if (entry.license) lines.push("License: " + entry.license + (entry.licenseUrl ? " (" + entry.licenseUrl + ")" : ""));
    if (entry.rights) lines.push("Rights: " + entry.rights);
    if (entry.author) lines.push("Author: " + entry.author);
  }
  const lic = lines.join(" ");
  if (/CC-BY-NC/i.test(lic)) lines.push("This text is CC-BY-NC: non-commercial use only. It is a licensed text, not a Bereshit Press original.");
  return lines;
}
function attributionBlock(lines, extra) {
  let s = "\n\n--- Attribution ---\n" + (lines.length ? lines.join("\n") : "Text served by Bereshit Press.");
  if (extra) s += "\n" + extra;
  return s;
}
function capText(s) {
  if (s.length <= CAP) return s;
  return s.slice(0, CAP) + "\n\n[Truncated: output capped at ~" + CAP + " characters. Ask for a specific chapter/unit to read more.]";
}
function withAttr(body, attrText) {
  // Attribution must survive truncation: reserve room for it before capping the body.
  const room = Math.max(1000, CAP - attrText.length);
  let b = body;
  if (b.length > room) b = b.slice(0, room) + "\n\n[Truncated: output capped at ~" + CAP + " characters. Ask for a specific chapter/unit to read more.]";
  return b + attrText;
}
function ok(text) {
  return { content: [{ type: "text", text }] };
}
function errResult(text) {
  return { isError: true, content: [{ type: "text", text }] };
}
function toolText(r) {
  if (r && r.isError) return r; // {isError, text} shorthand from heldError
  return r;
}
async function probe(url) {
  try {
    const res = await fetch(url, { headers: { Range: "bytes=0-1023", "user-agent": "bereshit-mcp/1.0" } });
    try { await res.body.cancel(); } catch (e) {}
    return res.status === 200 || res.status === 206;
  } catch (e) {
    return false;
  }
}

// ---------- tools ----------
async function toolSearch(args) {
  const cat = await getCatalog();
  const q = String(args.query || "").toLowerCase().trim();
  const limit = Math.min(Math.max(parseInt(args.limit || 10, 10) || 10, 1), 50);
  if (!q) return errResult("search_library needs a non-empty query.");
  const tokens = q.split(/\s+/);
  const scored = [];
  for (const b of cat.list) {
    if (!cat.open.has(b.id)) continue;
    const hay = [b.en || "", b.he || "", b.author || "", b.category || "", (b.cats || []).join(" "), b.id].join(" ").toLowerCase();
    let score = 0;
    for (const t of tokens) if (hay.includes(t)) score++;
    if (score === tokens.length) scored.push({ b, score: hay.indexOf(q) >= 0 ? 2 : 1 });
  }
  scored.sort((a, z) => z.score - a.score);
  const out = scored.slice(0, limit).map(({ b }) => ({
    id: b.id, en: b.en || "", he: b.he || "", author: b.author || "", category: b.category || "", url: seferUrl(b.id),
  }));
  return ok(JSON.stringify({ query: args.query, count: out.length, results: out }, null, 2));
}

async function toolLookup(args) {
  const cat = await getCatalog();
  const raw = String(args.book_id || args.title || "").trim();
  if (!raw) return errResult("lookup_book needs a book_id or title.");
  let entry = null;
  if (cat.open.has(raw)) entry = cat.books.get(raw) || { id: raw };
  if (!entry) {
    const q = raw.toLowerCase();
    let best = null, bestScore = -1;
    for (const b of cat.list) {
      if (!cat.open.has(b.id)) continue;
      const names = [b.en || "", b.he || "", b.id].map((s) => s.toLowerCase());
      let s = -1;
      if (names.some((n) => n === q)) s = 3;
      else if (names.some((n) => n.includes(q))) s = 2;
      else if (q.split(/\s+/).every((t) => names.join(" ").includes(t))) s = 1;
      if (s > bestScore) { bestScore = s; best = b; }
    }
    if (best && bestScore >= 0) entry = best;
  }
  if (!entry) return toolText(heldError(raw));
  const id = entry.id;
  const [hasTextF, hasEluF, hasIllF, attr] = await Promise.all([
    probe(SITE + "/books/" + id + "/text.json"),
    probe(SITE + "/books/" + id + "/elucidation.json"),
    probe(SITE + "/books/" + id + "/illus.json"),
    attributionFor(id, entry),
  ]);
  const meta = {
    id, en: entry.en || "", he: entry.he || "", author: entry.author || "", category: entry.category || "",
    cats: entry.cats || [], era: entry.era || "", url: seferUrl(id),
    availability: { text: hasTextF, elucidation: hasEluF, illustrations: hasIllF },
    attribution: attr,
  };
  return ok(JSON.stringify(meta, null, 2));
}

async function resolveChapterText(id) {
  const tj = await fetchJsonOrNull(SITE + "/books/" + id + "/text.json");
  if (tj && Array.isArray(tj.chapters)) return tj;
  return null;
}

async function toolGetText(args) {
  const id = String(args.book_id || "").trim();
  const cat = await requireOpen(id);
  if (!cat) return toolText(heldError(id));
  const entry = cat.books.get(id);
  const attr = await attributionFor(id, entry);
  const tj = await resolveChapterText(id);
  if (!tj) {
    return ok(capText(
      "No plain text file is indexed for \"" + id + "\" in the format this tool reads; the book is still readable on Bereshit Press.\nRead it here: " + seferUrl(id) + attributionBlock(attr)
    ));
  }
  const unit = args.unit != null ? parseInt(args.unit, 10) : null;
  if (unit == null || isNaN(unit)) {
    const outline = tj.chapters.map((c) => ({ n: c.n, label: c.label || "", segments: (c.segments || []).length }));
    return ok(JSON.stringify({ id, url: seferUrl(id), chapters: outline }, null, 2) + attributionBlock(attr));
  }
  const ch = tj.chapters.find((c) => c.n === unit) || tj.chapters[unit - 1];
  if (!ch) return errResult("Chapter " + unit + " not found in \"" + id + "\". The book has " + tj.chapters.length + " chapters. Read it at " + seferUrl(id));
  let body = "\"" + id + "\" — chapter " + ch.n + (ch.label ? " (" + ch.label + ")" : "") + "\nURL: " + seferUrl(id) + "\n\nHebrew:\n";
  body += (ch.segments || []).map((s, i) => (i + 1) + ". " + s).join("\n");
  const en = await fetchJsonOrNull(SITE + "/books/" + id + "/en.json");
  if (en && Array.isArray(en.chapters)) {
    const ech = en.chapters.find((c) => c.n === ch.n) || en.chapters[unit - 1];
    if (ech && Array.isArray(ech.segments) && ech.segments.length) {
      body += "\n\nEnglish:\n" + ech.segments.map((s, i) => (i + 1) + ". " + s).join("\n");
      const enAttr = [];
      if (en.attribution) enAttr.push("English translation: " + en.attribution);
      if (en.license) enAttr.push("English license: " + en.license);
      if (enAttr.length) attr.push.apply(attr, enAttr);
    }
  }
  return ok(withAttr(body, attributionBlock(attr)));
}

function decodeR(r) {
  if (!Array.isArray(r)) return "";
  return r.map((x) => (x && x.t) || "").filter(Boolean).join("\n");
}
async function toolGetElucidation(args) {
  const id = String(args.book_id || "").trim();
  const cat = await requireOpen(id);
  if (!cat) return toolText(heldError(id));
  const entry = cat.books.get(id);
  const el = await fetchJsonOrNull(SITE + "/books/" + id + "/elucidation.json");
  if (!el) {
    return ok("No elucidation is published for \"" + id + "\" yet.\nRead the book here: " + seferUrl(id));
  }
  const unit = args.unit != null ? parseInt(args.unit, 10) : 1;
  let body = null;
  if (Array.isArray(el.perakim) && el.perakim.length) {
    const pk = el.perakim.find((p) => p.n === unit) || el.perakim[unit - 1] || el.perakim[0];
    const parts = ["\"" + id + "\" — Elucidation, perek " + pk.n, "URL: " + seferUrl(id), ""];
    for (const ps of pk.pesukim || []) {
      parts.push("— Piece " + (ps.i != null ? ps.i + 1 : "") + " —");
      for (const u of ps.units || []) {
        if (u.h) parts.push(u.h);
        const t = decodeR(u.r);
        if (t) parts.push(t);
        if (u.t) parts.push(u.t);
      }
      parts.push("");
    }
    body = parts.join("\n");
  } else if (Array.isArray(el.amudim) && el.amudim.length) {
    // Talmud shape: amudim[] each with units[] of {h, t, r[]}. unit = 1-based index into amudim.
    const am = el.amudim[unit - 1] || el.amudim[0];
    const parts = ["\"" + id + "\" — Elucidation, daf " + (am.daf || "") + (am.amud || "") + (am.label ? " (" + am.label + ")" : ""), "URL: " + seferUrl(id), ""];
    for (const u of am.units || []) {
      if (u.h) parts.push(u.h);
      const t = decodeR(u.r);
      if (t) parts.push(t);
      else if (u.t) parts.push(u.t);
      parts.push("");
    }
    body = parts.join("\n");
  }
  if (body == null) {
    return ok("An elucidation file exists for \"" + id + "\" but in a format this tool cannot decode; read it on Bereshit Press.\nRead it here: " + seferUrl(id));
  }
  const attr = await attributionFor(id, entry);
  return ok(withAttr(body, attributionBlock(attr, "Elucidation © Bereshit Press")));
}

function absUrl(p) {
  if (!p) return p;
  if (/^https?:\/\//.test(p)) return p;
  return SITE + "/" + String(p).replace(/^\//, "");
}
async function toolGetIllustrations(args) {
  const id = String(args.book_id || "").trim();
  const cat = await requireOpen(id);
  if (!cat) return toolText(heldError(id));
  const il = await fetchJsonOrNull(SITE + "/books/" + id + "/illus.json");
  if (!il || !il.items) {
    return ok("no illustrations indexed for this book (\"" + id + "\").\nRead the book here: " + seferUrl(id));
  }
  const items = il.items;
  const keys = Object.keys(items);
  const unit = args.unit != null ? String(args.unit).trim() : "";
  const fmt = (key, it) => ({
    key, case: it.case != null ? it.case : null, cases: it.cases || (it.case != null ? [it.case] : []),
    img: absUrl(it.img), thumb: absUrl(it.thumb), cap_en: it.cap_en || "", cap_he: it.cap_he || "",
  });
  if (!unit) {
    const perChapter = {};
    let total = 0;
    for (const k of keys) {
      const ch = k.split(":")[0];
      perChapter[ch] = (perChapter[ch] || 0) + items[k].length;
      total += items[k].length;
    }
    return ok(JSON.stringify({ id, url: seferUrl(id), total, per_chapter_counts: perChapter }, null, 2));
  }
  let chosen = [];
  if (items[unit]) chosen = items[unit].map((it) => fmt(unit, it));
  else {
    const chNum = unit.replace(/[^0-9]/g, "");
    for (const k of keys) if (k.split(":")[0] === chNum || k === chNum) chosen.push.apply(chosen, items[k].map((it) => fmt(k, it)));
  }
  if (!chosen.length) return ok("No illustrations found for unit \"" + unit + "\" in \"" + id + "\".\nRead the book here: " + seferUrl(id));
  return ok(capText(JSON.stringify({ id, url: seferUrl(id), unit, count: chosen.length, illustrations: chosen }, null, 2)));
}

const PARSHA_BOOKS = { Genesis: "genesis", Exodus: "exodus", Leviticus: "leviticus", Numbers: "numbers", Deuteronomy: "deuteronomy" };
async function toolThisWeek() {
  try {
    const now = new Date();
    const fmtD = (d) => d.toISOString().slice(0, 10);
    const end = new Date(now.getTime() + 6 * 864e5);
    // s=on is required: without it Hebcal returns no parashat items (verified live).
    const url = "https://www.hebcal.com/hebcal?v=1&cfg=json&maj=on&s=on&start=" + fmtD(now) + "&end=" + fmtD(end);
    let data;
    try { data = await fetchJson(url, 21600); } catch (e) { data = null; }
    let item = data && (data.items || []).find((i) => i.category === "parashat");
    if (!item) {
      const end2 = new Date(now.getTime() + 13 * 864e5);
      const url2 = "https://www.hebcal.com/hebcal?v=1&cfg=json&maj=on&s=on&start=" + fmtD(now) + "&end=" + fmtD(end2);
      const d2 = await fetchJson(url2, 21600);
      item = (d2.items || []).find((i) => i.category === "parashat");
    }
    if (!item) throw new Error("no parashat item in Hebcal window");
    const torah = (item.leyning && item.leyning.torah) || "";
    const bookWord = (torah.split(/\s+/)[0] || "").replace(/[^A-Za-z]/g, "");
    const bookId = PARSHA_BOOKS[bookWord] || "genesis";
    const out = {
      parsha_en: (item.title || "").replace(/^Parashat\s+/i, ""),
      parsha_he: item.hebrew || "",
      date: item.date || "",
      torah_reading: torah,
      chumash_book_id: bookId,
      url: seferUrl(bookId),
      library: SITE + "/library/",
      note: "Read the parsha in the illustrated Chumash at the sefer URL above; the illustrated-chapter pages live in the Bereshit library at " + SITE + "/library/",
    };
    return ok(JSON.stringify(out, null, 2));
  } catch (e) {
    return ok(JSON.stringify({
      note: "This week's parsha could not be fetched from Hebcal right now. Browse the illustrated Chumash and the whole open library at Bereshit Press.",
      url: SITE + "/",
      library: SITE + "/library/",
    }, null, 2));
  }
}

const TOOL_FNS = {
  search_library: toolSearch,
  lookup_book: toolLookup,
  get_text: toolGetText,
  get_elucidation: toolGetElucidation,
  get_illustrations: toolGetIllustrations,
  get_this_week: toolThisWeek,
};

// ---------- JSON-RPC / HTTP ----------
function rpcResult(id, result) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: { "content-type": "application/json" } });
}
function rpcError(id, code, message) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status: 200, headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "")) {
      return new Response(JSON.stringify({
        name: SERVER_NAME,
        title: SERVER_TITLE,
        version: SERVER_VERSION,
        endpoint: url.origin + "/mcp",
        protocol: "MCP streamable HTTP (JSON-RPC 2.0 over POST)",
        tools: TOOLS.map((t) => t.name),
        install: "Add this endpoint as a custom/remote MCP connector in Claude, ChatGPT or Cursor using the endpoint URL above.",
        library: SITE + "/",
      }, null, 2), { headers: { "content-type": "application/json" } });
    }
    if (request.method !== "POST") {
      return new Response(JSON.stringify({ error: "POST JSON-RPC 2.0 to this endpoint (GET / returns info)." }), {
        status: 405, headers: { "content-type": "application/json" },
      });
    }
    let msg;
    try { msg = await request.json(); } catch (e) { return rpcError(null, -32700, "Parse error"); }
    const isNotification = msg.id === undefined || msg.id === null;
    try {
      switch (msg.method) {
        case "initialize": {
          const requested = msg.params && msg.params.protocolVersion;
          const pv = SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0];
          return rpcResult(msg.id, {
            protocolVersion: pv,
            capabilities: { tools: {} },
            serverInfo: { name: SERVER_NAME, title: SERVER_TITLE, version: SERVER_VERSION },
            instructions: INSTRUCTIONS,
          });
        }
        case "ping":
          return rpcResult(msg.id, {});
        case "tools/list":
          return rpcResult(msg.id, { tools: TOOLS });
        case "tools/call": {
          const name = msg.params && msg.params.name;
          const fn = TOOL_FNS[name];
          if (!fn) return rpcError(msg.id, -32602, "Unknown tool: " + name);
          try {
            const r = await fn((msg.params && msg.params.arguments) || {});
            if (r && r.isError && r.text) return rpcResult(msg.id, errResult(r.text));
            return rpcResult(msg.id, r);
          } catch (e) {
            return rpcResult(msg.id, errResult("Tool error: " + (e && e.message ? e.message : String(e))));
          }
        }
        default:
          if (isNotification || (msg.method || "").startsWith("notifications/")) {
            return new Response(null, { status: 202 });
          }
          return rpcError(msg.id, -32601, "Method not found: " + msg.method);
      }
    } catch (e) {
      if (isNotification) return new Response(null, { status: 202 });
      return rpcError(msg.id, -32603, "Internal error: " + (e && e.message ? e.message : String(e)));
    }
  },
};

