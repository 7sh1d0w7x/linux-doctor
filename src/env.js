// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Environment compatibility layer.
 *
 * `LINVISOR_*` is the new primary namespace. `LINUX_DOCTOR_*` remains a
 * read-only fallback so existing shell profiles, systemd units and desktop
 * launchers keep working through the rename. New writes should use the
 * primary namespace.
 */

export function envValue(name, fallback) {
  const primary = process.env[`LINVISOR_${name}`];
  if (primary !== undefined) return primary;
  const legacy = process.env[`LINUX_DOCTOR_${name}`];
  return legacy !== undefined ? legacy : fallback;
}

export function legacyEnvValue(name, fallback) {
  return process.env[`LINUX_DOCTOR_${name}`] ?? fallback;
}

export function hasEnv(name) {
  return process.env[`LINVISOR_${name}`] !== undefined
    || process.env[`LINUX_DOCTOR_${name}`] !== undefined;
}
