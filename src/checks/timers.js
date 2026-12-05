// SPDX-License-Identifier: GPL-3.0-or-later
import { lines, plural, shq } from "../utils.js";
import { defineCheck } from "./define.js";
import { finding } from "../findings.js";

/**
 * Scheduled tasks (systemd timers). The classic silent failure is a timer
 * that is enabled but never fires — backups "just stop". We look for enabled
 * timers with no last run and no next elapse, which means the schedule is
 * broken; disabled timers also show n/a and are explicitly excluded via
 * `systemctl is-enabled`. Reads only.
 */

export const timers = defineCheck({
  id: "timers",
  title: "Scheduled tasks (systemd timers)",
  category: "software",
  async run(ctx) {
    const findings = [];

    const res = await ctx.run("systemctl list-timers --all --no-pager --plain 2>/dev/null");
    if (res.missing || !res.ok) {
      findings.push(finding({
        severity: "info",
        code: "timers/skipped",
        title: "Timer check skipped",
        detail: "`systemctl` is not available (this is not a systemd system), so timers could not be checked.",
        evidence: res.missing ? "systemctl: not found" : "systemctl: failed",
        fix: null,
        confidence: "high",
      }));
      return findings;
    }

    const raw = lines(res.stdout);
    if (raw.length < 2) return findings;

    // Column start offsets come from the header line: systemd pads the header
    // and the rows to the same fixed widths, so slicing beats splitting on
    // whitespace (a short PASSED value like "-" glues itself to UNIT with a
    // single space and would shift every column after it).
    const offsets = [];
    for (const m of raw[0].matchAll(/\S+/g)) offsets.push(m.index);
    if (offsets.length < 6) return findings; // unexpected layout — stay silent
    const col = (row, i) => (i + 1 < offsets.length ? row.slice(offsets[i], offsets[i + 1]) : row.slice(offsets[i])).trim();

    // Missing values print as "-" (or "n/a" on some systemd versions).
    const missing = /^(?:n\/a|-)$/;
    const broken = [];
    let unknown = 0;
    for (const l of raw.slice(1)) {
      const unit = col(l, 4);
      if (!unit.endsWith(".timer")) continue;
      if (!missing.test(col(l, 0)) || !missing.test(col(l, 2))) continue;
      // Enabled but never fired and not scheduled = broken schedule.
      // (Disabled timers also show "-" and are perfectly fine.)
      const en = await ctx.run(`systemctl is-enabled ${shq(unit)} 2>/dev/null`);
      const enState = en.stdout.trim();
      // is-enabled exits 1 for disabled/masked, but still prints the state.
      // Only an empty result with a failed command is truly unknown.
      if (!en.ok && enState === "") { unknown += 1; continue; }
      if (enState !== "enabled") continue;
      // …unless it cannot run at all, by design. dnf-makecache.timer on an
      // immutable (atomic) system is the common case: systemctl status says
      // "Condition: start condition unmet", so it will never fire no matter
      // what the user does. That is not a schedule to repair.
      const cond = await ctx.run(`systemctl show ${shq(unit)} -p ConditionResult --value 2>/dev/null`);
      if (cond.ok && cond.stdout.trim() === "no") continue;
      broken.push(unit);
    }

    if (broken.length > 0) {
      findings.push(finding({
        severity: "medium",
        code: "timers/broken",
        title: `${plural(broken.length, "scheduled task")} enabled but never running`,
        detail: `These timers are enabled but have never fired and are not scheduled to run: ${broken.map((u) => `\`${u}\``).join(", ")}. A timer in this state silently never runs — a common reason backups \"just stop\".`,
        evidence: broken.join("\n"),
        fix: `Inspect one with \`systemctl status ${broken[0]}\` and \`journalctl -u ${broken[0]} -b\`, then re-arm it with \`sudo systemctl restart ${broken[0]}\` (use \`systemctl --user ...\` for user timers).`,
        confidence: "medium",
      }));
    } else if (unknown > 0) {
      findings.push(finding({
        severity: "info",
        code: "timers/skipped",
        title: "Some scheduled tasks could not be verified",
        detail: `${unknown} timer(s) looked enabled but never fired, and their enabled/condition state could not be read. This is not a clean schedule check.`,
        evidence: `${unknown} timer(s) unreadable`,
        fix: "Run `systemctl list-timers --all` and `systemctl is-enabled <unit>` manually for the listed timers.",
        confidence: "medium",
      }));
    } else {
      findings.push(finding({
        severity: "info",
        code: "timers/ok",
        title: "Scheduled tasks look healthy",
        detail: "All enabled timers are scheduled to run.",
        evidence: `${plural(raw.length - 2, "timer")} listed`,
        fix: null,
        confidence: "high",
      }));
    }
    return findings;
  },
});
