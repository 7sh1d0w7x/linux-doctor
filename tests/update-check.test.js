// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * The version check is an outbound request, so its defaults matter:
 * no request unless the user opted in, and a manual check that always works.
 * All network here is mocked; these tests never leave the process.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function load({ store = {}, release = { tag_name: "v0.9.1", html_url: "https://example.test/v0.9.1" }, fail = null } = {}) {
  const calls = [];
  const ctx = vm.createContext({
    console,
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    showToast: () => {},
    document: { querySelector: () => null, createElement: () => ({ appendChild() {} }) },
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      if (fail === "throw") throw new Error("offline");
      if (fail === "http") return { ok: false, status: 500, json: async () => ({}) };
      if (fail === "json") return { ok: true, json: async () => ({ nope: true }) };
      return { ok: true, json: async () => release };
    },
  });
  const src = readFileSync(join(ROOT, "src-gui", "js", "update-check.js"), "utf8");
  vm.runInContext(
    `${src}
     ;globalThis.__api = { isNewerVersion, autoUpdateEnabled, setAutoUpdate, maybeAutoCheck, manualUpdateCheck, setUpdateVersion };`,
    ctx,
  );
  return { api: ctx.__api, calls, store };
}

test("update-check: compares numerically, not as strings", () => {
  const { api } = load();
  assert.equal(api.isNewerVersion("0.10.0", "0.9.0"), true, "0.10 is newer than 0.9");
  assert.equal(api.isNewerVersion("0.9.1", "0.9.0"), true);
  assert.equal(api.isNewerVersion("0.9.0", "0.9.0"), false);
  assert.equal(api.isNewerVersion("0.9.0", "0.10.0"), false);
  assert.equal(api.isNewerVersion("v1.0.0", "0.99.9"), true);
  assert.equal(api.isNewerVersion("0.9", "0.9.0"), false, "a short version is not newer");
});

test("update-check: automatic checking is off unless the user opted in", async () => {
  const { api, calls } = load();
  assert.equal(api.autoUpdateEnabled(), false);
  assert.equal(await api.maybeAutoCheck("0.9.0"), "off");
  assert.equal(calls.length, 0, "default dashboard load must make no request");
});

test("update-check: opting in makes the automatic check run once, for the current version", async () => {
  const { api, calls } = load();
  api.setAutoUpdate(true);
  assert.equal(api.autoUpdateEnabled(), true);
  assert.equal(await api.maybeAutoCheck("0.9.0"), "newer");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /api\.github\.com\/repos\/7sh1d0w7x\/linux-doctor\/releases\/latest/);
  assert.match(String(calls[0].opts?.headers?.Accept || ""), /github/);
});

test("update-check: the manual action calls the API and reports the result", async () => {
  const { api, calls } = load();
  api.setUpdateVersion("0.9.0");
  assert.equal(await api.manualUpdateCheck(), "newer");
  assert.equal(calls.length, 1);
});

test("update-check: an up-to-date version reports current, not newer", async () => {
  const { api } = load({ release: { tag_name: "v0.9.0", html_url: "x" } });
  api.setUpdateVersion("0.9.0");
  assert.equal(await api.manualUpdateCheck(), "current");
});

test("update-check: offline and malformed responses are unknown, never a throw", async () => {
  for (const fail of ["throw", "http", "json"]) {
    const { api } = load({ fail });
    api.setUpdateVersion("0.9.0");
    assert.equal(await api.manualUpdateCheck(), "unknown", `fail=${fail}`);
  }
});

test("update-check: the setting persists through localStorage only", async () => {
  const { api, store } = load();
  api.setAutoUpdate(true);
  assert.equal(store["linuxDoctor.autoUpdateCheck"], "1");
  api.setAutoUpdate(false);
  assert.equal(store["linuxDoctor.autoUpdateCheck"], "0");
});

test("update-check: the static export path cannot start the automatic check", () => {
  // The export branch sets the version for the manual command but must never
  // call maybeAutoCheck; grep is a blunt but direct guard against a regression.
  const init = readFileSync(join(ROOT, "src-gui", "js", "init.js"), "utf8");
  const staticBranch = init.slice(init.indexOf("if (STATIC_DATA)"), init.indexOf("if (STATIC_DATA)") + 400);
  assert.match(staticBranch, /setUpdateVersion/);
  assert.doesNotMatch(staticBranch, /maybeAutoCheck/);
});
