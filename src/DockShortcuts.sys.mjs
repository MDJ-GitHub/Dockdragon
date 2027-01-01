// Alt+1 … Alt+9, then Alt+0: open the dock apps, counted from top to bottom
// (apps inside a closed Dock Group count too; hidden ones do not).
export const DockShortcuts = {
  attach(win, list) {
    win.addEventListener(
      "keydown",
      e => {
        // e.code is the physical key, so it also works on an AZERTY keyboard.
        // (AltGr arrives as Ctrl+Alt and is left alone.)
        const digit = /^Digit(\d)$/.exec(e.code);
        if (!digit || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) {
          return;
        }
        const apps = [...list.querySelectorAll("[data-app-id]")].filter(
          b => !b.hidden && !b.closest(".ddg[hidden]")
        );
        const button = apps[(Number(digit[1]) || 10) - 1];
        if (button) {
          e.preventDefault();
          e.stopPropagation();
          button.click();
        }
      },
      true
    );
  },
};
