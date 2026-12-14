// Finds the best (largest, sharpest) icon a website offers: its <link> icons,
// Apple touch icons, web-app manifest icons and /favicon.ico. The result is a
// PNG data: URL no larger than 128 px.

import { XPCOMUtils } from "resource://gre/modules/XPCOMUtils.sys.mjs";
import { clearTimeout, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { Compat } from "resource:///modules/dockdragon/Compat.sys.mjs";

const lazy = {};
XPCOMUtils.defineLazyGlobalGetters(lazy, [
  "AbortController",
  "DOMParser",
  "TextDecoder",
  "URL",
  "fetch",
]);

const TIMEOUT_MS = 8000;
const MAX_PAGE_BYTES = 1.5 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 512 * 1024;
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const OUTPUT_PX = 128;
const GOOD_ENOUGH_PX = 192;
const MAX_CANDIDATES = 6;

async function fetchBytes(url, maxBytes) {
  const controller = new lazy.AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await lazy.fetch(url, {
      signal: controller.signal,
      credentials: "omit",
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error("HTTP " + res.status);
    }
    const declared = Number(res.headers.get("content-length"));
    if (declared && declared > maxBytes) {
      throw new Error("too large");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > maxBytes) {
      throw new Error("too large");
    }
    return {
      bytes,
      url: res.url || url,
      type: (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase(),
    };
  } finally {
    clearTimeout(timer);
  }
}

function sniffMime(bytes, headerType) {
  if (headerType.startsWith("image/")) {
    return headerType;
  }
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50) {
    return "image/png";
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    return "image/jpeg";
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    return "image/gif";
  }
  if (b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    return "image/x-icon";
  }
  if (b[0] === 0x52 && b[1] === 0x49 && b[8] === 0x57 && b[9] === 0x45) {
    return "image/webp";
  }
  const head = new lazy.TextDecoder().decode(b.subarray(0, 256)).trimStart().toLowerCase();
  if (head.startsWith("<svg") || head.startsWith("<?xml")) {
    return "image/svg+xml";
  }
  return "";
}

// "16x16 32x32" -> 32, "any" -> 512, missing -> 0
function parseSizes(sizes) {
  if (!sizes) {
    return 0;
  }
  let best = 0;
  for (const token of sizes.toLowerCase().split(/\s+/)) {
    if (token === "any") {
      best = Math.max(best, 512);
      continue;
    }
    const m = /^(\d+)x(\d+)$/.exec(token);
    if (m) {
      best = Math.max(best, Number(m[1]), Number(m[2]));
    }
  }
  return best;
}

function resolve(href, base) {
  try {
    return new lazy.URL(href, base).href;
  } catch (e) {
    return null;
  }
}

function collectFromPage(doc, base) {
  const candidates = [];
  let manifest = null;
  for (const link of doc.querySelectorAll("link[rel]")) {
    const rel = (link.getAttribute("rel") || "").toLowerCase().split(/\s+/);
    const url = resolve(link.getAttribute("href") || "", base);
    if (!url) {
      continue;
    }
    const declared = parseSizes(link.getAttribute("sizes"));
    const isSvg =
      (link.getAttribute("type") || "").includes("svg") || /\.svg(\?|$)/i.test(url);
    if (rel.includes("manifest")) {
      manifest = url;
    } else if (rel.includes("apple-touch-icon") || rel.includes("apple-touch-icon-precomposed")) {
      candidates.push({ url, size: declared || 180 });
    } else if (rel.includes("icon")) {
      candidates.push({ url, size: declared || (isSvg ? 512 : 32) });
    }
  }
  return { candidates, manifest };
}

async function collectFromManifest(manifestUrl) {
  const candidates = [];
  const res = await fetchBytes(manifestUrl, MAX_MANIFEST_BYTES);
  const json = JSON.parse(new lazy.TextDecoder().decode(res.bytes));
  for (const icon of json.icons || []) {
    if (!icon.src || (icon.purpose || "").includes("monochrome")) {
      continue;
    }
    const url = resolve(icon.src, res.url);
    if (url) {
      candidates.push({ url, size: parseSizes(icon.sizes) || 192 });
    }
  }
  return candidates;
}

async function decode(win, dataUri) {
  const img = new win.Image();
  img.src = dataUri;
  await img.decode();
  return img;
}

function renderPng(win, best) {
  const longest = Math.max(best.w, best.h);
  // Vector icons are drawn at full output size; bitmaps are only shrunk.
  const scale = best.isSvg ? OUTPUT_PX / longest : Math.min(1, OUTPUT_PX / longest);
  const width = Math.max(1, Math.round(best.w * scale));
  const height = Math.max(1, Math.round(best.h * scale));
  const canvas = win.document.createElementNS(Compat.HTML_NS, "canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(best.img, 0, 0, width, height);
  return canvas.toDataURL("image/png");
}

export const IconFinder = {
  // Returns a data: URL, or "" when nothing usable was found.
  // extraUrls: low-priority fallbacks, e.g. the icon of the tab that is open.
  async findBest(win, pageUrl, extraUrls = []) {
    let candidates = [];
    let base = pageUrl;

    try {
      const page = await fetchBytes(pageUrl, MAX_PAGE_BYTES);
      base = page.url;
      const html = new lazy.TextDecoder().decode(page.bytes);
      const doc = new lazy.DOMParser().parseFromString(html, "text/html");
      const found = collectFromPage(doc, base);
      candidates.push(...found.candidates);
      if (found.manifest) {
        try {
          candidates.push(...(await collectFromManifest(found.manifest)));
        } catch (e) {
          // manifest is optional
        }
      }
    } catch (e) {
      console.warn("[Dockdragon] could not read " + pageUrl, e);
    }

    const rootIcon = resolve("/favicon.ico", base);
    if (rootIcon) {
      candidates.push({ url: rootIcon, size: 32 });
    }
    for (const url of extraUrls) {
      candidates.push({ url, size: 16 });
    }

    const seen = new Set();
    candidates = candidates
      .filter(c => !seen.has(c.url) && seen.add(c.url))
      .sort((a, b) => b.size - a.size)
      .slice(0, MAX_CANDIDATES);

    let best = null;
    for (const cand of candidates) {
      try {
        const res = await fetchBytes(cand.url, MAX_IMAGE_BYTES);
        const mime = sniffMime(res.bytes, res.type);
        if (!mime) {
          continue;
        }
        const img = await decode(win, Compat.toDataUri(res.bytes, mime));
        const isSvg = mime === "image/svg+xml";
        const w = img.naturalWidth || (isSvg ? 512 : 0);
        const h = img.naturalHeight || (isSvg ? 512 : 0);
        if (!w || !h) {
          continue;
        }
        const score = isSvg ? 100000 : Math.max(w, h);
        if (!best || score > best.score) {
          best = { img, w, h, isSvg, score };
        }
        if (score >= GOOD_ENOUGH_PX) {
          break;
        }
      } catch (e) {
        // try the next candidate
      }
    }
    return best ? renderPng(win, best) : "";
  },
};
