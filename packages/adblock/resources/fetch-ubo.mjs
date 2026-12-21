// Downloads the uBlock Origin files that the resource assembler needs, from a
// pinned release, into ./ubo/ (git-ignored). Node 18+.
//   node fetch-ubo.mjs
import fs from "node:fs";
import path from "node:path";

const TAG = "1.47.4"; // last release whose scriptlets are in the plain-text format adblock-rust reads
const BASE = `https://raw.githubusercontent.com/gorhill/uBlock/${TAG}`;
const out = path.join(import.meta.dirname, "ubo");
fs.mkdirSync(path.join(out, "web_accessible_resources"), { recursive: true });

const get = async file => {
  const res = await fetch(`${BASE}/${file}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
};

fs.writeFileSync(path.join(out, "scriptlets.js"), await get("assets/resources/scriptlets.js"));
const redirects = (await get("src/js/redirect-resources.js")).toString("utf8");
fs.writeFileSync(path.join(out, "redirect-resources.js"), redirects);
const names = [...redirects.matchAll(/^\s*\[\s*'([^']+)'\s*,\s*\{/gm)].map(m => m[1]);
for (const name of names) {
  fs.writeFileSync(path.join(out, "web_accessible_resources", name), await get(`src/web_accessible_resources/${name}`));
}
console.log(`uBlock Origin ${TAG}: scriptlets.js, redirect-resources.js and ${names.length} resource files`);
