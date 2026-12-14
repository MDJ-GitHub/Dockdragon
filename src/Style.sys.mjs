export const CSS = `
#dockdragon-dock {
  /* Easy knob: size of the concave corners */
  --dd-radius: 8px;
  /* Set from the options menu (Dock.sys.mjs) */
  --dd-icon: 30px;
  --dd-btn: calc(var(--dd-icon) + 12px);
  --dd-dock-pref: 60px;
  /* Faint line like the one under the toolbar / next to vertical tabs */
  --dd-border: var(--chrome-content-separator-color, color-mix(in srgb, currentColor 18%, transparent));
  /* Dock colour = the browser frame colour (sampled by Dock.sys.mjs, with
     theme variables as a fallback) */
  --dd-fill: var(--dd-bg, var(--lwt-accent-color, var(--toolbar-bgcolor, #1c1b22)));

  position: relative;
  /* Must sit above the page so the corner pieces are not hidden by it
     (raised further at runtime if Firefox stacks the page higher). */
  z-index: 5;
  width: max(var(--dd-dock-pref), calc(var(--dd-btn) + var(--dd-gutter, 14px)));
  padding: 0;
  align-items: center;
  background: var(--dd-fill);
  border: 0;
  color: var(--lwt-text-color, var(--toolbar-color, #fbfbfe));
}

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
/* The top corner's line sits 1px above the dock, exactly on the toolbar's
   bottom line, so the two join instead of running side by side. */
#dockdragon-dock::before { top: 0; }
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

#dockdragon-dock[position="left"]::before { border-top-left-radius: var(--dd-radius); clip-path: inset(-1px 0 0 -1px); }
#dockdragon-dock[position="left"]::after { border-bottom-left-radius: var(--dd-radius); clip-path: inset(0 0 -1px -1px); }
#dockdragon-dock[position="right"]::before { border-top-right-radius: var(--dd-radius); clip-path: inset(-1px -1px 0 0); }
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
  padding: 0 4px;
  box-sizing: border-box;
  border-radius: 8px;
  background: #e5242c;
  color: #fff;
  font: 700 10px/16px system-ui, sans-serif;
  text-align: center;
  box-shadow: 0 0 0 2px var(--dd-fill);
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
@keyframes dd-spin { to { --dd-angle: 360deg; } }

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
  animation: dd-spin 4s linear infinite; /* easy knob: rotation speed */
}
#dd-pin[open] { display: flex; }
#dd-pin.dd-wide { width: 1040px; }
#dd-pin .dd-form { flex: 0 1 480px; min-width: 0; overflow: auto; }

/* Injections: three buttons, and the side panel they open */
#dd-pin .dd-inj-row { display: flex; gap: 8px; }
#dd-pin .dd-inj { flex: 1; padding: 8px 6px; }
#dd-pin .dd-inj.dd-filled::after { content: " ●"; color: #2ee66b; }
#dd-pin .dd-inj[aria-pressed="true"] {
  outline: 2px solid var(--focus-outline-color, #0061e0);
  outline-offset: -2px;
}
#dd-pin .dd-side {
  flex: 1 1 560px;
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
#dd-pin .dd-field { display: flex; flex-direction: column; gap: 6px; }
#dd-pin input[type="text"], #dd-pin select {
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, currentColor 25%, transparent);
  border-radius: 8px;
  background: color-mix(in srgb, currentColor 7%, transparent);
  color: inherit;
  font: inherit;
}
#dd-pin input[type="text"]:focus, #dd-pin select:focus {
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
#dd-pin .dd-mode-desc { margin: 0; }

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
