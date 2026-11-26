import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, cp, mkdir, writeFile, readFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));
const GOOD = "https://www.example.go.jp/shinsei.html#yosiki";

// 今回取得（詳細 HTML に ZWSP 付き URL）と、前回引継ぎ（前回データに ZWSP 付き・不正 URL）の両方を通す
test("collect: 今回取得・前回引継ぎの両方で #yosiki まで保持し、不正は null・ログに URL 本体を出さない", async () => {
  const dir = await mkdtemp(join(tmpdir(), "subsidy-url-"));
  try {
    await cp(join(root, "scripts"), join(dir, "scripts"), { recursive: true });
    await symlink(join(root, "node_modules"), join(dir, "node_modules"));
    for (const name of ["data", "config", ".cache"]) await mkdir(join(dir, name));
    const wj = (name, data) => writeFile(join(dir, name), JSON.stringify(data));
    const prev = (id, official_url) => ({ id, source: "jgrants", title: "前回", area: "全国", areas: ["全国"], end: "2099-12-31", start: null, first_seen: "2026-11-01", official_url });
    await wj("data/subsidies.json", [prev("old-zw", GOOD + "​"), prev("old-bad", "https://secret.example.com/%ZZ"), prev("pad-1", null), prev("pad-2", null), prev("pad-3", null)]);
    await wj("data/meta.json", {});
    await wj("data/jnet21_items.json", []);
    await wj("data/jnet21_extracted.json", {});
    await writeFile(join(dir, "config/sources.yaml"), JSON.stringify({ sources: [{ id: "jgrants", type: "api", enabled: true, base_url: "https://mock.invalid", keywords: ["one"] }] }));
    await writeFile(join(dir, "mock.mjs"), `globalThis.fetch = async (u) => {
      const url = String(u);
      if (url.includes("/subsidies/id/")) return { ok: true, json: async () => ({ result: [{ detail: '<a href="${GOOD}\\u200B">x</a>', subsidy_catch_phrase: "c" }] }) };
      return { ok: true, json: async () => ({ result: [{ id: "new-1", title: "新規", target_area_search: "全国", acceptance_end_datetime: "2099-12-31" }] }) };
    };`);
    const r = spawnSync(process.execPath, ["--import", join(dir, "mock.mjs"), join(dir, "scripts/collect.mjs")], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const collected = JSON.parse(await readFile(join(dir, ".cache/collected.json"), "utf8"));
    const by = Object.fromEntries(collected.map((x) => [x.id, x]));
    assert.equal(by["new-1"].official_url, GOOD, "今回取得");
    assert.equal(by["old-zw"].official_url, GOOD, "前回引継ぎ（正規化して保持）");
    assert.equal(by["old-bad"].official_url, null);
    const log = r.stdout + r.stderr;
    assert.ok(log.includes("old-bad") && log.includes("1件"), log);
    assert.ok(!log.includes("secret.example.com"), "URL 本体をログに出さない");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
