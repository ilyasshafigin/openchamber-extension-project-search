import { afterAll, beforeAll, expect, test } from "bun:test";
import { access, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { directory, index, preview, search, status } from "./search";
import type { SearchRequest } from "../shared/protocol";

let base: string;
let root: string;
const oldHome = process.env.HOME;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), "project-search-test-")));
  root = path.join(base, "project");
  await mkdir(root);
  await mkdir(path.join(base, "home"));
  process.env.HOME = path.join(base, "home");
  await mkdir(path.join(root, ".git"));
  await mkdir(path.join(root, "nested"));
  await mkdir(path.join(root, "nested", ".git"));
  await mkdir(path.join(root, "worktree"));
  await mkdir(path.join(root, "ignored"));
  await writeFile(path.join(root, ".gitignore"), "ignored/\n");
  await writeFile(path.join(root, "ApplyEmploymentAvailabilityUseCase.kt"), "class ApplyEmploymentAvailabilityUseCase\n");
  await writeFile(path.join(root, "IdentificationApi.kt"), "interface IdentificationApi\n");
  await writeFile(path.join(root, "nested", "needle.txt"), "Привет needle\n");
  await writeFile(path.join(root, "ignored", "hidden.txt"), "needle\n");
  await writeFile(path.join(root, ".hidden"), "needle\n");
  await writeFile(path.join(root, ".git", "secret"), "needle\n");
  await writeFile(path.join(root, "nested", ".git", "secret"), "needle\n");
  await writeFile(path.join(root, "worktree", ".git"), "needle\n");
  await writeFile(path.join(base, "outside"), "needle\n");
  await symlink(path.join(base, "outside"), path.join(root, "escape"));
});

afterAll(async () => {
  process.env.HOME = oldHome;
  await rm(base, { recursive: true, force: true });
});

function request(group: SearchRequest["group"], query: string, scope: SearchRequest["scope"] = "project", filter?: SearchRequest["filter"]): SearchRequest {
  return { id: "test", directory: root, group, query, scope, filter };
}

test("file ranking supports exact names, partial paths and CamelHump", async () => {
  const exact = await search(root, request("files", "ApplyEmploymentAvailabilityUseCase"));
  expect(exact.results[0]?.path).toBe("ApplyEmploymentAvailabilityUseCase.kt");
  expect(exact.results[0]?.exact).toBe(true);
  const camel = await search(root, request("files", "AEAU"));
  expect(camel.results[0]?.path).toBe("ApplyEmploymentAvailabilityUseCase.kt");
  expect(camel.results[0]?.exact).toBe(false);
  const partial = await search(root, request("files", "nested/needle"));
  expect(partial.results[0]?.path).toBe("nested/needle.txt");
  expect((await search(root, request("files", "NESTED/NEEDLE.TXT"))).results[0]?.exact).toBe(true);
  expect((await search(root, request("files", ".git", "all"))).results.map((hit) => hit.path)).toEqual([".gitignore"]);
});

test("file search matches ordered CamelCase word prefixes", async () => {
  const result = await search(root, request("files", "IdenApi"));
  expect(result.results[0]).toEqual({ path: "IdentificationApi.kt", exact: false });
  expect((await search(root, request("files", "ApiIden"))).results).toEqual([]);
});

test("text search respects scopes, literal input, filters and UTF-8 columns", async () => {
  const project = await search(root, request("text", "NEEDLE"));
  expect(project.results.map((hit) => hit.path)).toEqual(["nested/needle.txt"]);
  expect(project.results[0]?.column).toBe(8);
  const all = await search(root, request("text", "needle", "all"));
  expect(all.results.map((hit) => hit.path).sort()).toEqual([".hidden", "ignored/hidden.txt", "nested/needle.txt"]);
  const ignored = await search(root, request("text", "needle", "project", { path: "ignored", kind: "directory" }));
  expect(ignored.results).toEqual([]);
  const filtered = await search(root, request("text", "needle", "all", { path: "nested/needle.txt", kind: "file" }));
  expect(filtered.results.map((hit) => hit.path)).toEqual(["nested/needle.txt"]);
  expect((await search(root, request("text", "-not-a-flag"))).state).toBe("ready");
});

test("text search highlights literal case-insensitive matches with Unicode and CRLF", async () => {
  await writeFile(path.join(root, "highlights.txt"), "😀 ё A.b then a.B and Axb\r\n");
  const result = await search(root, request("text", "a.b", "project", { path: "highlights.txt", kind: "file" }));
  expect(result.results).toHaveLength(1);
  const hit = result.results[0]!;
  expect(hit.column).toBe(5);
  expect(hit.snippet).toBe("😀 ё A.b then a.B and Axb");
  expect(hit.matchRanges).toEqual([{ start: 5, end: 8 }, { start: 14, end: 17 }]);
  expect(hit.matchRanges!.map(({ start, end }) => hit.snippet!.slice(start, end))).toEqual(["A.b", "a.B"]);
});

test("text search highlights late matches in a Unicode-safe snippet window", async () => {
  const text = "x".repeat(1500) + "😀 needle NEEdle " + "😀".repeat(700);
  await writeFile(path.join(root, "late.txt"), text + "\r\n");
  const result = await search(root, request("text", "needle", "project", { path: "late.txt", kind: "file" }));
  expect(result.results).toHaveLength(1);
  const hit = result.results[0]!;
  expect(hit.column).toBe(1503);
  expect(hit.snippet!.startsWith("…")).toBe(true);
  expect(hit.snippet!.endsWith("…")).toBe(true);
  expect(hit.matchRanges!.map(({ start, end }) => hit.snippet!.slice(start, end))).toEqual(["needle", "NEEdle"]);
  expect(hit.snippet).not.toMatch(/(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]|[\uD800-\uDBFF](?:[^\uDC00-\uDFFF]|$)/);
});

test("text search clips a very long match without splitting surrogate pairs", async () => {
  const query = "😀".repeat(510);
  await writeFile(path.join(root, "long-match.txt"), "before " + query + " after\n");
  const result = await search(root, request("text", query, "project", { path: "long-match.txt", kind: "file" }));
  expect(result.results).toHaveLength(1);
  const hit = result.results[0]!;
  expect(hit.column).toBe(8);
  expect(hit.snippet!.endsWith("…")).toBe(true);
  expect(hit.matchRanges).toEqual([{ start: 1, end: 1001 }]);
  expect(hit.snippet!.slice(1, 1001)).toBe("😀".repeat(500));
});

test("text search returns a bounded, truncated result set", async () => {
  await writeFile(path.join(root, "many.txt"), "manymatch\n".repeat(150));
  const matches = await search(root, request("text", "manymatch"));
  expect(matches.results).toHaveLength(100);
  expect(matches.truncated).toBe(true);
});

test("preview and filters reject traversal, symlinks, git and binary files", async () => {
  await expect(preview(root, "../outside")).rejects.toThrow();
  await expect(preview(root, "escape")).rejects.toThrow();
  await expect(preview(root, ".git/secret")).rejects.toThrow();
  await expect(preview(root, "nested/.git/secret")).rejects.toThrow();
  await expect(preview(root, "worktree/.git")).rejects.toThrow();
  await expect(search(root, request("files", "x", "all", { path: "../outside", kind: "file" }))).rejects.toThrow();
  await writeFile(path.join(root, "binary"), Buffer.from([0, 1, 2]));
  await expect(preview(root, "binary")).rejects.toThrow();
  expect((await preview(root, "nested/needle.txt")).lines[0]).toBe("Привет needle");
  await expect(directory(path.join(root, ".git"))).rejects.toThrow();
});

test("preview finds late lines and reports the bounded scan without splitting UTF-8", async () => {
  const early = "line\n".repeat(60_000);
  const tail = "a".repeat(8 * 1024 * 1024 - Buffer.byteLength(early) - 1) + "ё";
  await writeFile(path.join(root, "large.txt"), early + tail);
  const result = await preview(root, "large.txt", 55_000);
  expect(result.startLine).toBe(54_990);
  expect(result.lines[10]).toBe("line");
  await expect(preview(root, "large.txt", 60_001)).rejects.toThrow("8 MiB preview limit");
  await expect(preview(root, "nested/needle.txt", 50)).rejects.toThrow("does not exist");
});

test("index is absent until explicitly built and then used for symbols", async () => {
  expect((await status(root)).astIndex.state).toBe("no-index");
  expect((await search(root, request("symbols", "ApplyEmployment"))).state).toBe("no-index");
  expect((await index(root)).state).toBe("ready");
  const symbols = await search(root, request("symbols", "ApplyEmployment"));
  expect(symbols.state).toBe("ready");
  expect(symbols.results[0]?.name).toBe("ApplyEmploymentAvailabilityUseCase");
  const exact = await search(root, request("symbols", "ApplyEmploymentAvailabilityUseCase"));
  expect(exact.results[0]?.exact).toBe(true);
  expect(symbols.results[0]?.exact).toBe(false);
  expect((await index(root)).state).toBe("ready");
}, 120_000);

test("symbols use the local index even without rg", async () => {
  const oldPath = process.env.PATH ?? "";
  let executable = "";
  for (const dir of oldPath.split(path.delimiter)) {
    const candidate = path.join(dir, "ast-index");
    try {
      await access(candidate);
      executable = await realpath(candidate);
      break;
    } catch { /* Try another PATH directory. */ }
  }
  expect(executable).not.toBe("");
  const toolPath = path.join(base, "ast-only");
  await mkdir(toolPath);
  await symlink(executable, path.join(toolPath, "ast-index"));
  process.env.PATH = toolPath;
  try {
    const symbols = await search(root, request("symbols", "ApplyEmployment"));
    expect(symbols.state).toBe("ready");
    expect(symbols.results[0]?.name).toBe("ApplyEmploymentAvailabilityUseCase");
    expect((await status(root)).rg.state).toBe("missing");
  } finally {
    process.env.PATH = oldPath;
  }
});

test("missing tools are reported separately", async () => {
  const oldPath = process.env.PATH;
  process.env.PATH = path.join(base, "empty-path");
  try {
    const result = await status(root);
    expect(result.rg.state).toBe("missing");
    expect(result.astIndex.state).toBe("missing");
    expect((await search(root, request("text", "needle"))).state).toBe("missing");
  } finally {
    process.env.PATH = oldPath;
  }
});
