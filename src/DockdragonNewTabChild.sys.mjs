// Exports the few functions the new tab page needs (see newtab/bridge.js).
// Arguments and answers are plain strings, numbers and booleans.
export class DockdragonNewTabChild extends JSWindowActorChild {
  handleEvent() {
    const win = this.contentWindow;
    const ask = (name, data) =>
      new win.Promise((resolve, reject) => {
        this.sendQuery(name, data).then(resolve, () => reject("request failed"));
      });
    const give = (name, fn) => Cu.exportFunction(fn, win, { defineAs: name });
    this.sendAsyncMessage("Icon");
    give("ddNtFetch", (url, max) => ask("Fetch", { url, max }));
    give("ddNtImage", url => ask("Image", { url }));
    give("ddNtOpenTab", url => this.sendAsyncMessage("OpenTab", { url }));
  }
}
