// Calendar reminders of the Hub, shown with Done and Snooze buttons. mailcore
// decides when they are due (every half hour until Done); this only shows them.
const ICON = "chrome://browser/content/dockdragon-hub/emailclienticon.png";

const shown = new Map(); // key -> name of its notification on screen
let serial = 0;
let call = null; // (method, params) => parsed engine reply
let open = null;

const service = () => Cc["@mozilla.org/alerts-service;1"].getService(Ci.nsIAlertsService);

const button = (action, title) => ({
  QueryInterface: ChromeUtils.generateQI(["nsIAlertAction"]),
  action,
  title,
  iconURL: "",
  navigate: null,
  windowsSystemActivationType: false,
  opaqueRelaunchData: "",
});

async function answer(key, action) {
  try {
    const reply = await call("calendar_ack", { key, action });
    if (!reply.ok) {
      console.warn("[Dockdragon] reminder answer refused", reply.error);
    }
  } catch (e) {
    console.warn("[Dockdragon] reminder answer not saved", e);
  }
}

function clicked(key, action) {
  if (action === "dd-done") {
    answer(key, "done");
  } else if (action === "dd-snooze") {
    answer(key, "snooze");
  } else {
    open(); // the text was clicked: show the Hub, keep reminding
  }
}

function show(key, item) {
  try {
    const alerts = service();
    // Take the last one away and use a new name, so Windows pops it up again
    // instead of quietly replacing it.
    if (shown.has(key)) {
      alerts.closeAlert(shown.get(key));
    }
    const name = `dockdragon-hub-cal-${key}-${++serial}`;
    shown.set(key, name);
    const alert = Cc["@mozilla.org/alert-notification;1"].createInstance(Ci.nsIAlertNotification);
    alert.init(name, ICON, item.title, item.message, true);
    try {
      alert.actions = [button("dd-done", "Done"), button("dd-snooze", "Snooze")];
    } catch (e) {
      console.error("[Dockdragon] no notification buttons", e);
    }
    if (alerts.showAlertWithCallbacks) {
      alerts.showAlertWithCallbacks(alert, {
        QueryInterface: ChromeUtils.generateQI(["nsIAlertCallbacks"]),
        onAlertClick: action => clicked(key, action?.action),
        onAlertShow() {},
        onAlertDismissedFromForeground() {},
        onAlertClosed() {},
        onAlertFinished() {},
        onAlertSettings() {},
        onAlertDisable() {},
        onAlertDisableWhenClosed() {},
      });
    } else {
      alerts.showAlert(alert, (subject, topic) => {
        if (topic === "alertclickcallback") {
          clicked(key, subject?.QueryInterface(Ci.nsIAlertAction).action);
        }
      });
    }
  } catch (e) {
    console.error("[Dockdragon] reminder failed", e);
  }
}

export const HubReminders = {
  // Called on every poll with the reminders the engine says are due.
  update(due, rpc, openHub) {
    call = rpc;
    open = openHub;
    for (const item of due) {
      show(item.key, item);
    }
  },

  reset() {
    for (const name of shown.values()) {
      service().closeAlert(name);
    }
    shown.clear();
  },
};
