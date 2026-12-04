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

test("text options control literal case and whole-word matching", async () => {
  await writeFile(path.join(root, "options.txt"), "A.b a.b xa.by Axb\n");
  const req = request("text", "a.b", "project", { path: "options.txt", kind: "file" });
  const ranges = async (textOptions: SearchRequest["textOptions"]) =>
    (await search(root, { ...req, textOptions })).results[0]?.matchRanges;
  expect(await ranges({})).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }, { start: 9, end: 12 }]);
  expect(await ranges({ matchCase: true })).toEqual([{ start: 4, end: 7 }, { start: 9, end: 12 }]);
  expect(await ranges({ wholeWord: true })).toEqual([{ start: 0, end: 3 }, { start: 4, end: 7 }]);
  expect(await ranges({ matchCase: true, wholeWord: true })).toEqual([{ start: 4, end: 7 }]);
});

test("regex text search composes case and whole-word options and highlights matches", async () => {
  await writeFile(path.join(root, "regex-options.txt"), "😀 A.b a.b xa.by Axb axb\n");
  const req = request("text", "a.b", "project", { path: "regex-options.txt", kind: "file" });
  const matches = async (textOptions?: SearchRequest["textOptions"]) => {
    const hit = (await search(root, { ...req, textOptions })).results[0]!;
    return hit.matchRanges!.map(({ start, end }) => hit.snippet!.slice(start, end));
  };
  expect(await matches()).toEqual(["A.b", "a.b", "a.b"]);
  expect(await matches({ regex: false })).toEqual(["A.b", "a.b", "a.b"]);
  expect(await matches({ regex: true })).toEqual(["A.b", "a.b", "a.b", "Axb", "axb"]);
  expect(await matches({ regex: true, matchCase: true })).toEqual(["a.b", "a.b", "axb"]);
  expect(await matches({ regex: true, wholeWord: true })).toEqual(["A.b", "a.b", "Axb", "axb"]);
  expect(await matches({ regex: true, matchCase: true, wholeWord: true })).toEqual(["a.b", "axb"]);
});

test("regex errors, masks and no matches are distinguished", async () => {
  await writeFile(path.join(root, "regex-mask.txt"), "item42\n");
  const req = request("text", "item[0-9]+");
  const masked = await search(root, { ...req, textOptions: { regex: true, include: "regex-mask.txt" } });
  expect(masked.results.map((hit) => hit.path)).toEqual(["regex-mask.txt"]);
  expect((await search(root, { ...req, textOptions: { regex: true, exclude: "regex-mask.txt" } })).results).toEqual([]);
  expect((await search(root, { ...req, textOptions: { regex: true, include: "*.kt" } })).results).toEqual([]);
  const invalid = await search(root, { ...req, query: "[", textOptions: { regex: true } });
  expect(invalid.state).toBe("error");
  expect(invalid.message).toContain("Invalid regular expression");
  expect(invalid.message).toContain("unclosed character class");
  const newline = await search(root, { ...req, query: "\\n", textOptions: { regex: true } });
  expect(newline.message).toContain("Invalid regular expression");
  const invalidMask = await search(root, { ...req, textOptions: { regex: true, include: "[" } });
  expect(invalidMask.message).toContain("Invalid file mask");
  expect(invalidMask.message).not.toContain("Invalid regular expression");
  const noMatches = await search(root, { ...req, query: "no-match-[0-9]+", textOptions: { regex: true } });
  expect(noMatches.state).toBe("ready");
  expect(noMatches.results).toEqual([]);
});

test("text masks compose with scopes, path filters, braces and git protection", async () => {
  await mkdir(path.join(root, "masks"));
  await writeFile(path.join(root, "masks", "one.kt"), "maskneedle\n");
  await writeFile(path.join(root, "masks", "two.kts"), "maskneedle\n");
  await writeFile(path.join(root, "masks", "three.txt"), "maskneedle\n");
  await writeFile(path.join(root, "masks", ".hidden.kt"), "maskneedle\n");
  await writeFile(path.join(root, "ignored", "ignored.kt"), "maskneedle\n");
  await writeFile(path.join(root, ".git", "secret.kt"), "maskneedle\n");
  const req = request("text", "maskneedle");
  const paths = async (overrides: Partial<SearchRequest>) =>
    (await search(root, { ...req, ...overrides })).results.map((hit) => hit.path).sort();
  expect(await paths({ textOptions: { include: "  *.{kt,kts}  " } })).toEqual(["masks/one.kt", "masks/two.kts"]);
  expect(await paths({ scope: "all", textOptions: { include: "*.{kt,kts}", exclude: "two.kts" } })).toEqual(["ignored/ignored.kt", "masks/.hidden.kt", "masks/one.kt"]);
  expect(await paths({ textOptions: { exclude: "*.kt" } })).toEqual(["masks/three.txt", "masks/two.kts"]);
  expect(await paths({ scope: "all", filter: { path: "masks", kind: "directory" }, textOptions: { include: "masks/*.kt" } })).toEqual(["masks/.hidden.kt", "masks/one.kt"]);
  expect(await paths({ scope: "all", filter: { path: "masks/one.kt", kind: "file" }, textOptions: { include: "*.txt" } })).toEqual([]);
  expect(await paths({ scope: "all", filter: { path: "masks/one.kt", kind: "file" }, textOptions: { include: "masks/*.kt", exclude: "one.kt" } })).toEqual([]);
  expect(await paths({ scope: "all", filter: { path: "masks/one.kt", kind: "file" }, textOptions: { include: "masks/*.kt" } })).toEqual(["masks/one.kt"]);
  const invalid = await search(root, { ...req, textOptions: { include: "[" } });
  expect(invalid.state).toBe("error");
  expect(invalid.message).toContain("Invalid file mask");
  const files = await search(root, { ...request("files", "one.kt"), textOptions: { include: "*.txt" } });
  expect(files.results.map((hit) => hit.path)).toEqual(["masks/one.kt"]);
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
  await writeFile(path.join(root, "invalid-utf8"), Buffer.from([0xff]));
  await expect(preview(root, "invalid-utf8")).rejects.toThrow("not UTF-8");
  expect((await preview(root, "nested/needle.txt")).lines[0]).toBe("Привет needle");
  await expect(directory(path.join(root, ".git"))).rejects.toThrow();
});

test("preview returns full UTF-8 content from line one without clipping long lines", async () => {
  const longLine = "😀ёж".repeat(1200);
  await writeFile(path.join(root, "full-preview.txt"), `first\r\n${longLine}\r\nlast\n`);
  const expected = { startLine: 1, lines: ["first", longLine, "last", ""], truncated: false };
  expect(await preview(root, "full-preview.txt", 3)).toEqual(expected);
  expect(await preview(root, "full-preview.txt")).toEqual(expected);
  await expect(preview(root, "full-preview.txt", 5)).rejects.toThrow("does not exist");
});

test("preview uses a bounded fragment only above the byte or line caps", async () => {
  const exactBytes = "x".repeat(1024 * 1024);
  await writeFile(path.join(root, "byte-cap.txt"), exactBytes);
  expect(await preview(root, "byte-cap.txt")).toEqual({ startLine: 1, lines: [exactBytes], truncated: false });
  await writeFile(path.join(root, "byte-cap.txt"), exactBytes + "x");
  expect(await preview(root, "byte-cap.txt")).toEqual({ startLine: 1, lines: ["x".repeat(2000)], truncated: true });

  await writeFile(path.join(root, "line-cap.txt"), "a\n".repeat(9_999));
  const full = await preview(root, "line-cap.txt", 9_999);
  expect(full.truncated).toBe(false);
  expect(full.lines).toHaveLength(10_000);
  await writeFile(path.join(root, "line-cap.txt"), "a\n".repeat(10_000));
  expect(await preview(root, "line-cap.txt", 9_999)).toEqual({
    startLine: 9_989, lines: [...Array(12).fill("a"), ""], truncated: true,
  });
});

test("preview finds late lines and reports the bounded scan without splitting UTF-8", async () => {
  const early = "line\n".repeat(60_000);
  const tail = "a".repeat(8 * 1024 * 1024 - Buffer.byteLength(early) - 1) + "ё";
  await writeFile(path.join(root, "large.txt"), early + tail);
  const result = await preview(root, "large.txt", 55_000);
  expect(result.truncated).toBe(true);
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
