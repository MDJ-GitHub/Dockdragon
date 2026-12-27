// Unread Reminder: every N minutes, one desktop notification listing the dock
// apps that have unread items. Muted and disabled apps are left out. The pref
// dockdragon.unreadReminder.minutes is 0 when it is off.
import { clearInterval, setInterval } from "resource://gre/modules/Timer.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { Mute } from "resource:///modules/dockdragon/Mute.sys.mjs";
import { DoNotDisturb } from "resource:///modules/dockdragon/DoNotDisturb.sys.mjs";

const PREF = "dockdragon.unreadReminder.minutes";
const minutes = () => Services.prefs.getIntPref(PREF, 0);

let timer = 0;
let started = false;
let name = "";

function remind() {
  try {
    const unread = Store.apps
      .filter(app => !app.disabled && !Mute.isMuted(app.id) && Badges.get(app.id) > 0)
      .map(app => [app.name, Badges.get(app.id)]);
    if (!unread.length) {
      return;
    }
    const alerts = Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService);
    if (name) {
      alerts.closeAlert(name);
    }
    name = `dockdragon-unread-${Date.now()}`; // a new name, so it pops up again
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(
      name,
      "chrome://branding/content/icon64.png",
      `You have ${unread.reduce((sum, [, n]) => sum + n, 0)} unread`,
      unread.map(([app, n]) => `${app}: ${n}`).join(", ")
    );
    alerts.showAlert(alert);
  } catch (e) {
    console.error("[Dockdragon] unread reminder failed", e);
  }
}

function schedule() {
  clearInterval(timer);
  timer = minutes() > 0 ? setInterval(remind, minutes() * 60000) : 0;
}

export const UnreadReminder = {
  init() {
    if (!started) {
      started = true;
      schedule();
    }
  },

  isOn: () => minutes() > 0,

  label: () => (minutes() > 0 ? `Unread Reminder (${minutes()} min)` : "Unread Reminder"),

  // Menu item: on -> off; off -> ask for the number of minutes.
  async toggle(win) {
    let next = 0;
    if (!this.isOn()) {
      const choice = await DoNotDisturb.askDuration(win, {
        title: "Unread Reminder",
        sub: "A notification lists your unread dock apps every so often.",
        forever: false,
        initial: 30,
      });
      if (!choice) {
        return;
      }
      next = choice.minutes;
    }
    Services.prefs.setIntPref(PREF, next);
    schedule();
  },
};
