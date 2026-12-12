// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Where LinVisor keeps its files, following the XDG Base Directory spec.
 * Every path honors its per-tool env override first (LINVISOR_CONFIG,
 * LINVISOR_HISTORY, LINVISOR_PLUGINS, LINVISOR_CACHE), then the matching
 * XDG_* variable, then the spec default under $HOME. The old
 * LINUX_DOCTOR_* names and ~/.config/linux-doctor paths remain readable for
 * upgrades; writes go to the new locations.
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { envValue, hasEnv } from "./env.js";

const home = () => homedir() || ".";
const APP = "linvisor";
const LEGACY = "linux-doctor";

const xdgBase = (name, fallback) => process.env[name] || join(home(), fallback);

/** ~/.config/linvisor/config.json */
export function configFile() {
  const override = envValue("CONFIG");
  if (override) return override;
  return join(xdgBase("XDG_CONFIG_HOME", ".config"), APP, "config.json");
}

/** Old ~/.config/linvisor/config.json, only when no explicit override. */
export function legacyConfigFile() {
  if (hasEnv("CONFIG")) return null;
  return join(xdgBase("XDG_CONFIG_HOME", ".config"), LEGACY, "config.json");
}

/** ~/.local/share/linvisor/history.json */
export function historyFile() {
  const override = envValue("HISTORY");
  if (override) return override;
  return join(xdgBase("XDG_DATA_HOME", join(".local", "share")), APP, "history.json");
}

/** Old ~/.local/share/linvisor/history.json, only without an override. */
export function legacyHistoryFile() {
  if (hasEnv("HISTORY")) return null;
  return join(xdgBase("XDG_DATA_HOME", join(".local", "share")), LEGACY, "history.json");
}

/** ~/.config/linvisor/checks/ — drop-in plugin checks */
export function pluginDir() {
  const override = envValue("PLUGINS");
  if (override) return override;
  const primary = join(xdgBase("XDG_CONFIG_HOME", ".config"), APP, "checks");
  const legacy = join(xdgBase("XDG_CONFIG_HOME", ".config"), LEGACY, "checks");
  if (!existsSync(primary) && existsSync(legacy)) return legacy;
  return primary;
}

/** Old ~/.config/linvisor/checks dir, for diagnostics/migration tests. */
export function legacyPluginDir() {
  if (hasEnv("PLUGINS")) return null;
  return join(xdgBase("XDG_CONFIG_HOME", ".config"), LEGACY, "checks");
}

/** ~/.cache/linvisor/ — check result cache */
export function cacheDir() {
  const override = envValue("CACHE");
  if (override) return override;
  return join(xdgBase("XDG_CACHE_HOME", ".cache"), APP);
}
