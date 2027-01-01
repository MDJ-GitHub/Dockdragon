// Parent-process news refresher. It wakes every N minutes, downloads the feeds, keeps the
// newest COUNT stories in memory and goes idle again. No tab or page is involved.
import { setInterval, clearInterval, setTimeout } from "resource://gre/modules/Timer.sys.mjs";

const PREF = "dockdragon.newtab.background";
const CONFIG_URL = "https://ddnt.invalid/config#";
const ITEM = /<(item|entry)[\s>][\s\S]*?<\/\1>/g;
const DATE = /<(?:pubDate|published|updated|dc:date)[^>]*>([^<]+)</;

let config = null, timer = null, running = false;
const cache = new Map(); // url -> { t, xml }
let held = []; // { url, item, when, key }: the stories kept from earlier refreshes and this one

let net = null; // the parent's anonymous, VPN-aware downloads: text, head, image
const found = new Map(); // article url -> picture url, or "" when it has none
const MAX_IMAGES = 100 * 1024 * 1024; // characters of picture data kept on disk

// Pictures live in the profile, one file each, and are read only when a tab asks.
const folder = () => PathUtils.join(PathUtils.profileDir, "dockdragon-newtab-pictures");
async function fileFor(url) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url)));
  return PathUtils.join(folder(), Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join(""));
}
const removeAll = () => IOUtils.remove(folder(), { recursive: true, ignoreAbsent: true }).catch(() => {});
const HAS_PICTURE = /<(media:content|media:thumbnail|enclosure)\b|(<|&lt;)img\b|youtube\.com|youtu\.be/;

const attr = (s) => s.replace(/&amp;/g, "&").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

// A story without a picture gets the one its article page advertises.
async function addPicture(item) {
  if (HAS_PICTURE.test(item)) return item;
  const link = (item.match(/<link>\s*(?:<!\[CDATA\[)?\s*(https:[^<\]\s]+)/) || item.match(/<link[^>]*href="(https:[^"]+)"/))?.[1];
  if (!link) return item;
  if (!found.has(link)) {
    let picture = "";
    try {
      const page = await net.head(link.replace(/&amp;/g, "&"));
      const meta = page.match(/<meta[^>]+(?:og:image|twitter:image)["'][^>]*>/i)?.[0];
      picture = meta?.match(/content=["'](https:[^"']+)/i)?.[1] || "";
    } catch {}
    found.set(link, picture);
  }
  const picture = found.get(link);
  return picture ? item.replace(/<\/(item|entry)>$/, `<enclosure url="${attr(picture)}" type="image/jpeg"/></$1>`) : item;
}

// Downloads the pictures of the kept stories, newest first, until the memory limit.
async function loadPictures(items) {
  const wanted = new Set();
  await IOUtils.makeDirectory(folder(), { ignoreExisting: true });
  let size = 0;
  for (const item of items) {
    const raw = item.match(/<(?:media:content|media:thumbnail|enclosure)\b[^>]*?url=["'](https:[^"']+)/)?.[1]
      || item.match(/img[^>]+?src=(?:["']|&quot;)(https:[^"'&\s]+(?:&amp;[^"'&\s]+)*)/)?.[1];
    const id = item.match(/(?:watch\?v=|shorts\/|youtu\.be\/)([\w-]{11})/)?.[1];
    const url = id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : raw?.replace(/&amp;/g, "&");
    if (!url || size > MAX_IMAGES) continue;
    const file = await fileFor(url);
    wanted.add(file);
    try {
      if (!(await IOUtils.exists(file))) {
        const data = await net.image(url, config.picKB * 1024);
        if (data) await IOUtils.writeUTF8(file, data);
        await new Promise((r) => setTimeout(r, 100));
      }
      size += (await IOUtils.stat(file)).size;
    } catch {}
  }
  // pictures of stories that are no longer kept
  for (const file of await IOUtils.getChildren(folder())) {
    if (!wanted.has(file)) await IOUtils.remove(file, { ignoreAbsent: true });
  }
}

async function download(url) {
  try {
    return net ? await net.text(url) : null;
  } catch {
    return null;
  }
}

async function refresh() {
  if (running || !config?.minutes || Services.io.offline) return;
  running = true;
  try {
    const feeds = [];
    for (const url of config.urls) { // one at a time, so browsing never notices
      const xml = await download(url);
      if (xml && xml.length < 2e6) feeds.push({ url, xml, items: xml.match(ITEM) || [] });
      await new Promise((r) => setTimeout(r, 250));
    }
    const when = (item) => Date.parse(item.match(DATE)?.[1]) || 0;
    const known = new Set(held.map((s) => s.key));
    const fresh = [];
    for (const f of feeds) {
      for (const item of f.items) {
        const key = item.match(/<link[^>]*?href="([^"]+)"|<link>([^<]+)|<guid[^>]*>([^<]+)/)?.slice(1).find(Boolean) || item;
        if (!known.has(key)) {
          known.add(key);
          fresh.push({ url: f.url, item, key, when: Date.parse(item.match(DATE)?.[1]) || 0 });
        }
      }
    }
    const newest = (x, y) => y.when - x.when;
    held = [...held, ...fresh.sort(newest).slice(0, config.count)]
      .filter((s) => config.urls.includes(s.url)).sort(newest).slice(0, config.keep);

    // each feed is rebuilt around the stories held for it
    const publish = () => {
      for (const f of feeds) {
        const items = held.filter((s) => s.url === f.url).map((s) => s.item).join("");
        const shell = f.xml.replace(ITEM, "");
        cache.set(f.url, { t: Date.now(), xml: shell.replace(/<\/(channel|feed|rdf:RDF|rss)>(?![\s\S]*<\/\1>)/, (end) => items + end) });
      }
    };
    publish(); // usable already; pictures follow
    for (const s of held) s.item = await addPicture(s.item);
    publish();
    await loadPictures(held.map((s) => s.item));
  } finally {
    running = false;
  }
}

function apply(next) {
  // the order of the feeds does not matter: a new tab must not restart the countdown
  const key = (c) => c && JSON.stringify([c.minutes, c.count, c.keep, c.picKB, [...c.urls].sort()]);
  if (key(next) === key(config)) return;
  config = next;
  if (!config.minutes) {
    held = [];
    removeAll();
  }
  if (timer) clearInterval(timer);
  timer = null;
  cache.clear();
  if (config.minutes) timer = setInterval(refresh, config.minutes * 60e3);
}

try { apply(JSON.parse(Services.prefs.getStringPref(PREF))); } catch {}

export const DockdragonNewTabRefresh = {
  init(downloads) {
    net = downloads;
    // the stories are only kept in memory: fill them shortly after startup
    setTimeout(refresh, 15000);
  },

  async picture(url) {
    try {
      return await IOUtils.readUTF8(await fileFor(url));
    } catch {
      return null;
    }
  },

  // Returns a string when this module answers the request, or null to fetch as usual.
  handle(url) {
    if (url.startsWith(CONFIG_URL)) {
      const c = JSON.parse(decodeURIComponent(url.slice(CONFIG_URL.length)));
      const next = {
        minutes: c.minutes ? Math.max(5, Number(c.minutes)) : 0,
        count: Math.min(600, Math.max(20, Number(c.count) || 100)),
        keep: Math.min(1000, Math.max(20, Number(c.keep) || 300)),
        picKB: Math.min(5120, Math.max(100, Number(c.picKB) || 1024)),
        urls: c.urls.filter((u) => u.startsWith("https://")).slice(0, 40),
      };
      Services.prefs.setStringPref(PREF, JSON.stringify(next));
      apply(next);
      return "ok";
    }
    const hit = cache.get(url);
    return hit && Date.now() - hit.t < config.minutes * 60e3 * 1.5 ? hit.xml : null;
  },
};
