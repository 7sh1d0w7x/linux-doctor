// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Config file (~/.config/linvisor/config.json, override with
 * LINVISOR_CONFIG). Shared by the ignore list and the threshold tuning;
 * loading is centralized here so no other module parses the file itself.
 * Config is a bonus, never a dependency: if the file cannot be read, the
 * defaults apply.
 */
import { readFileSync } from "node:fs";

import { configFile, legacyConfigFile } from "./paths.js";
import { envValue } from "./env.js";

export { configFile };

let warnedCorrupt = false;

/** Load the config file. Never throws; returns {} when missing or corrupt. */
export function loadConfig(file = configFile()) {
  let target = file;
  let raw;
  try {
    raw = readFileSync(target, "utf8");
  } catch {
    // First run after the rename: read the old file so ignores, thresholds and
    // the license key survive until the next write migrates them. An explicit
    // test/tool path must not silently fall back to the user's real config.
    if (target !== configFile()) return {};
    const legacy = legacyConfigFile();
    if (!legacy || legacy === target) return {};
    target = legacy;
    try {
      raw = readFileSync(target, "utf8");
    } catch {
      return {};
    }
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    // Corrupt config used to vanish into defaults without a word, taking the
    // user's ignore list, thresholds and license key with it. Say so once.
    if (!warnedCorrupt) {
      warnedCorrupt = true;
      console.error(`linvisor: ignoring corrupt config file (${target}) — fix or delete it`);
    }
    return {};
  }
}

/**
 * The configured Pro license key: env override wins, then the config file.
 * Lives here (not in license.js) so the optional Pro module can receive it
 * as part of the injected core API without an import cycle.
 */
export function configuredKey() {
  const cfg = loadConfig();
  return envValue("LICENSE") || cfg.licenseKey || null;
}
