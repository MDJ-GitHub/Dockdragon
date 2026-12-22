// Firefox side of the page bridge. DockdragonHubChild exports ddHubRpc and
// ddHubNavigate into this page. Without them (dev server) answers are canned.
export async function rpc(method, params = {}) {
  if (window.ddHubRpc) {
    const text = await window.ddHubRpc(method, JSON.stringify(params));
    if (!text) throw new Error('engine not reachable');
    return JSON.parse(text);
  }
  return { ok: true, result: { dev: true, method } };
}

export function navigate(url, newTab = false) {
  if (window.ddHubNavigate) window.ddHubNavigate(url);
  else window.open(url, newTab ? '_blank' : '_self');
}
