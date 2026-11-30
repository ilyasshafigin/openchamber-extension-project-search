import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { cancel, search, status } from "./search";
import type { SearchRequest } from "../shared/protocol";

let base: string;
let root: string;
let tools: string;
let log: string;
const oldPath = process.env.PATH;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), "providers-test-")));
  root = path.join(base, "project");
  tools = path.join(base, "bin");
  log = path.join(base, "log");
  await mkdir(path.join(root, ".codegraph"), { recursive: true });
  await mkdir(tools);
  await writeFile(path.join(root, ".codegraph", "codegraph.db"), "db");
  await writeFile(path.join(root, "source.kt"), "class Example");
  await writeFile(path.join(root, "ast.db"), "db");
  process.env.PATH = tools;
  process.env.PROVIDER_ROOT = root;
  process.env.PROVIDER_LOG = log;
  await executable("codegraph", `#!/bin/sh
echo "codegraph $1" >> "$PROVIDER_LOG"
if [ "$1" = status ]; then
  if [ "$PROVIDER_SLOW" = 1 ]; then exec /bin/sleep 30; fi
  printf '%s' "$PROVIDER_STATUS"
else
  if [ "$PROVIDER_TRUNCATED" = 1 ]; then echo "Results truncated at 1000" >&2; fi
  printf '%s' "$PROVIDER_RESULTS"
fi
`);
  await executable("ast-index", `#!/bin/sh
echo "ast-index $1" >> "$PROVIDER_LOG"
if [ "$1" = db-path ]; then printf '%s' "$PROVIDER_ROOT/ast.db"; else printf '%s' '{"items":[{"path":"source.kt","name":"Example","kind":"class","line":1}]}'; fi
`);
});

afterAll(async () => {
  process.env.PATH = oldPath;
  delete process.env.PROVIDER_ROOT;
  delete process.env.PROVIDER_LOG;
  delete process.env.PROVIDER_STATUS;
  delete process.env.PROVIDER_RESULTS;
  delete process.env.PROVIDER_SLOW;
  delete process.env.PROVIDER_TRUNCATED;
  await rm(base, { recursive: true, force: true });
});

async function executable(name: string, content: string) {
  const file = path.join(tools, name);
  await writeFile(file, content);
  await chmod(file, 0o755);
}

function validStatus(changes: Record<string, unknown> = {}) {
  return JSON.stringify({ initialized: true, projectPath: root, worktreeMismatch: null, rebuildInProgress: false,
    pendingChanges: { added: 0, modified: 0, removed: 0 }, index: { state: "complete", reindexRecommended: false, filesNeedingReindex: 0 }, ...changes });
}

function request(symbolEngine?: SearchRequest["symbolEngine"]): SearchRequest {
  return { id: "provider-test", directory: root, group: "symbols", query: "Example", scope: "project", symbolEngine };
}

test("provider default uses readable CodeGraph and filters unsafe and nondeclaration results", async () => {
  process.env.PROVIDER_STATUS = validStatus();
  process.env.PROVIDER_RESULTS = JSON.stringify([
    { node: { name: "source.kt", filePath: "source.kt", kind: "file", startLine: 1 } },
    { node: { name: "import", filePath: "source.kt", kind: "import", startLine: 1 } },
    { node: { name: "Outside", filePath: "../outside", kind: "class", startLine: 1 } },
    { node: { name: "Example", filePath: "source.kt", kind: "class", startLine: 1 } },
    { node: { name: "member", filePath: "source.kt", kind: "enum_member", startLine: 2 } },
  ]);
  const result = await search(root, request());
  expect(result.symbolProvider).toBe("codegraph");
  expect(result.results.map((hit) => hit.name)).toEqual(["Example", "member"]);
  expect(result.results[0]?.exact).toBe(true);
  expect((await search(root, { ...request(), filter: { path: "ast.db", kind: "file" } })).results).toEqual([]);
  expect((await status(root)).symbolProvider).toBe("codegraph");
  process.env.PROVIDER_TRUNCATED = "1";
  expect((await search(root, request())).truncated).toBe(true);
  delete process.env.PROVIDER_TRUNCATED;
});

test("provider stale CodeGraph warns without switching or retrying empty results", async () => {
  process.env.PROVIDER_STATUS = validStatus({ pendingChanges: { added: 1, modified: 0, removed: 0 } });
  process.env.PROVIDER_RESULTS = "[]";
  await writeFile(log, "");
  const result = await search(root, request());
  expect(result).toMatchObject({ state: "ready", stale: true, symbolProvider: "codegraph", results: [] });
  expect(result.message).toContain("codegraph sync");
  expect(await readFile(log, "utf8")).not.toContain("ast-index symbol");
});

test("provider rejects parent and missing indexes without querying and respects explicit selection", async () => {
  process.env.PROVIDER_STATUS = validStatus({ projectPath: base });
  await writeFile(log, "");
  expect((await search(root, request())).symbolProvider).toBe("ast-index");
  expect(await search(root, request("codegraph"))).toMatchObject({ state: "no-index", symbolProvider: "codegraph" });
  expect(await readFile(log, "utf8")).not.toContain("codegraph query");
  process.env.PROVIDER_STATUS = validStatus({ worktreeMismatch: { expected: root } });
  expect((await search(root, request("codegraph"))).state).toBe("no-index");
  process.env.PROVIDER_STATUS = JSON.stringify({ initialized: false });
  expect((await search(root, request("codegraph"))).state).toBe("no-index");
  process.env.PROVIDER_STATUS = validStatus();
  expect((await search(root, request("ast-index"))).results[0]?.name).toBe("Example");
  await rm(path.join(root, ".codegraph", "codegraph.db"));
  expect((await search(root, request("codegraph"))).state).toBe("no-index");
  expect(await readFile(log, "utf8")).not.toContain("codegraph query");
  await writeFile(path.join(root, ".codegraph", "codegraph.db"), "db");
});

test("provider resolves missing tools and missing indexes without automatic writes", async () => {
  await rm(path.join(tools, "codegraph"));
  expect((await search(root, request())).symbolProvider).toBe("ast-index");
  await rm(path.join(root, "ast.db"));
  expect(await search(root, request())).toMatchObject({ state: "no-index", symbolProvider: "ast-index" });
  await rm(path.join(tools, "ast-index"));
  expect(await search(root, request())).toMatchObject({ state: "missing", symbolProvider: "codegraph" });
});

test("provider cancellation during status cannot start fallback search", async () => {
  await executable("codegraph", "#!/bin/sh\nexec /bin/sleep 30\n");
  await executable("ast-index", `#!/bin/sh
echo "ast-index $1" >> "$PROVIDER_LOG"
if [ "$1" = db-path ]; then printf '%s' "$PROVIDER_ROOT/ast.db"; else printf '%s' '{"items":[]}'; fi
`);
  await writeFile(path.join(root, "ast.db"), "db");
  await writeFile(log, "");
  const pending = search(root, request());
  await new Promise((resolve) => setTimeout(resolve, 100));
  cancel("provider-test");
  expect(await pending).toMatchObject({ state: "error", message: "Search cancelled" });
  expect(await readFile(log, "utf8")).not.toContain("ast-index symbol");
});
