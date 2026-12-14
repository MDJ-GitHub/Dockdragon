// Sites whose unread count is not in the page title (like "(3) Inbox").
//
// Each rule says which hosts it applies to and, optionally, a script that is
// run inside the page (in an isolated sandbox, so the page's own scripts
// cannot interfere) and returns the number of unread items, read from the
// page's own HTML.
//
// To add a site built into Dockdragon: add an entry to BUILTIN_RULES below.
// To add one without rebuilding: put it in dockdragon-rules.json in your
// profile folder (same fields, see dockdragon-rules.example.json).
//
// Rule fields
//   hosts        ["example.com"]  matches the host and its subdomains
//   script       JavaScript that evaluates to a number (optional)
//   title        false = never use the page title for this site (optional)
//   pollSeconds  how often to run the script, default 5 (optional)
// Without a script, the count comes from the page title.

// Messenger: the "Chats" button of the left bar has an aria-label like
// "Chats · 4 unread".
const MESSENGER_SCRIPT = String.raw`(function () {
  var best = 0;
  var links = document.querySelectorAll('a[aria-label]');
  for (var i = 0; i < links.length; i++) {
    var label = links[i].getAttribute('aria-label') || '';
    var m = /^Chats\b.*?(\d+)\s+unread/i.exec(label);
    if (m) {
      best = Math.max(best, parseInt(m[1], 10));
    }
  }
  return best;
})()`;

// Google Messages for web: every chat in the conversation list carries
// data-e2e-is-unread="true" while it has new messages. This counts the unread
// chats (an element and its parent chat are counted once).
const GOOGLE_MESSAGES_SCRIPT = String.raw`(function () {
  var marked = document.querySelectorAll('[data-e2e-is-unread="true"]');
  var chats = new Set();
  for (var i = 0; i < marked.length; i++) {
    chats.add(marked[i].closest('mws-conversation-list-item') || marked[i]);
  }
  return chats.size;
})()`;

export const BUILTIN_RULES = [
  { hosts: ["messenger.com"], script: MESSENGER_SCRIPT },
  { hosts: ["messages.google.com"], script: GOOGLE_MESSAGES_SCRIPT },
];

const USER_RULES_FILE = "dockdragon-rules.json";
let userRules = [];

function clean(entry) {
  if (!entry || !Array.isArray(entry.hosts)) {
    return null;
  }
  const hosts = entry.hosts
    .filter(h => typeof h === "string" && h)
    .map(h => h.toLowerCase());
  if (!hosts.length) {
    return null;
  }
  const rule = { hosts };
  if (typeof entry.script === "string" && entry.script.trim()) {
    rule.script = entry.script;
  }
  if (entry.title === false) {
    rule.title = false;
  }
  if (Number.isFinite(entry.pollSeconds) && entry.pollSeconds >= 1) {
    rule.pollSeconds = entry.pollSeconds;
  }
  return rule;
}

export const SiteRules = {
  // Reads the optional rules file from the profile folder.
  async load() {
    userRules = [];
    try {
      const path = PathUtils.join(PathUtils.profileDir, USER_RULES_FILE);
      const data = await IOUtils.readJSON(path);
      if (Array.isArray(data)) {
        userRules = data.map(clean).filter(Boolean);
      }
    } catch (e) {
      if (e.name !== "NotFoundError") {
        console.warn("[Dockdragon] could not read " + USER_RULES_FILE, e);
      }
    }
  },

  // Your own rules come first, so they can override the built-in ones.
  forHost(host) {
    const h = (host || "").toLowerCase();
    if (!h) {
      return null;
    }
    const all = [...userRules, ...BUILTIN_RULES];
    return (
      all.find(rule => rule.hosts.some(x => h === x || h.endsWith("." + x))) || null
    );
  },
};
