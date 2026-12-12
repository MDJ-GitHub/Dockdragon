const HTML_NS = "http://www.w3.org/1999/xhtml";

export const Dock = {
  attach(win) {
    const doc = win.document;
    if (doc.documentElement.getAttribute("windowtype") !== "navigator:browser") {
      return;
    }
    if (doc.getElementById("dockdragon-dock")) {
      return;
    }
    const container = doc.getElementById("browser");
    if (!container) {
      console.error("[Dockdragon] #browser container not found");
      return;
    }

    const dock = doc.createXULElement("vbox");
    dock.id = "dockdragon-dock";
    dock.setAttribute(
      "style",
      "width:56px; background:#1f1f2b; padding:8px 0; align-items:center;"
    );

    const plus = doc.createElementNS(HTML_NS, "button");
    plus.textContent = "+";
    plus.setAttribute(
      "style",
      "width:36px; height:36px; border-radius:50%; font-size:20px;"
    );
    plus.addEventListener("click", () =>
      console.log("[Dockdragon] + clicked (pin dialog goes here)")
    );
    dock.appendChild(plus);

    container.appendChild(dock);
    console.log("[Dockdragon] dock attached");
  },
};
