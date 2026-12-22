export class DockdragonHubChild extends JSWindowActorChild {
  handleEvent() {
    const win = this.contentWindow;
    Cu.exportFunction(
      (method, params) =>
        new win.Promise((resolve, reject) => {
          this.sendQuery("Rpc", { method, params }).then(resolve, () => reject("engine error"));
        }),
      win,
      { defineAs: "ddHubRpc" }
    );
    Cu.exportFunction(url => this.sendAsyncMessage("Open", { url }), win, {
      defineAs: "ddHubNavigate",
    });
  }
}
