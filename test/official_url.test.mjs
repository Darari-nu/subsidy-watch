import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { inspectOfficialUrl, sanitizeOfficialUrl } from "../scripts/lib/url.mjs";

test("sanitizeOfficialUrl は読める http/https だけ残す", () => {
  assert.equal(sanitizeOfficialUrl("https://example.go.jp/a?b=1"), "https://example.go.jp/a?b=1");
  assert.equal(sanitizeOfficialUrl("http://example.com"), "http://example.com");
  for (const bad of ["ftp://example.com/x", "javascript:alert(1)", "https://", "not a url", "https://例え.jp/日本語", "https://example.com/a b", "https://example.com/<x>", "https://example.com/%ZZ", "https://example.com/a[b]", "", null, undefined, 5]) {
    assert.equal(sanitizeOfficialUrl(bad), null, String(bad));
  }
});

test("不正な official_url が混ざっても、捨てれば validate（スキーマ）が通る", async () => {
  const schema = JSON.parse(await readFile(new URL("../schema/subsidy.schema.json", import.meta.url), "utf8"));
  const data = JSON.parse(await readFile(new URL("../data/subsidies.json", import.meta.url), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  const bads = ["https://example.com/日本語 ページ", "https://example.com/a b", "https://example.com/<x>", "ftp://x.jp/a"];
  const polluted = data.slice(0, bads.length).map((r, i) => ({ ...r, official_url: bads[i] }));
  assert.equal(validate(polluted), false, "汚した状態は落ちる（検査が効いている）");
  const cleaned = polluted.map((r) => ({ ...r, official_url: sanitizeOfficialUrl(r.official_url) }));
  assert.equal(validate(cleaned), true, JSON.stringify(validate.errors));
});

const ZW = ["\u200B", "\u200C", "\u200D", "\uFEFF", "\u2060"];

test("端の空白・不可視文字は取り除いて残す（#yosiki まで保持・中は消さない）", () => {
  const base = "https://www.example.go.jp/shinsei.html#yosiki";
  for (const z of ZW) {
    assert.equal(sanitizeOfficialUrl(base + z), base, `末尾 U+${z.codePointAt(0).toString(16)}`);
    assert.equal(sanitizeOfficialUrl(z + base), base);
  }
  assert.equal(sanitizeOfficialUrl(`  ${base}\n`), base);
  assert.equal(sanitizeOfficialUrl(`${base}\u200B\u200B `), base);
  // 中の不可視文字は消さない → uri として通らず捨てる
  assert.equal(sanitizeOfficialUrl("https://example.com/a\u200Bb"), null);
});

test("理由に URL 本体を含めない", () => {
  const r = inspectOfficialUrl("https://secret.example.com/%ZZ");
  assert.equal(r.url, null);
  assert.ok(!r.reason.includes("secret"));
});

test("ゼロ幅スペース付き（実際の原因）を混ぜても、正規化すれば validate が通り #yosiki が残る", async () => {
  const schema = JSON.parse(await readFile(new URL("../schema/subsidy.schema.json", import.meta.url), "utf8"));
  const data = JSON.parse(await readFile(new URL("../data/subsidies.json", import.meta.url), "utf8"));
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  addFormats(ajv);
  const validate = ajv.compile(schema);
  const good = "https://www.example.go.jp/shinsei.html#yosiki";
  // 今回取得分・前回引継ぎ分のどちらも同じ関数を通る
  const polluted = data.slice(0, 2).map((r) => ({ ...r, official_url: good + "\u200B" }));
  assert.equal(validate(polluted), false);
  const cleaned = polluted.map((r) => ({ ...r, official_url: sanitizeOfficialUrl(r.official_url) }));
  assert.equal(validate(cleaned), true, JSON.stringify(validate.errors));
  assert.ok(cleaned.every((r) => r.official_url === good));
});
