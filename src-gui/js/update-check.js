/* === Update indicator (opt-in) ===
   The desktop tray already knows when a release exists; the dashboard did not.
   This is an outbound request, so it is **off by default**: nothing is sent
   unless the user either turns on "check automatically" or runs the manual
   command. Never automatic on the static --html export (init.js only calls this
   on the live path). Any failure is silent: a version check must never take the
   dashboard down with it.

   Data sent: the HTTP request itself (source IP, User-Agent, Accept header).
   No findings, no hostname, no identifiers. */
const UPDATE_SETTING = "linuxDoctor.autoUpdateCheck";
let currentVersion = "";

function setUpdateVersion(v) {
  currentVersion = String(v || "").replace(/^v/, "");
}

function autoUpdateEnabled() {
  try {
    return localStorage.getItem(UPDATE_SETTING) === "1";
  } catch {
    return false; // private mode / storage disabled: stay off
  }
}

function setAutoUpdate(on) {
  try {
    localStorage.setItem(UPDATE_SETTING, on ? "1" : "0");
  } catch {
    /* storage unavailable: the setting simply does not persist */
  }
}

function versionParts(v) {
  return String(v || "")
    .replace(/^v/, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

function isNewerVersion(candidate, current) {
  const a = versionParts(candidate);
  const b = versionParts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

async function fetchLatestRelease() {
  try {
    const r = await fetch("https://api.github.com/repos/7sh1d0w7x/linux-doctor/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (!r.ok) return null;
    const j = await r.json();
    const version = String(j.tag_name || "").replace(/^v/, "");
    if (!version) return null;
    return { version, url: j.html_url };
  } catch {
    return null;
  }
}

/**
 * Add the "vX.Y.Z available" chip when there is a newer release. Returns
 * "newer" | "current" | "unknown" so the manual command can report something.
 */
async function showUpdateIndicator(version) {
  const current = String(version || currentVersion || "").replace(/^v/, "");
  if (!current) return "unknown";
  const latest = await fetchLatestRelease();
  if (!latest) return "unknown";
  if (!isNewerVersion(latest.version, current)) return "current";
  const info = document.querySelector(".sysinfo");
  if (!info || info.querySelector(".updatechip")) return "newer";
  const a = document.createElement("a");
  a.className = "updatechip";
  a.href = latest.url;
  a.target = "_blank";
  a.rel = "noopener";
  a.title = "A newer release is available";
  a.textContent = "v" + latest.version + " available";
  info.appendChild(document.createTextNode(" · "));
  info.appendChild(a);
  return "newer";
}

/** Called on every live render; does nothing unless the user opted in. */
async function maybeAutoCheck(version) {
  setUpdateVersion(version);
  if (!autoUpdateEnabled()) return "off";
  return showUpdateIndicator(currentVersion);
}

/** Explicit user action: one request, with feedback either way. */
async function manualUpdateCheck() {
  const result = await showUpdateIndicator(currentVersion);
  if (result === "current") showToast("\u2713 You are on the latest version");
  else if (result === "newer") showToast("\u2191 A newer release is available");
  else if (result === "unknown") showToast("\u26a0\ufe0f Could not check for updates");
  return result;
}

/** Palette toggle: the only way the automatic check gets switched on. */
function toggleAutoUpdateCheck() {
  const next = !autoUpdateEnabled();
  setAutoUpdate(next);
  showToast(next ? "\u2713 Automatic update check on (one GitHub request per load)" : "Automatic update check off");
  return next;
}
