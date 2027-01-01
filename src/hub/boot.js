// Runs before the first paint: on the very first start, hide the interface at
// once so only space shows. emailclient.js (loaded later) does the rest.
try {
  const unset = k => !JSON.parse(localStorage.getItem(k));
  if (unset("ec.welcome") && unset("ec.intro")) {
    document.body.classList.add("fr");
  }
} catch (e) {}
