import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { MAX_FILE_MASK_LENGTH } from "../shared/protocol";

test("HTTP service authenticates health and rejects unsafe paths", async () => {
  const listener = createServer();
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const port = address.port;
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  const child = spawn(process.execPath, ["run", import.meta.dir + "/main.ts"], {
    env: { ...process.env, OPENCHAMBER_SERVICE_PORT: String(port), OPENCHAMBER_SERVICE_TOKEN: "test-secret" },
    stdio: "ignore",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100 && !ready; attempt++) {
      try {
        ready = (await fetch(base + "/health", { headers: { authorization: "Bearer test-secret" } })).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    expect(ready).toBe(true);
    expect((await fetch(base + "/health")).status).toBe(401);
    const response = await fetch(base + "/preview", {
      method: "POST",
      headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
      body: JSON.stringify({ directory: import.meta.dir, path: "../shared/protocol.ts" }),
    });
    expect(response.status).toBe(400);
    const preview = await fetch(base + "/preview", {
      method: "POST",
      headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
      body: JSON.stringify({ directory: import.meta.dir, path: "search.ts", line: 100_000 }),
    });
    expect(preview.status).toBe(400);
    expect(await preview.json()).toEqual({ message: "The requested line does not exist." });
    const invalidEngine = await fetch(base + "/search", {
      method: "POST",
      headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
      body: JSON.stringify({ id: "test", directory: import.meta.dir, query: "test", scope: "project", group: "files", symbolEngine: null }),
    });
    expect(invalidEngine.status).toBe(400);
    const searchRequest = { id: "test", directory: import.meta.dir, query: "test", scope: "project", group: "text" };
    const post = (textOptions: unknown) => fetch(base + "/search", {
      method: "POST",
      headers: { authorization: "Bearer test-secret", "content-type": "application/json" },
      body: JSON.stringify({ ...searchRequest, textOptions }),
    });
    for (const options of [null, [], "x", { matchCase: "true" }, { wholeWord: 1 }, { regex: "true" }, { regex: null }, { include: 1 },
      { include: "!*.ts" }, { exclude: " !*.ts" }, { include: "x\n" }, { include: "x\r" },
      { exclude: "x\0" }, { include: "x".repeat(MAX_FILE_MASK_LENGTH + 1) }, { unknown: true }]) {
      expect((await post(options)).status).toBe(400);
    }
    expect((await post({ matchCase: true, wholeWord: false, include: " *.ts ", exclude: "*.test.ts" })).status).toBe(200);
    expect((await post({ regex: true })).status).toBe(200);
    expect((await post({ regex: false })).status).toBe(200);
  } finally {
    child.kill();
    await new Promise<void>((resolve) => child.once("close", () => resolve()));
  }
});
