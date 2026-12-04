import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { cancel, directory, index, preview, PreviewError, search, status } from "./search";
import { MAX_FILE_MASK_LENGTH, type SearchRequest } from "../shared/protocol";

function validTextOptions(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const options = value as Record<string, unknown>;
  return Object.keys(options).every((key) => {
    const item = options[key];
    if (key === "matchCase" || key === "wholeWord" || key === "regex") return typeof item === "boolean";
    if (key === "include" || key === "exclude") {
      return typeof item === "string" && item.length <= MAX_FILE_MASK_LENGTH &&
        !/[\r\n\0]/.test(item) && !item.trim().startsWith("!");
    }
    return false;
  });
}

const token = process.env.OPENCHAMBER_SERVICE_TOKEN;
const portText = process.env.OPENCHAMBER_SERVICE_PORT;
const port = Number(portText);
if (!token || !portText || !/^\d+$/.test(portText) || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("Invalid service environment");
}
const expected = Buffer.from(`Bearer ${token}`);

function send(res: ServerResponse, code: number, data: unknown): void {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > 16 * 1024) throw new Error("Request too large");
    chunks.push(bytes);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid request");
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
      if (typeof input.id !== "string" || input.id.length > 256) throw new Error("Invalid request");
      cancel(input.id);
      send(res, 200, { ok: true });
      return;
    }
    const root = await directory(input.directory);
    if (req.url === "/status") send(res, 200, await status(root));
    else if (req.url === "/index") send(res, 200, await index(root));
    else if (req.url === "/preview") {
      if (typeof input.path !== "string") throw new Error("Invalid request");
      send(res, 200, await preview(root, input.path, typeof input.line === "number" ? input.line : undefined));
    } else if (req.url === "/search") {
      const filter = input.filter as Record<string, unknown> | undefined;
      if (typeof input.id !== "string" || !input.id || input.id.length > 256 ||
        typeof input.query !== "string" || !["project", "all"].includes(input.scope as string) ||
        !["files", "symbols", "text"].includes(input.group as string) ||
        (input.textOptions !== undefined && !validTextOptions(input.textOptions)) ||
        (input.symbolEngine !== undefined && !["auto", "codegraph", "ast-index"].includes(input.symbolEngine as string)) ||
        (filter !== undefined && (!filter || typeof filter.path !== "string" || !["file", "directory"].includes(filter.kind as string)))) {
        throw new Error("Invalid request");
      }
      send(res, 200, await search(root, input as unknown as SearchRequest));
    } else send(res, 404, { message: "Not found" });
  } catch (error) {
    send(res, 400, { message: error instanceof PreviewError ? error.message : "Invalid request or inaccessible path" });
  }
}).listen(port, "127.0.0.1");
