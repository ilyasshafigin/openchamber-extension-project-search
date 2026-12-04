// service/main.ts
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";

// service/search.ts
import { spawn } from "node:child_process";
import { access, lstat, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
var MAX_OUTPUT = 8 * 1024 * 1024;
var MAX_RESULTS = 100;
var SEARCH_TIMEOUT = 15000;
var INDEX_DEADLINE = 12000;
var PREVIEW_LIMIT = 8 * 1024 * 1024;
var FULL_PREVIEW_LIMIT = 1024 * 1024;
var FULL_PREVIEW_LINES = 1e4;
var running = new Map;
var indexing = new Set;
var searches = new Map;
async function command(executable, args, cwd, id, timeout = SEARCH_TIMEOUT) {
  return new Promise((resolve) => {
    const child = spawn(executable, args, {
      cwd,
      shell: false,
      env: { ...process.env, AST_INDEX_WALK_UP: "0" },
      stdio: ["ignore", "pipe", "pipe"]
    });
    if (id) {
      const children = running.get(id) ?? new Set;
      children.add(child);
      running.set(id, children);
    }
    const chunks = [];
    const errors = [];
    let size = 0;
    let errorSize = 0;
    let limited = false;
    let missing = false;
    let killTimer;
    const stop = () => {
      child.kill();
      killTimer = setTimeout(() => child.kill("SIGKILL"), 250);
    };
    const timer = setTimeout(() => {
      limited = true;
      stop();
    }, timeout);
    child.stdout?.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_OUTPUT) {
        if (!limited)
          stop();
        limited = true;
      } else
        chunks.push(chunk);
    });
    child.stderr?.on("data", (chunk) => {
      if (errorSize < 64 * 1024)
        errors.push(chunk.subarray(0, 64 * 1024 - errorSize));
      errorSize += chunk.length;
    });
    child.on("error", (error) => {
      missing = error.code === "ENOENT";
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killTimer)
        clearTimeout(killTimer);
      if (id) {
        const children = running.get(id);
        children?.delete(child);
        if (!children?.size)
          running.delete(id);
      }
      resolve({ code, output: Buffer.concat(chunks).toString("utf8"), stderr: Buffer.concat(errors).toString("utf8"), limited, missing });
    });
  });
}
function cancel(id) {
  for (const search of searches.get(id) ?? [])
    search.cancelled = true;
  for (const child of running.get(id) ?? [])
    child.kill();
}
function inside(root, target) {
  const rel = path.relative(root, target);
  return rel === "" || !rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel);
}
async function directory(value) {
  if (typeof value !== "string" || !path.isAbsolute(value) || value.includes("\x00"))
    throw new Error("Invalid directory");
  const root = await realpath(value);
  if (!(await stat(root)).isDirectory())
    throw new Error("Invalid directory");
  if (root.split(path.sep).includes(".git"))
    throw new Error("Invalid directory");
  return root;
}
async function safePath(root, value, kind) {
  if (!value || value.includes("\x00"))
    throw new Error("Invalid path");
  const target = path.resolve(root, value);
  const relative = path.relative(root, target);
  if (!inside(root, target) || relative.split(path.sep).includes(".git"))
    throw new Error("Invalid path");
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink())
      throw new Error("Invalid path");
  }
  const resolved = await realpath(target);
  if (!inside(root, resolved) || resolved.split(path.sep).includes(".git"))
    throw new Error("Invalid path");
  const info = await stat(resolved);
  if (kind === "file" && !info.isFile())
    throw new Error("Invalid file");
  if (kind === "directory" && !info.isDirectory())
    throw new Error("Invalid directory");
  return resolved;
}
function relative(root, value) {
  return path.relative(root, value).split(path.sep).join("/");
}
var CAMEL_WORD = /[A-Z]+(?=[A-Z][a-z]|$)|[A-Z]?[a-z]+|[0-9]+/g;
function score(file, query) {
  const q = query.toLowerCase();
  const name = path.posix.basename(file);
  const stem = name.replace(/\.[^.]+$/, "");
  const lower = file.toLowerCase();
  if (name.toLowerCase() === q || stem.toLowerCase() === q || lower === q)
    return 0;
  if (lower.includes(q))
    return 1;
  const words = (stem.match(CAMEL_WORD) ?? []).map((word) => word.toLowerCase());
  const parts = query.match(CAMEL_WORD) ?? [];
  if (parts.length > 1 && parts.join("") === query && words.some((_, start) => parts.every((part, index) => words[start + index]?.startsWith(part.toLowerCase()))))
    return 2;
  const initials = words.map((word) => word[0]).join("");
  return initials.includes(q) ? 3 : Infinity;
}
async function indexStatus(root, timeout = SEARCH_TIMEOUT, id) {
  const result = await command("ast-index", ["db-path"], root, id, timeout);
  if (result.missing)
    return { state: "missing", message: "ast-index is not installed" };
  if (result.limited)
    return { state: "error", message: "Locating the index timed out" };
  if (result.code !== 0)
    return { state: "error", message: "Could not locate the index" };
  const db = result.output.trim();
  if (!path.isAbsolute(db) || db.includes(`
`))
    return { state: "error", message: "Invalid index path" };
  try {
    if (!(await stat(db)).isFile())
      return { state: "no-index", message: "Index not found" };
  } catch (error) {
    if (error.code === "ENOENT")
      return { state: "no-index", message: "Index not found" };
    return { state: "error", message: "Could not access the index" };
  }
  return { state: "ready" };
}
async function codeGraphStatus(root, id) {
  const hint = "Run codegraph status, codegraph sync, or codegraph init in a terminal as appropriate.";
  const result = await command("codegraph", ["status", "--json", root], root, id, 5000);
  if (result.missing)
    return { state: "missing", message: "codegraph is not installed" };
  if (result.code !== 0 || result.limited)
    return { state: "error", message: `Could not read CodeGraph status. ${hint}` };
  try {
    const data = JSON.parse(result.output);
    if (!data.initialized)
      return { state: "no-index", message: `CodeGraph index not found. ${hint}` };
    if (typeof data.projectPath !== "string" || await realpath(data.projectPath) !== await realpath(root) || data.worktreeMismatch) {
      return { state: "no-index", message: `CodeGraph index belongs to another worktree. ${hint}` };
    }
    const db = path.join(root, ".codegraph", "codegraph.db");
    if (!(await stat(db)).isFile())
      throw new Error("Invalid index");
    await access(db);
    if (!["complete", "partial"].includes(data.index?.state))
      throw new Error("Index is not readable");
    const pending = data.pendingChanges;
    const stale = !!data.rebuildInProgress || !!data.index.reindexRecommended || data.index.state !== "complete" || Number(data.index.filesNeedingReindex) > 0 || ["added", "modified", "removed"].some((key) => Number(pending?.[key]) > 0);
    return stale ? { state: "ready", stale: true, message: `CodeGraph index may be stale. ${hint}` } : { state: "ready" };
  } catch (error) {
    if (error.code === "ENOENT")
      return { state: "no-index", message: `CodeGraph index not found. ${hint}` };
    return { state: "error", message: `CodeGraph index is not readable. ${hint}` };
  }
}
function resolveProvider(codeGraph, astIndex) {
  if (codeGraph.state === "ready")
    return "codegraph";
  if (astIndex.state === "ready")
    return "ast-index";
  return codeGraph.state === "missing" && astIndex.state !== "missing" ? "ast-index" : "codegraph";
}
async function status(root) {
  const [rg, astIndex, codeGraph] = await Promise.all([command("rg", ["--version"], root), indexStatus(root), codeGraphStatus(root)]);
  return {
    rg: rg.missing ? { state: "missing", message: "rg is not installed" } : rg.code === 0 ? { state: "ready" } : { state: "error", message: "Could not run rg" },
    astIndex,
    codeGraph,
    symbolProvider: resolveProvider(codeGraph, astIndex)
  };
}
async function index(root) {
  if (indexing.size)
    return { state: "error", message: "Indexing is already in progress" };
  indexing.add(root);
  try {
    const started = Date.now();
    const state = await indexStatus(root, 3000);
    if (state.message === "Locating the index timed out")
      return { state: "error", message: "Locating the index timed out. Run ast-index rebuild or ast-index update in a terminal, then retry." };
    if (state.state !== "ready" && state.state !== "no-index")
      return state;
    const remaining = Math.max(1, INDEX_DEADLINE - (Date.now() - started));
    const result = await command("ast-index", [state.state === "ready" ? "update" : "rebuild", "--local"], root, undefined, remaining);
    return result.missing ? { state: "missing", message: "ast-index is not installed" } : result.code === 0 && !result.limited ? { state: "ready" } : result.limited ? { state: "error", message: "Indexing exceeded the time limit. Run ast-index rebuild or ast-index update in a terminal, then retry." } : { state: "error", message: "Indexing failed. Run ast-index rebuild or ast-index update in a terminal, then retry." };
  } finally {
    indexing.delete(root);
  }
}
function decode(value) {
  if (typeof value?.text === "string")
    return value.text;
  if (typeof value?.bytes === "string")
    return Buffer.from(value.bytes, "base64").toString("utf8");
  return "";
}
function textSnippet(lines, submatches) {
  const bytes = typeof lines.bytes === "string" ? Buffer.from(lines.bytes, "base64") : Buffer.from(lines.text ?? "");
  const text = bytes.toString("utf8").replace(/[\r\n]+$/, "");
  let byteOffset = 0;
  let textOffset = 0;
  const ranges = submatches.map(({ start: start2, end: end2 }) => {
    textOffset += bytes.subarray(byteOffset, start2).toString("utf8").length;
    const from = textOffset;
    textOffset += bytes.subarray(start2, end2).toString("utf8").length;
    byteOffset = end2;
    return { start: from, end: textOffset };
  });
  const first = ranges[0] ?? { start: 0, end: 0 };
  const column = Array.from(bytes.subarray(0, submatches[0]?.start ?? 0).toString("utf8")).length + 1;
  const limit = 1000;
  let start = Math.max(0, first.start - Math.floor(Math.max(0, limit - (first.end - first.start)) / 2));
  let end = Math.min(text.length, start + limit);
  start = Math.max(0, end - limit);
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start]))
    start--;
  if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end]))
    end--;
  const prefix = start > 0 ? "…" : "";
  const snippet = prefix + text.slice(start, end) + (end < text.length ? "…" : "");
  const matchRanges = ranges.flatMap((range) => {
    const from = Math.max(start, range.start);
    const to = Math.min(end, range.end);
    return from < to ? [{ start: from - start + prefix.length, end: to - start + prefix.length }] : [];
  });
  return { column, snippet, matchRanges };
}
async function search(root, request) {
  const token = { cancelled: false };
  const active = searches.get(request.id) ?? new Set;
  active.add(token);
  searches.set(request.id, active);
  try {
    return await searchImpl(root, request, token);
  } finally {
    active.delete(token);
    if (!active.size)
      searches.delete(request.id);
  }
}
async function searchImpl(root, request, token) {
  if (!request.query || request.query.length > 1024 || request.query.includes("\x00"))
    return { state: "error", results: [], message: "Invalid query" };
  const target = request.filter ? await safePath(root, request.filter.path, request.filter.kind) : root;
  const targetArg = request.scope === "project" || target === root ? "." : `./${relative(root, target)}`;
  const base = ["--no-config", "--no-follow", "--no-messages", ...request.scope === "all" ? ["--hidden", "--no-ignore"] : []];
  const guards = ["--glob", "!.git", "--glob", "!.git/**"];
  const common = [...base, ...guards];
  if (request.group === "symbols") {
    const engine = request.symbolEngine ?? "auto";
    if (token.cancelled)
      return { state: "error", results: [], symbolProvider: engine === "auto" ? "codegraph" : engine, message: "Search cancelled" };
    const [codeGraph, astIndex] = await Promise.all([
      engine !== "ast-index" ? codeGraphStatus(root, request.id) : Promise.resolve(undefined),
      engine !== "codegraph" ? indexStatus(root, SEARCH_TIMEOUT, request.id) : Promise.resolve(undefined)
    ]);
    const symbolProvider = engine === "auto" ? resolveProvider(codeGraph, astIndex) : engine;
    if (token.cancelled)
      return { state: "error", results: [], symbolProvider, message: "Search cancelled" };
    const current = symbolProvider === "codegraph" ? codeGraph : astIndex;
    if (current.state !== "ready")
      return { ...current, results: [], symbolProvider };
    const result2 = symbolProvider === "codegraph" ? await command("codegraph", ["query", "--json", "--limit", "1000", "--path", root, "--", request.query], root, request.id) : await command("ast-index", ["--local", "symbol", "--fuzzy", "--format", "json", "--limit", "1000", "--", request.query], root, request.id);
    if (token.cancelled)
      return { state: "error", results: [], symbolProvider, message: "Search cancelled" };
    if (result2.missing)
      return { state: "missing", results: [], symbolProvider, message: `${symbolProvider} is not installed` };
    if (result2.code !== 0 || result2.limited)
      return { state: "error", results: [], symbolProvider, message: "Symbol search failed or timed out" };
    try {
      const parsed = JSON.parse(result2.output);
      const items = symbolProvider === "codegraph" ? Array.isArray(parsed) ? parsed.map((entry) => entry?.node).filter((node) => node && !["file", "import"].includes(node.kind)).map((node) => ({ path: node.filePath, name: node.name, kind: node.kind, line: node.startLine })) : null : parsed.items;
      if (!Array.isArray(items))
        throw new Error("Invalid index response");
      const results2 = [];
      for (const item of items) {
        if (typeof item.path !== "string" || typeof item.name !== "string")
          continue;
        try {
          const file = await safePath(root, item.path, "file");
          if (!inside(target, file) && target !== file)
            continue;
          results2.push({ path: relative(root, file), name: item.name, kind: item.kind, line: item.line, exact: item.name.toLowerCase() === request.query.toLowerCase() });
          if (results2.length > MAX_RESULTS)
            break;
        } catch {}
      }
      return { ...current, results: results2.slice(0, MAX_RESULTS), symbolProvider, truncated: results2.length > MAX_RESULTS || (symbolProvider === "codegraph" ? parsed.length >= 1000 || /results truncated/i.test(result2.stderr) : !!parsed.pagination?.truncated) };
    } catch {
      return { state: "error", results: [], symbolProvider, message: "Invalid index response" };
    }
  }
  const options = request.group === "text" ? request.textOptions : undefined;
  const include = options?.include?.trim();
  const exclude = options?.exclude?.trim();
  const masks = [...include ? ["--glob", include] : [], ...exclude ? ["--glob", `!${exclude}`] : []];
  let fileListingLimited = false;
  const maskedFile = request.group === "text" && request.scope === "all" && request.filter?.kind === "file" && masks.length > 0;
  if (maskedFile) {
    const parent = path.dirname(target) === root ? "." : `./${relative(root, path.dirname(target))}`;
    const listing2 = await command("rg", ["--files", "--null", ...base, ...masks, ...guards, "--", parent], root, request.id);
    if (token.cancelled)
      return { state: "error", results: [], message: "Search cancelled" };
    if (listing2.missing)
      return { state: "missing", results: [], message: "rg is not installed" };
    if (!listing2.limited && listing2.code !== 0 && listing2.code !== 1) {
      return { state: "error", results: [], message: /error parsing glob/i.test(listing2.stderr) ? `Invalid file mask: ${listing2.stderr.trim()}` : "Could not list files" };
    }
    fileListingLimited = listing2.limited;
    if (!listing2.output.split("\x00").slice(0, -1).some((entry) => path.resolve(root, entry) === target)) {
      return { state: "ready", results: [], truncated: listing2.limited };
    }
  }
  const args = request.group === "files" ? ["--files", "--null", ...common, "--", targetArg] : [
    "--json",
    ...options?.regex ? [] : ["--fixed-strings"],
    options?.matchCase ? "--case-sensitive" : "--ignore-case",
    ...options?.wholeWord ? ["--word-regexp"] : [],
    ...base,
    ...maskedFile ? [] : masks,
    ...guards,
    "-e",
    request.query,
    "--",
    targetArg
  ];
  const [result, listing] = await Promise.all([
    command("rg", args, root, request.id),
    request.group === "text" && request.scope === "project" && include ? command("rg", ["--files", "--null", ...common, "--", "."], root, request.id) : Promise.resolve(undefined)
  ]);
  if (token.cancelled)
    return { state: "error", results: [], message: "Search cancelled" };
  if (result.missing)
    return { state: "missing", results: [], message: "rg is not installed" };
  if (result.code !== 0 && result.code !== 1 && !result.limited) {
    const detail = result.stderr.trim();
    const message = /error parsing glob/i.test(detail) ? `Invalid file mask: ${detail}` : options?.regex && /^rg: (?:regex (?:parse )?error:|the literal .+ is not allowed in a regex)/m.test(detail) ? `Invalid regular expression: ${detail}` : "Search failed";
    return { state: "error", results: [], message };
  }
  if (listing && (listing.missing || !listing.limited && listing.code !== 0 && listing.code !== 1)) {
    return { state: "error", results: [], message: "Could not list project files" };
  }
  const allowed = listing ? new Set(listing.output.split("\x00").slice(0, -1).map((entry) => path.resolve(root, entry))) : undefined;
  const results = [];
  if (request.group === "files") {
    const candidates = result.output.split("\x00").filter(Boolean).flatMap((entry) => {
      const absolute = path.resolve(root, entry);
      const file = relative(root, absolute);
      if (!inside(root, absolute) || !inside(target, absolute) || file.split("/").includes(".git"))
        return [];
      const rank = score(file, request.query);
      return Number.isFinite(rank) ? [{ file, rank }] : [];
    });
    candidates.sort((a, b) => a.rank - b.rank || a.file.localeCompare(b.file));
    for (const candidate of candidates) {
      try {
        const absolute = await safePath(root, candidate.file, "file");
        results.push({ path: relative(root, absolute), exact: candidate.rank === 0 });
        if (results.length > MAX_RESULTS)
          break;
      } catch {}
    }
  } else {
    for (const line of result.output.split(`
`)) {
      if (!line)
        continue;
      try {
        const item = JSON.parse(line);
        if (item.type !== "match")
          continue;
        const absolute = await safePath(root, decode(item.data.path), "file");
        if (!inside(target, absolute))
          continue;
        if (allowed && !allowed.has(absolute))
          continue;
        const file = relative(root, absolute);
        results.push({ path: file, line: item.data.line_number, ...textSnippet(item.data.lines, item.data.submatches ?? []) });
        if (results.length > MAX_RESULTS)
          break;
      } catch {}
    }
  }
  return { state: "ready", results: results.slice(0, MAX_RESULTS), truncated: result.limited || fileListingLimited || !!listing?.limited || results.length > MAX_RESULTS };
}

class PreviewError extends Error {
}
async function preview(root, value, line) {
  const file = await safePath(root, value, "file");
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(PREVIEW_LIMIT + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!read.bytesRead)
        break;
      bytesRead += read.bytesRead;
    }
    const scanTruncated = bytesRead > PREVIEW_LIMIT;
    const data = buffer.subarray(0, Math.min(bytesRead, PREVIEW_LIMIT));
    if (data.includes(0))
      throw new PreviewError("Cannot preview a binary file.");
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(data, { stream: scanTruncated });
    } catch {
      throw new PreviewError("Cannot preview a file that is not UTF-8 text.");
    }
    const requestedLine = Number.isSafeInteger(line) && line > 0 ? line : 1;
    const startLine = Math.max(1, requestedLine - 10);
    const fragment = [];
    let count = 0;
    let offset = 0;
    while (true) {
      const end = text.indexOf(`
`, offset);
      if (end < 0 && scanTruncated)
        break;
      count++;
      if (count >= startLine && count <= startLine + 19) {
        const lineEnd = end < 0 ? text.length : end > offset && text[end - 1] === "\r" ? end - 1 : end;
        fragment.push(text.slice(offset, Math.min(lineEnd, offset + 2000)));
      }
      if (end < 0)
        break;
      offset = end + 1;
    }
    if (requestedLine > count) {
      throw new PreviewError(scanTruncated ? "The requested line is beyond the 8 MiB preview limit." : "The requested line does not exist.");
    }
    if (bytesRead <= FULL_PREVIEW_LIMIT && count <= FULL_PREVIEW_LINES) {
      return { startLine: 1, lines: text.split(/\r?\n/), truncated: false };
    }
    return { startLine, lines: fragment, truncated: true };
  } finally {
    await handle.close();
  }
}

// shared/protocol.ts
var MAX_FILE_MASK_LENGTH = 256;

// service/main.ts
function validTextOptions(value) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return false;
  const options = value;
  return Object.keys(options).every((key) => {
    const item = options[key];
    if (key === "matchCase" || key === "wholeWord" || key === "regex")
      return typeof item === "boolean";
    if (key === "include" || key === "exclude") {
      return typeof item === "string" && item.length <= MAX_FILE_MASK_LENGTH && !/[\r\n\0]/.test(item) && !item.trim().startsWith("!");
    }
    return false;
  });
}
var token = process.env.OPENCHAMBER_SERVICE_TOKEN;
var portText = process.env.OPENCHAMBER_SERVICE_PORT;
var port = Number(portText);
if (!token || !portText || !/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid service environment");
}
var expected = Buffer.from(`Bearer ${token}`);
function send(res, code, data) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 16 * 1024)
      throw new Error("Request too large");
    chunks.push(bytes);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid request");
  return value;
}
createServer(async (req, res) => {
  const supplied = Buffer.from(req.headers.authorization ?? "");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    send(res, 401, { message: "Unauthorized" });
    return;
  }
  if (req.method === "GET" && req.url === "/health") {
    send(res, 200, { ok: true });
    return;
  }
  if (req.method !== "POST") {
    send(res, 404, { message: "Not found" });
    return;
  }
  try {
    const input = await body(req);
    if (req.url === "/cancel") {
      if (typeof input.id !== "string" || input.id.length > 256)
        throw new Error("Invalid request");
      cancel(input.id);
      send(res, 200, { ok: true });
      return;
    }
    const root = await directory(input.directory);
    if (req.url === "/status")
      send(res, 200, await status(root));
    else if (req.url === "/index")
      send(res, 200, await index(root));
    else if (req.url === "/preview") {
      if (typeof input.path !== "string")
        throw new Error("Invalid request");
      send(res, 200, await preview(root, input.path, typeof input.line === "number" ? input.line : undefined));
    } else if (req.url === "/search") {
      const filter = input.filter;
      if (typeof input.id !== "string" || !input.id || input.id.length > 256 || typeof input.query !== "string" || !["project", "all"].includes(input.scope) || !["files", "symbols", "text"].includes(input.group) || input.textOptions !== undefined && !validTextOptions(input.textOptions) || input.symbolEngine !== undefined && !["auto", "codegraph", "ast-index"].includes(input.symbolEngine) || filter !== undefined && (!filter || typeof filter.path !== "string" || !["file", "directory"].includes(filter.kind))) {
        throw new Error("Invalid request");
      }
      send(res, 200, await search(root, input));
    } else
      send(res, 404, { message: "Not found" });
  } catch (error) {
    send(res, 400, { message: error instanceof PreviewError ? error.message : "Invalid request or inaccessible path" });
  }
}).listen(port, "127.0.0.1");
