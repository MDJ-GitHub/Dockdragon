export const CSS = `
#dockdragon-dock {
  /* Easy knob: size of the concave corners */
  --dd-radius: 8px;
  --dd-radius-top: 10px; /* the top corner, 2px rounder than the bottom one */
  /* Set from the options menu (Dock.sys.mjs) */
  --dd-icon: 30px;
  --dd-btn: calc(var(--dd-icon) + 12px);
  --dd-dock-pref: 60px;
  /* Faint line like the one under the toolbar / next to vertical tabs */
  --dd-border: var(--chrome-content-separator-color, color-mix(in srgb, currentColor 18%, transparent));
  /* Dock colour = the browser frame colour and text = the toolbar text
     colour (both sampled by Dock.sys.mjs, so a light theme gives a light
     dock). The light-dark() values only matter before the first sample. */
  color-scheme: light dark;
  --dd-fill: var(--dd-bg, light-dark(#f9f9fb, #1c1b22));
  --dd-ink: var(--dd-fg, light-dark(#15141a, #fbfbfe));

  position: relative;
  /* Cover the 1px line under the toolbar where it runs over the dock */
  margin-top: -1px;
  /* Must sit above the page so the corner pieces are not hidden by it
     (raised further at runtime if Firefox stacks the page higher). */
  z-index: 5;
  --dd-w: max(var(--dd-dock-pref), calc(var(--dd-btn) + var(--dd-gutter, 14px)));
  width: var(--dd-w);
  padding: 0;
  align-items: center;
  background: var(--dd-fill);
  border: 0;
  color: var(--dd-ink);
}

/* Auto Hide: the page keeps a thin strip (--dd-strip) of room and the dock
   slides over it, so nothing in the page moves when the dock comes and goes.
   While hidden only the strip stays visible: move the mouse onto it to show
   the dock again. */
#dockdragon-dock[autohide] {
  --dd-strip: 6px;
  transition: transform 160ms ease;
}
#dockdragon-dock[autohide][position="left"] { margin-right: calc(var(--dd-strip) - var(--dd-w)); }
#dockdragon-dock[autohide][position="right"] { margin-left: calc(var(--dd-strip) - var(--dd-w)); }
#dockdragon-dock[autohide][autohidden][position="left"] { transform: translateX(calc(var(--dd-strip) - var(--dd-w))); }
#dockdragon-dock[autohide][autohidden][position="right"] { transform: translateX(calc(var(--dd-w) - var(--dd-strip))); }

/* The tick at the far right of a menu entry (Start with Windows, Auto Hide
   Dock, Show Unread Badges) is as bright as the entry's own text (white on a
   dark menu, black on a light one) instead of the dim shortcut grey. Firefox
   colours the label inside the container itself, and iconic entries use a
   different class name from plain ones, so all of them are covered. */
#dockdragon-dock menuitem[acceltext] > .menu-accel-container,
#dockdragon-dock menuitem[acceltext] > .menu-accel-container > *,
#dockdragon-dock menuitem[acceltext] .menu-iconic-accel,
#dockdragon-dock menuitem[acceltext] .menu-accel {
  color: inherit !important;
  opacity: 1 !important;
  font-weight: 700;
}

/* Red unread counts can be switched off in the options menu */
:root[dockdragon-hide-badges] .dd-badge { display: none !important; }

/* The border is only on the edge that touches the page, and the corner
   pieces below continue it around the curve. */
#dockdragon-dock[position="left"] { border-right: 1px solid var(--dd-border); }
#dockdragon-dock[position="right"] { border-left: 1px solid var(--dd-border); }

/* Concave ("inverted") corners where the dock meets the page. Each one is a
   transparent square with one rounded corner: a 1px shadow draws the line
   along the curve and a wider one fills the dock colour outside it. Firefox
   smooths rounded edges much better than gradient steps. */
#dockdragon-dock::before, #dockdragon-dock::after {
  content: "";
  position: absolute;
  width: var(--dd-radius);
  height: var(--dd-radius);
  pointer-events: none;
  box-shadow: 0 0 0 1px var(--dd-border), 0 0 0 12px var(--dd-fill);
}
/* The top corner is clipped exactly at its top edge. It used to overflow 1px
   upwards, which painted an extra dark line over the toolbar's bottom line
   next to the curve. */
/* The top corner starts --dd-lift above the dock so its fill also covers the
   1px line that runs along the top of the page, which used to stay visible
   over the curve. The dock itself now does this
   (margin-top above), so the lift is 0. */
#dockdragon-dock::before {
  --dd-lift: 0px;
  top: calc(var(--dd-lift) * -1);
  width: var(--dd-radius-top);
  height: calc(var(--dd-radius-top) + var(--dd-lift));
}
#dockdragon-dock::after { bottom: 1px; }
/* With no toolbar, the top corner touches the window buttons, so it takes
   the same tint as their area (keep the 10% equal to #dd-controls). */
:root[dockdragon-hide-toolbar][dockdragon-window-controls] #dockdragon-dock::before {
  /* Top to bottom: the line, the plain dock colour under it (so it looks
     like the straight border), then the tinted fill. */
  box-shadow: 0 0 0 1px var(--dd-border), 0 0 0 1px var(--dd-fill),
    0 0 0 12px color-mix(in srgb, currentColor 10%, var(--dd-fill));
}

#dockdragon-dock[position="left"]::before,
#dockdragon-dock[position="left"]::after { left: calc(100% + 1px); }
#dockdragon-dock[position="right"]::before,
#dockdragon-dock[position="right"]::after { right: calc(100% + 1px); }

#dockdragon-dock[position="left"]::before { border-top-left-radius: var(--dd-radius-top); clip-path: inset(0 0 0 -1px); }
#dockdragon-dock[position="left"]::after { border-bottom-left-radius: var(--dd-radius); clip-path: inset(0 0 -1px -1px); }
#dockdragon-dock[position="right"]::before { border-top-right-radius: var(--dd-radius-top); clip-path: inset(0 -1px 0 0); }
#dockdragon-dock[position="right"]::after { border-bottom-right-radius: var(--dd-radius); clip-path: inset(0 -1px -1px 0); }

/* Window buttons (close / maximize / minimize), stacked at the top */
#dd-controls {
  display: none;
  /* The dock centres its children; this block must use the full width. */
  align-self: stretch;
  width: 100%;
  box-sizing: border-box;
  flex-direction: column;
  align-items: stretch;
  gap: 0;
  padding: 0;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
:root[dockdragon-window-controls] #dd-controls { display: flex; }
/* Same look as Windows' own buttons: full-width squares, no gaps, the whole
   square changes colour on hover. */
#dd-controls .dd-win {
  width: 100%;
  /* Easy knob: height of the close / maximize / minimize buttons */
  height: 40px;
  min-height: 40px;
  flex: none;
  border-radius: 0;
  opacity: 1;
}
#dd-controls .dd-win .dd-glyph { width: 16px; height: 16px; }
#dd-controls .dd-win:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
#dd-controls .dd-win:active { background: color-mix(in srgb, currentColor 22%, transparent); }
#dd-controls .dd-close:hover { background: hsl(355, 86%, 49%); color: #fff; }
#dd-controls .dd-close:active { background: hsl(355, 82%, 69%); color: #fff; }
/* With the title bar hidden, the dock is the place to drag the window */
:root[dockdragon-window-controls] #dockdragon-dock { -moz-window-dragging: drag; }
#dockdragon-dock button { -moz-window-dragging: no-drag; }

/* The apps area; tinted while a dock app is showing */
#dd-main {
  flex: 1;
  align-self: stretch;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 0;
}

#dd-list {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.dd-app, .dd-add {
  width: var(--dd-btn);
  height: var(--dd-btn);
  border: 0;
  padding: 0;
  border-radius: 12px;
  background: transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: inherit;
}
.dd-app:hover { background: color-mix(in srgb, currentColor 14%, transparent); }
.dd-app { position: relative; }
.dd-badge {
  position: absolute;
  top: -2px;
  right: -2px;
  min-width: 16px;
  height: 16px;
  padding: 0 3px 1px;
  box-sizing: border-box;
  border-radius: 8px;
  background: #e5242c;
  color: #fff;
  /* Flex centring on both axes; the 1px bottom padding lifts the digits by
     half a pixel, because the font's digits sit slightly low in the line.
     Tabular digits give "1" the same width as the others so it is centred
     like them. */
  display: flex;
  align-items: center;
  justify-content: center;
  font: 700 12px/1 system-ui, sans-serif;
  font-variant-numeric: tabular-nums;
  text-align: center;
  box-shadow: 0 0 0 1px var(--dd-fill);
  pointer-events: none;
}
/* While loading, the badge becomes a spinning ring */
.dd-badge.dd-loading {
  width: 16px;
  min-width: 16px;
  padding: 0;
  border-radius: 50%;
  color: inherit;
  background: var(--dd-fill);
  border: 2px solid color-mix(in srgb, currentColor 25%, transparent);
  border-top-color: var(--focus-outline-color, #0a84ff);
  animation: dd-spin 0.8s linear infinite;
}
@keyframes dd-spin {
  to { transform: rotate(360deg); }
}
.dd-app.dd-disabled { opacity: 0.4; filter: grayscale(1); cursor: default; }
.dd-app.dd-disabled:hover { background: transparent; }
/* Back / Forward / Reload as one row of icon buttons, like Firefox's page menu */
#dockdragon-dock menugroup.dd-nav { display: flex; flex-direction: row; }
#dockdragon-dock menugroup.dd-nav > menuitem {
  flex: 1;
  justify-content: center;
  min-width: 48px;
  padding-inline: 0;
}
#dockdragon-dock menugroup.dd-nav > menuitem > .menu-iconic-text,
#dockdragon-dock menugroup.dd-nav > menuitem > .menu-text,
#dockdragon-dock menugroup.dd-nav > menuitem > .menu-accel-container { display: none; }
#dockdragon-dock menugroup.dd-nav > menuitem > .menu-iconic-left { margin: 0; }
.dd-app.dd-active { background: color-mix(in srgb, currentColor 22%, transparent); }
.dd-app img { width: var(--dd-icon); height: var(--dd-icon); object-fit: contain; border-radius: 6px; }
.dd-letter {
  width: var(--dd-icon); height: var(--dd-icon); border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font: 600 calc(var(--dd-icon) * 0.5) system-ui, sans-serif; color: #fff;
}

/* Dashed "+" circle, plus drawn with two bars so it is perfectly centred */
.dd-add {
  position: relative;
  width: calc(var(--dd-icon) + 4px);
  height: calc(var(--dd-icon) + 4px);
  border-radius: 50%;
  border: 2px dashed color-mix(in srgb, currentColor 55%, transparent);
}
.dd-add::before, .dd-add::after {
  content: "";
  position: absolute;
  left: 50%;
  top: 50%;
  background: currentColor;
  border-radius: 1px;
  transform: translate(-50%, -50%);
}
.dd-add::before { width: calc((var(--dd-icon) + 4px) * 0.37); height: 2px; }
.dd-add::after { width: 2px; height: calc((var(--dd-icon) + 4px) * 0.37); }
.dd-add:hover {
  background: color-mix(in srgb, currentColor 10%, transparent);
  border-color: currentColor;
}

/* Buttons at the end of the dock */
#dd-footer {
  margin-top: auto;
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.dd-foot {
  width: 34px;
  height: 34px;
  border: 0;
  padding: 0;
  border-radius: 10px;
  background: transparent;
  color: inherit;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0.85;
}
.dd-foot:hover { background: color-mix(in srgb, currentColor 14%, transparent); opacity: 1; }
.dd-glyph {
  width: 18px;
  height: 18px;
  background: currentColor;
  mask-size: contain;
  mask-repeat: no-repeat;
  mask-position: center;
}

.dd-foot:disabled { opacity: 0.3; cursor: default; }

/* Hide the toolbar while a dock app is showing: everything with vertical
   tabs, only the address and bookmarks bars with horizontal tabs. Collapsed to zero height and made invisible (not removed), so permission
   prompts and other popups can still anchor to them. */
:root[dockdragon-hide-toolbar] #navigator-toolbox,
:root[dockdragon-hide-navbar] :is(#nav-bar, #PersonalToolbar) {
  height: 0 !important;
  min-height: 0 !important;
  max-height: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  visibility: hidden !important;
}

/* No dock over full-screen videos or in F11 full screen. */
@media (display-mode: fullscreen) {
  #dockdragon-dock { display: none !important; }
}
:root[inDOMFullscreen] #dockdragon-dock,
:root[inFullscreen] #dockdragon-dock { display: none !important; }

/* Dock app tabs never show in the tab strip. */
.tabbrowser-tab[dockdragon-app] { display: none !important; }

/* Add / edit window, with a rotating rainbow border */
@property --dd-angle {
  syntax: "<angle>";
  inherits: false;
  initial-value: 0deg;
}
@keyframes dd-border-spin { to { --dd-angle: 360deg; } }

#dd-pin {
  --dd-panel: var(--arrowpanel-background, #2b2a33);
  width: 480px;
  max-width: 94vw;
  max-height: 90vh;
  overflow: hidden;
  padding: 0;
  border: 3px solid transparent; /* easy knob: border thickness */
  border-radius: 16px;
  background:
    linear-gradient(var(--dd-panel), var(--dd-panel)) padding-box,
    conic-gradient(from var(--dd-angle), #ff3b3b, #ff9f1c, #ffe81f, #2ee66b,
      #19d3ff, #3d6bff, #a83dff, #ff3db8, #ff3b3b) border-box;
  color: var(--arrowpanel-color, #fbfbfe);
  font: 13px system-ui, sans-serif;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  animation: dd-border-spin 4s linear infinite; /* easy knob: rotation speed */
}
#dd-pin[open] {
  display: flex;
  /* easy knob: 180ms = zoom-in speed */
  animation: dd-border-spin 4s linear infinite, dd-zoom-in 180ms cubic-bezier(0.2, 0.9, 0.3, 1.2);
}
#dd-pin[open]::backdrop { animation: dd-fade-in 180ms ease-out; }
#dd-pin.dd-closing {
  animation: dd-border-spin 4s linear infinite, dd-zoom-out 150ms ease-in forwards;
}
#dd-pin.dd-closing::backdrop { animation: dd-fade-out 150ms ease-in forwards; }
@keyframes dd-zoom-in { from { transform: scale(0.85); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes dd-zoom-out { from { transform: scale(1); opacity: 1; } to { transform: scale(0.85); opacity: 0; } }
@keyframes dd-fade-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes dd-fade-out { from { opacity: 1; } to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  #dd-pin[open], #dd-pin.dd-closing { animation: dd-border-spin 4s linear infinite; }
  #dd-pin[open]::backdrop, #dd-pin.dd-closing::backdrop { animation: none; }
}
/* Injection panel: the dialog widens (slides open) and the panel, which is
   always there but clipped, is revealed; closing slides it back. easy knob:
   260ms = slide speed */
#dd-pin {
  transition: width 260ms cubic-bezier(0.2, 0.8, 0.2, 1);
  /* grows from the centre: auto side margins split the extra width evenly */
  inset-inline: 0;
  margin-inline: auto;
}
#dd-pin.dd-wide { width: 1040px; }
/* fixed widths, so nothing reflows while the dialog slides */
#dd-pin .dd-form { flex: 0 0 min(480px, calc(94vw - 6px)); min-width: 0; overflow: auto; }
#dd-pin:not(.dd-wide) .dd-side { visibility: hidden; transition: visibility 0s 260ms; }
@media (prefers-reduced-motion: reduce) { #dd-pin { transition: none; } }

/* Injections: three buttons, and the side panel they open */
#dd-pin .dd-inj-row { display: flex; gap: 8px; }
#dd-pin .dd-inj { flex: 1; padding: 8px 6px; }
#dd-pin .dd-inj.dd-filled::after { content: " ●"; color: #2ee66b; }
#dd-pin .dd-inj[aria-pressed="true"] {
  outline: 2px solid var(--focus-outline-color, #0061e0);
  outline-offset: -2px;
}
#dd-pin .dd-side {
  /* border-box, so the padding is inside the width and the text box does not
     run into the right border */
  box-sizing: border-box;
  flex: 1 0 540px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 20px 22px;
  border-left: 1px solid color-mix(in srgb, currentColor 18%, transparent);
}
#dd-pin .dd-side .dd-sub { margin: 0; }
#dd-pin .dd-code {
  flex: 1;
  min-height: 320px;
  resize: none;
  padding: 12px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit;
  font: 13px/1.5 ui-monospace, Consolas, monospace;
  white-space: pre;
}
#dd-pin .dd-code:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0);
  outline-offset: -1px;
}
#dd-pin::backdrop { background: rgba(0, 0, 0, 0.55); }
#dd-pin [hidden] { display: none !important; }
#dd-pin .dd-head { padding: 20px 22px 8px; }
#dd-pin h2 { margin: 0; font-size: 18px; font-weight: 600; }
#dd-pin .dd-sub { margin: 4px 0 0; opacity: 0.65; }
#dd-pin .dd-body { padding: 8px 22px 4px; display: flex; flex-direction: column; gap: 20px; }
#dd-pin .dd-section { display: flex; flex-direction: column; gap: 10px; }
#dd-pin .dd-label { font-size: 12px; font-weight: 600; opacity: 0.75; }
#dd-pin .dd-origin-btn { align-self: flex-start; padding: 6px 12px; font-size: 12px; }
#dd-pin .dd-field { display: flex; flex-direction: column; gap: 6px; }
#dd-pin input[type="text"], #dd-pin input[type="number"], #dd-pin select {
  width: 100%;
  box-sizing: border-box;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit;
  font: inherit;
}
/* space between the number and the up/down buttons */
#dd-pin input[type="number"] { padding-inline-end: 10px; }
#dd-pin .dd-inline { display: flex; align-items: center; gap: 10px; }
#dd-pin .dd-inline input { flex: 1; min-width: 0; width: auto; }
#dd-pin input[type="text"]:focus, #dd-pin input[type="number"]:focus, #dd-pin select:focus {
  outline: 2px solid var(--focus-outline-color, #0061e0);
  outline-offset: -1px;
}
#dd-pin .dd-hint { opacity: 0.65; font-size: 12px; }

/* Icon mode: segmented control + card */
#dd-pin .dd-seg {
  display: flex;
  gap: 2px;
  padding: 3px;
  border-radius: 10px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
#dd-pin .dd-seg label { flex: 1; position: relative; cursor: pointer; }
#dd-pin .dd-seg input { position: absolute; inset: 0; margin: 0; opacity: 0; cursor: pointer; }
#dd-pin .dd-seg span {
  display: block;
  padding: 7px 6px;
  border-radius: 7px;
  text-align: center;
}
#dd-pin .dd-seg input:checked + span {
  background: color-mix(in srgb, currentColor 22%, transparent);
  font-weight: 600;
}
#dd-pin .dd-icon-card {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 12px;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  background: color-mix(in srgb, currentColor 7%, transparent);
}
#dd-pin .dd-tile {
  flex: none;
  width: 56px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 14px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
#dd-pin .dd-tile:has(.dd-preview[hidden]) {
  background: transparent;
  border: 2px dashed color-mix(in srgb, currentColor 35%, transparent);
}
#dd-pin .dd-preview { width: 40px; height: 40px; object-fit: contain; border-radius: 8px; }
#dd-pin .dd-icon-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }

/* Switch-style row */
#dd-pin .dd-switch { display: flex; align-items: flex-start; gap: 10px; cursor: pointer; }
#dd-pin .dd-switch input { margin: 2px 0 0; }
#dd-pin .dd-switch-text { display: flex; flex-direction: column; gap: 2px; }
#dd-pin .dd-switch-title { font-weight: 600; }

#dd-pin .dd-error { color: var(--text-color-error, #ff7b7b); min-height: 16px; padding: 4px 22px 0; }
#dd-pin .dd-buttons { display: flex; justify-content: flex-end; gap: 10px; padding: 10px 22px 20px; }
#dd-pin button {
  padding: 8px 16px;
  border: 0;
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 14%, transparent);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
#dd-pin button:hover { background: color-mix(in srgb, currentColor 22%, transparent); }
#dd-pin button.dd-primary {
  background: var(--button-primary-bgcolor, #0061e0);
  color: var(--button-primary-color, #fff);
  font-weight: 600;
}
#dd-pin button:disabled { opacity: 0.5; cursor: default; }
`;
