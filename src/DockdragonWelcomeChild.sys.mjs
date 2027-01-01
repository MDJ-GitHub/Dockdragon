// Exports the one function the welcome page needs.
export class DockdragonWelcomeChild extends JSWindowActorChild {
  handleEvent() {
    Cu.exportFunction(() => this.sendAsyncMessage("Start"), this.contentWindow, {
      defineAs: "ddWelcomeStart",
    });
  }
}
