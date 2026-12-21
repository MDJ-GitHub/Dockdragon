// $csp filter rules (uBlock / AdGuard syntax). Some filters do not block a
// request: they add a Content-Security-Policy to a page or frame so that its
// inline scripts, or scripts from first-party hosts that cannot be blocked by
// address, never run. adblock-rust works out the policy; this adds it to the
// response before the page is built (what webRequest does for extensions).
//
// Parent process only. AdBlock.sys.mjs creates the observer inside try/catch
// and hands it what it needs, so a failure here leaves everything else alone.
// With an engine built before this feature (no `csp` in the .wasm) it does
// nothing until the wasm is rebuilt.

export function makeCspObserver({ getEngine, scopeOf, enabled, onApplied, onError }) {
  const T = Ci.nsIContentPolicy;
  return {
    observe(subject, topic) {
      if (topic !== "http-on-examine-response") {
        return;
      }
      try {
        const engine = getEngine();
        if (!engine?.hasCsp || !enabled()) {
          return;
        }
        const channel = subject.QueryInterface(Ci.nsIHttpChannel);
        const loadInfo = channel.loadInfo;
        const kind = loadInfo?.externalContentPolicyType;
        const isPage = kind === T.TYPE_DOCUMENT;
        if (!isPage && kind !== T.TYPE_SUBDOCUMENT) {
          return;
        }
        const page = scopeOf(channel, loadInfo, isPage);
        if (!page) {
          return;
        }
        const url = channel.URI.spec;
        const policy = engine.csp(
          url,
          isPage ? url : page.uri.spec,
          isPage ? "document" : "subdocument"
        );
        if (policy) {
          // merge = true: added to any policy the site sends itself
          channel.setResponseHeader("Content-Security-Policy", policy, true);
          onApplied?.(url, policy);
        }
      } catch (e) {
        onError?.(e);
      }
    },
  };
}
