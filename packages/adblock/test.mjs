// Runs the engine outside Firefox: node packages/adblock/test.mjs [list files...]
import fs from "node:fs";
import { AdBlockEngine } from "../../src/AdBlockEngine.sys.mjs";

const wasm = fs.readFileSync(new URL("../../src/adblock_engine.wasm", import.meta.url));
const files = process.argv.slice(2);
const lists = files.length
  ? files.map(f => fs.readFileSync(f, "utf8"))
  : [
      "||ads.example.com^\n||tracker.net^$third-party\n@@||tracker.net/ok.js^\n/banner/*$image\n",
    ];

const t0 = performance.now();
const parser = await AdBlockEngine.create(wasm);
parser.load(lists);
const t1 = performance.now();
const data = parser.serialize();
const t2 = performance.now();
const engine = await AdBlockEngine.create(wasm); // fresh, small instance
engine.deserialize(data);
const t3 = performance.now();
console.log(`parse+build ${(t1 - t0).toFixed(0)} ms, serialize ${(t2 - t1).toFixed(0)} ms (${(data.length / 1048576).toFixed(1)} MB), reload ${(t3 - t2).toFixed(0)} ms`);

const cases = [
  ["https://ads.example.com/x.js", "https://site.org/", "script", true],
  ["https://site.org/app.js", "https://site.org/", "script", false],
  ["https://tracker.net/t.js", "https://site.org/", "script", true],
  ["https://tracker.net/t.js", "https://tracker.net/", "script", false], // first party
  ["https://tracker.net/ok.js", "https://site.org/", "script", false], // exception
  ["https://cdn.site.org/banner/1.png", "https://site.org/", "image", true],
  ["https://cdn.site.org/banner/1.js", "https://site.org/", "script", false],
  ["https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js", "https://news.example/", "script", "real"],
  ["https://www.google-analytics.com/analytics.js", "https://news.example/", "script", "real"],
  ["https://example.com/style.css", "https://example.com/", "stylesheet", false],
];
let bad = 0;
for (const [url, src, type, want] of cases) {
  if (files.length && want === true) continue; // those rules exist only in the sample list
  const got = engine.check(url, src, type);
  const ok = want === "real" ? (files.length ? got === true : true) : got === want;
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", got ? "BLOCK" : "allow", type.padEnd(14), url);
}
const N = 20000;
const t4 = performance.now();
for (let i = 0; i < N; i++) engine.check("https://cdn.site.org/some/path/file" + (i % 50) + ".js?x=" + i, "https://site.org/", "script");
console.log(`${((performance.now() - t4) / N * 1000).toFixed(1)} µs per check`);
if (files.length) {
  const c = engine.cosmetic("https://news.example/article");
  console.log("cosmetic hide selectors:", c.hide_selectors?.length, "generichide:", c.generichide);
}
if (files.length) {
  const res = engine.cosmetic("https://news.example/article");
  const hidden = engine.hiddenSelectors(["ADBAR", "ADBox", "article-body"], ["AC_ad", "content"], res.exceptions ?? []);
  console.log("generic selectors for sample classes/ids:", hidden.length, hidden.slice(0, 4));
  if (!hidden.length) bad++;
} else {
  const e2 = await AdBlockEngine.create(wasm);
  e2.load(["##.ad-banner\n###sponsor-box\nexample.org#@#.ad-banner\n"]);
  const hit = e2.hiddenSelectors(["ad-banner", "other"], ["sponsor-box"], []);
  const excepted = e2.hiddenSelectors(["ad-banner"], [], ["#@#.ad-banner", ".ad-banner"]);
  const okGeneric = hit.includes(".ad-banner") && hit.includes("#sponsor-box");
  console.log(okGeneric ? "ok  " : "FAIL", "generic selectors:", JSON.stringify(hit), "| with exception:", JSON.stringify(excepted));
  if (!okGeneric) bad++;
}
console.log(bad ? `${bad} FAILED` : "all passed");
process.exit(bad ? 1 : 0);
