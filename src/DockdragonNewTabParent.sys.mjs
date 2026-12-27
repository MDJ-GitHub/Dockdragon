// The browser side of the new tab page: anonymous (no cookies) https downloads.
const lazy = {};
ChromeUtils.defineESModuleGetters(lazy, {
  NetUtil: "resource://gre/modules/NetUtil.sys.mjs",
  setTimeout: "resource://gre/modules/Timer.sys.mjs",
  clearTimeout: "resource://gre/modules/Timer.sys.mjs",
});

import { DockdragonNewTabRefresh } from "resource:///modules/dockdragon/DockdragonNewTabRefresh.sys.mjs";

const PAGE_PREFIX = "resource://dockdragon-newtab/";
// Vpn.sys.mjs looks for this mark, so these requests follow the VPN tab rules.
const VPN_MARK = "dockdragon-newtab";
const MAX_TEXT = 2 * 1024 * 1024;
const MAX_IMAGE = 15 * 1024 * 1024;
const TIMEOUT_MS = 10000;

// Feed and picture addresses come from other sites: keep them off this computer
// and the home network.
const isLocalHost = host =>
  /^(localhost|.*\.localhost|.*\.local|0\.0\.0\.0|127\..*|10\..*|192\.168\..*|169\.254\..*|172\.(1[6-9]|2\d|3[01])\..*|::1?|f[cd][0-9a-f]{2}:.*|fe80:.*)$/i.test(host);

function allowed(uri) {
  return uri.schemeIs("https") && !isLocalHost(uri.host);
}

// Resolves to { bytes, type }. A body over `limit` is cut there when `truncate`
// is true and is an error otherwise.
function download(spec, limit, truncate) {
  return new Promise((resolve, reject) => {
    const uri = Services.io.newURI(spec);
    if (!allowed(uri)) {
      reject(new Error("only public https addresses"));
      return;
    }
    const channel = lazy.NetUtil.newChannel({ uri, loadUsingSystemPrincipal: true }).QueryInterface(
      Ci.nsIHttpChannel
    );
    channel.loadFlags |= Ci.nsIRequest.LOAD_ANONYMOUS;
    channel.QueryInterface(Ci.nsIWritablePropertyBag2).setPropertyAsBool(VPN_MARK, true);

    const chunks = [];
    let total = 0;
    let cut = false;
    const timer = lazy.setTimeout(() => channel.cancel(Cr.NS_ERROR_NET_TIMEOUT), TIMEOUT_MS);

    channel.asyncOpen({
      QueryInterface: ChromeUtils.generateQI(["nsIStreamListener", "nsIRequestObserver"]),
      onStartRequest(request) {
        // after redirects: still an allowed address, and not an error page
        const http = request.QueryInterface(Ci.nsIHttpChannel);
        if (!allowed(http.URI) || !http.requestSucceeded) {
          request.cancel(Cr.NS_ERROR_ABORT);
        }
      },
      onDataAvailable(request, stream, offset, count) {
        const input = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
        input.setInputStream(stream);
        const chunk = new Uint8Array(count);
        input.readArrayBuffer(count, chunk.buffer);
        if (cut) {
          return;
        }
        chunks.push(chunk);
        total += count;
        if (total > limit) {
          cut = true;
          request.cancel(Cr.NS_BINDING_ABORTED);
        }
      },
      onStopRequest(request, status) {
        lazy.clearTimeout(timer);
        if (cut ? !truncate : !Components.isSuccessCode(status)) {
          reject(new Error(cut ? "too large" : "download failed"));
          return;
        }
        const bytes = new Uint8Array(Math.min(total, limit));
        let at = 0;
        for (const chunk of chunks) {
          const part = chunk.subarray(0, bytes.length - at);
          bytes.set(part, at);
          at += part.length;
        }
        let type = "";
        try {
          type = request.QueryInterface(Ci.nsIChannel).contentType;
        } catch (e) {}
        resolve({ bytes, type });
      },
    });
  });
}

function toBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

// The speech server is the one typed in the page's settings. Plain http is
// accepted for a server on this computer only.
const asDataUrl = ({ bytes, type }) =>
  /^image\/[\w.+-]+$/.test(type) ? `data:${type};base64,${toBase64(bytes)}` : null;

DockdragonNewTabRefresh.init({
  text: async url => new TextDecoder().decode((await download(url, MAX_TEXT, false)).bytes),
  head: async url => new TextDecoder().decode((await download(url, 200000, true)).bytes),
  image: async (url, max) => asDataUrl(await download(url, max, false)),
});

export class DockdragonNewTabParent extends JSWindowActorParent {
  async receiveMessage({ name, data }) {
    // Only the new tab page itself, at the top level, may ask for anything.
    const page = this.manager.documentURI?.spec || "";
    if (!page.startsWith(PAGE_PREFIX) || this.browsingContext.parent) {
      return null;
    }
    try {
      if (name === "Fetch") {
        const cached = DockdragonNewTabRefresh.handle(String(data.url));
        if (cached !== null) {
          return cached;
        }
        const max = Math.min(Number(data.max) || 0, MAX_TEXT);
        const { bytes } = await download(String(data.url), max || MAX_TEXT, !!max);
        return new TextDecoder().decode(bytes);
      }
      if (name === "Image") {
        const ready = await DockdragonNewTabRefresh.picture(String(data.url));
        if (ready) {
          return ready;
        }
        const { bytes, type } = await download(String(data.url), MAX_IMAGE, false);
        return /^image\/[\w.+-]+$/.test(type) ? `data:${type};base64,${toBase64(bytes)}` : null;
      }
      if (name === "OpenTab" && /^https?:\/\//i.test(data.url)) {
        const win = this.browsingContext.topChromeWindow;
        win.gBrowser.selectedTab = win.gBrowser.addTab(String(data.url), {
          triggeringPrincipal: Services.scriptSecurityManager.createNullPrincipal({}),
        });
      }
    } catch (e) {
      // a dead feed or picture is normal: the page skips it
    }
    return null;
  }
}
