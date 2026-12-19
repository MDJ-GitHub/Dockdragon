// Pure text rules for the tray. No Firefox or Windows calls in here, so the
// rules are easy to read and to test.

// Tray icon (drawn as colour emoji) and menu text (plain glyph, because a
// native Windows menu cannot draw colour emoji reliably).
export const TICK_ICON = "\u2705";
export const TICK_MENU = "\u2713";

// What the tray icon shows for a total unread count.
//   0        -> tick, no red dot
//   1..9     -> "01".."09" + red dot
//   10..99   -> "10".."99" + red dot
//   100+     -> ":D" + red dot
export function iconText(total) {
  const n = Math.max(0, Math.floor(Number(total) || 0));
  if (n === 0) {
    return { text: TICK_ICON, tick: true, dot: false };
  }
  if (n < 10) {
    return { text: "0" + n, tick: false, dot: true };
  }
  if (n < 100) {
    return { text: String(n), tick: false, dot: true };
  }
  return { text: ":D", tick: false, dot: true };
}

function clip(name, max = 24) {
  const text = String(name || "").replace(/[\r\n]+/g, " ").trim();
  return text.length > max ? text.slice(0, max - 1) + "\u2026" : text;
}

// Hover text. Windows allows 127 characters, so a long list ends with
// "+N more". Only apps with unread messages are listed, most unread first;
// apps with nothing unread are left out (set ONLY_UNREAD to false to list
// them with a tick).
//   Dockdragon: 5 unread
//   Discord: 3
//   Messenger: 2
const ONLY_UNREAD = true;

export function tooltip(total, rows, limit = 127) {
  const lines = [`Dockdragon: ${Math.max(0, Math.floor(Number(total) || 0))} unread`];
  const sorted = rows
    .filter(r => r.name && (!ONLY_UNREAD || r.count > 0))
    .sort((a, b) => b.count - a.count || String(a.name).localeCompare(String(b.name)));
  let i = 0;
  for (; i < sorted.length; i++) {
    const shown = sorted[i].count > 0 ? sorted[i].count : TICK_MENU;
    const line = `${clip(sorted[i].name)}: ${shown}`;
    if ([...lines, line].join("\n").length > limit) {
      break;
    }
    lines.push(line);
  }
  let hidden = sorted.length - i;
  if (hidden > 0) {
    const fits = () => [...lines, `+${hidden} more`].join("\n").length <= limit;
    while (lines.length > 1 && !fits()) {
      lines.pop();
      hidden++;
    }
    lines.push(`+${hidden} more`);
  }
  return lines.join("\n");
}

// Menu entry for a dock app: "Discord<tab>3", or just "Discord" when nothing
// is unread. "&" is doubled because Windows menus treat it as a shortcut key.
export function menuLabel(name, count) {
  const label = clip(name, 40).replace(/&/g, "&&");
  // the tab right-aligns the count in a native menu
  return count > 0 ? `${label}\t${count}` : label;
}
