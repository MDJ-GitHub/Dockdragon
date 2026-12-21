// Privacy settings Dockdragon starts with. They are set on Firefox's DEFAULT
// pref branch while the browser starts, so no Mozilla file is changed and
// about:config still lets you override any of them (a value you set yourself
// always wins). Switch the whole set off with dockdragon.privacy.defaults=false.
//
// - Opt-out signals: Global Privacy Control (Sec-GPC header and
//   navigator.globalPrivacyControl) and Do Not Track.
// - Fingerprinting: Firefox's own fingerprinting protection, with canvas and
//   audio read-back randomised per site. This is the light version; full
//   resistFingerprinting (UTC time zone, fixed window size...) is not used.
//   Sites that read pixels back from a canvas (image editors, some captchas)
//   may notice the noise: turn it off per site in about:config by removing
//   +CanvasRandomization from the overrides pref, or switch it off for all.

const PREFS = [
  ["privacy.globalprivacycontrol.enabled", true],
  ["privacy.globalprivacycontrol.functionality.enabled", true],
  ["privacy.donottrackheader.enabled", true],
  ["privacy.fingerprintingProtection", true],
  ["privacy.fingerprintingProtection.overrides", "+AudioContext,+CanvasRandomization"],
];

export const PrivacyDefaults = {
  apply() {
    try {
      if (!Services.prefs.getBoolPref("dockdragon.privacy.defaults", true)) {
        return;
      }
      const branch = Services.prefs.getDefaultBranch("");
      for (const [name, value] of PREFS) {
        try {
          if (typeof value === "boolean") {
            branch.setBoolPref(name, value);
          } else {
            branch.setStringPref(name, value);
          }
        } catch (e) {
          console.warn("[Dockdragon] could not set the default of", name, e);
        }
      }
    } catch (e) {
      console.warn("[Dockdragon] privacy defaults not applied", e);
    }
  },
};
