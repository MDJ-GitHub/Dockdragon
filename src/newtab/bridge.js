// The only file that differs between dev and Dockdragon.
//
//  - Opened from http://localhost:5173 (node server.js): uses the /proxy dev server.
//  - Opened in Dockdragon: uses the ddNt* functions that DockdragonNewTabChild
//    exports into the page.

const IN_BROWSER = typeof window.ddNtFetch === 'function';

export async function fetchText(url, opts = {}) {
  if (IN_BROWSER) {
    // maxBytes > 0 => truncate at the limit instead of failing.
    const body = await window.ddNtFetch(url, opts.maxBytes || 0);
    if (body === null) throw new Error('fetch failed');
    return body;
  }
  const max = opts.maxBytes ? '&max=' + opts.maxBytes : '';
  const res = await fetch('/proxy?url=' + encodeURIComponent(url) + max);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.text();
}

// Small pictures (icons, card covers): the page may load them itself.
// In Dockdragon they are asked from the browser, which may have them ready from a background refresh.
export function imageUrl(url) {
  return IN_BROWSER ? download(url).catch(() => url) : Promise.resolve(url);
}

// Wallpapers are stored, so their bytes are needed: the browser downloads them
// and hands back a data: URL. A few at a time.
let imgActive = 0;
const imgWaiting = [];
const imgSlot = () => new Promise((resolve) => {
  const go = () => { imgActive++; resolve(); };
  if (imgActive < 6) go(); else imgWaiting.push(go);
});
const imgRelease = () => { imgActive--; const next = imgWaiting.shift(); if (next) next(); };

async function download(url) {
  await imgSlot();
  try {
    const dataUrl = await window.ddNtImage(url);
    if (dataUrl === null) throw new Error('image failed');
    return dataUrl;
  } finally {
    imgRelease();
  }
}

/* ---- wallpapers: kept on disk (IndexedDB) so a new tab never has to download them again ---- */
let dbPromise;
const db = () => (dbPromise ||= new Promise((resolve, reject) => {
  const req = indexedDB.open('newpage-wallpapers', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('img');
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
}));
const idb = (mode, fn) => db().then((d) => new Promise((resolve, reject) => {
  const t = d.transaction('img', mode);
  const r = fn(t.objectStore('img'));
  t.oncomplete = () => resolve(r && r.result);
  t.onerror = t.onabort = () => reject(t.error);
}));

function dataUrlToBlob(dataUrl) {
  const mime = dataUrl.slice(5, dataUrl.indexOf(';'));
  const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

// A URL the page can show: from the disk cache when it is there, otherwise downloaded and stored.
export async function wallpaperUrl(url) {
  if (!IN_BROWSER) return url;
  let blob;
  try { blob = await idb('readonly', (s) => s.get(url)); } catch { /* storage unavailable */ }
  if (!blob) {
    blob = dataUrlToBlob(await download(url));
    idb('readwrite', (s) => s.put(blob, url)).catch(() => {});
  }
  return URL.createObjectURL(blob);
}

// Downloads every wallpaper of today's list that is not stored yet (one at a time, in the
// background) and removes stored pictures that are no longer in the list.
export async function prefetchWallpapers(urls) {
  if (!IN_BROWSER) return;
  const run = async () => {
    let have;
    try { have = new Set(await idb('readonly', (s) => s.getAllKeys())); } catch { return; }
    for (const u of urls) {
      if (have.has(u)) continue;
      try {
        const blob = dataUrlToBlob(await download(u));
        await idb('readwrite', (s) => s.put(blob, u));
      } catch { /* too big or offline: it will be tried again on the next tab */ }
      await new Promise((r) => setTimeout(r, 300));
    }
    for (const k of have) if (!urls.includes(k)) await idb('readwrite', (s) => s.delete(k)).catch(() => {});
  };
  // only one tab at a time does this work
  if (navigator.locks) await navigator.locks.request('newpage-wallpaper-prefetch', { ifAvailable: true }, (lock) => (lock ? run() : undefined));
  else await run();
}

// newTab: open in another tab (in dev: if the popup is blocked, fall back to this tab).
export function navigate(url, newTab = false) {
  if (newTab) {
    if (IN_BROWSER) { window.ddNtOpenTab(url); return; }
    const w = window.open(url, '_blank');
    if (w) { w.opener = null; return; }
  }
  window.location.href = url;
}

// Tells the parent-process refresher what to fetch and how often (Dockdragon only).
export function configureBackground(config) {
  if (IN_BROWSER) window.ddNtFetch('https://ddnt.invalid/config#' + encodeURIComponent(JSON.stringify(config)), 0).catch(() => {});
}
