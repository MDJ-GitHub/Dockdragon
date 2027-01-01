// Unread Reminder: at fixed times of the system clock (every N minutes counted
// from midnight, e.g. 06:00, 06:30), one desktop notification listing the dock
// apps that have unread items. Muted and disabled apps are left out. The pref
// dockdragon.unreadReminder.minutes is 0 when it is off.
import { clearInterval, clearTimeout, setInterval, setTimeout } from "resource://gre/modules/Timer.sys.mjs";
import { Badges } from "resource:///modules/dockdragon/Badges.sys.mjs";
import { Store } from "resource:///modules/dockdragon/Store.sys.mjs";
import { Mute } from "resource:///modules/dockdragon/Mute.sys.mjs";

const PREF = "dockdragon.unreadReminder.minutes";
const minutes = () => Services.prefs.getIntPref(PREF, 0);

let timer = 0;
let lastSlot = "";
let wakeTimer = 0;
const WAKE_DELAY = 20000; // the apps need a moment to reconnect and count again

// After the computer wakes up: one reminder of what is unread.
const wake = {
  observe() {
    clearTimeout(wakeTimer);
    wakeTimer = setTimeout(() => {
      if (minutes() > 0) {
        lastSlot = slot(); // a reminder time right now must not notify twice
        remind();
      }
    }, WAKE_DELAY);
  },
};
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

const CHOICES = [
  [0, "Off"], [10, "Every 10 minutes"], [30, "Every 30 minutes"], [60, "Every hour"],
  [120, "Every 2 hours"], [180, "Every 3 hours"], [240, "Every 4 hours"],
  [300, "Every 5 hours"], [360, "Every 6 hours"],
];

// The minute we are in, if it is one of the reminder times; otherwise "".
function slot() {
  const now = new Date();
  const sinceMidnight = now.getHours() * 60 + now.getMinutes();
  return minutes() > 0 && sinceMidnight % minutes() === 0 ? `${now.toDateString()} ${sinceMidnight}` : "";
}

// The clock is looked at often instead of waiting one long time, so sleep or a
// changed system time cannot shift the reminders.
function check() {
  const now = slot();
  if (now && now !== lastSlot) {
    lastSlot = now;
    remind();
  }
}

function schedule() {
  clearInterval(timer);
  lastSlot = slot(); // switching it on never notifies right away
  timer = minutes() > 0 ? setInterval(check, 10000) : 0;
}

export const UnreadReminder = {
  choices: CHOICES,

  init() {
    if (!started) {
      started = true;
      schedule();
      Services.obs.addObserver(wake, "wake_notification");
    }
  },

  minutes,

  label() {
    const m = minutes();
    return m > 0 ? `Unread Reminder (${m < 60 ? `${m} mins` : `${m / 60} ${m === 60 ? "hour" : "hours"}`})` : "Unread Reminder";
  },

  set(value) {
    Services.prefs.setIntPref(PREF, value);
    schedule();
  },
};
