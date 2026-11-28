// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * inotify limits: `fs.inotify.max_user_watches` and `max_user_instances` are
 * per-UID ceilings that almost nobody knows about. When they are reached, file
 * watchers stop working silently — an editor stops noticing saves, a sync
 * client stops uploading, a dev server stops rebuilding — and nothing in the
 * logs says why.
 *
 * **The measurement is approximate, in both directions.** The kernel's real
 * accounting lives in a `user_struct` and is not exposed; all we can see is
 * `/proc/<pid>/fdinfo`. From that:
 *
 *  - a descriptor duplicated with dup() or inherited across fork() is another
 *    fdinfo file for the same kernel instance, so the same instance and its
 *    watches are counted again — an overcount;
 *  - an instance with no watches has no `inotify wd:` lines at all, so it is
 *    invisible to the watch scan and is estimated from the `anon_inode:inotify`
 *    fd links instead — and those fd links are counted per descriptor too;
 *  - processes of the same UID that are hidden by hidepid, a PID namespace, or
 *    a sandbox are not visible — an undercount.
 *
 * There is no safe deduplication available in userspace: fdinfo carries no
 * instance id, and two independent instances watching the same directory emit
 * identical `wd:1` lines. Merging them by content would undercount real usage.
 * So this check reports an observed estimate, never an exact per-user figure,
 * and grades it at most medium. It does not tell anyone to raise a kernel limit
 * on the strength of the estimate alone.
 *
 * Scope: processes whose `/proc/<pid>` owner equals the invoking numeric
 * effective UID, because the limits are per UID. The kernel charges an instance
 * to `current_euid()` in `current_user_ns()` at creation
 * (`fs/notify/inotify/inotify_user.c`), and charges the instance's watches to
 * that same ucounts. `/proc/<pid>` reports the process's current effective UID
 * (`task_dump_owner()` in `fs/proc/base.c`), so the two agree only while the
 * process keeps the credentials it had when the instance was created. A
 * credential change after creation, a descriptor passed to another user, or a
 * different user namespace breaks that correspondence: see the limitations
 * below. Running as root measures root's processes, not every session on the
 * machine.
 *
 * Not the kernel's counter: a process that changes EUID after creating an
 * instance is attributed to its new owner here but still charged to the old one
 * by the kernel; `SCM_RIGHTS` can move an instance to a process with another
 * UID; and a user namespace has its own accounting. These are documented
 * under-counts/over-counts, not something this check can correct in userspace.
 */
import { lines } from "../utils.js";
import { defineCheck } from "./define.js";
import { finding } from "../findings.js";

const MAX_WATCHES = "cat /proc/sys/fs/inotify/max_user_watches 2>/dev/null";
const MAX_INSTANCES = "cat /proc/sys/fs/inotify/max_user_instances 2>/dev/null";
const MAX_EVENTS = "cat /proc/sys/fs/inotify/max_queued_events 2>/dev/null";

// The fdinfo/fd globs for one UID. Built by concatenation rather than a template
// literal so the shell substitutions are obvious and the command-quoting lint
// stays meaningful.
// `ps -u` is a procps-ism that BusyBox rejects. `find -user` takes a numeric
// UID on both GNU and BusyBox find, and matches the owner of `/proc/<pid>`,
// which is the process's effective UID (task_dump_owner()). Numeric matching
// also avoids the username truncation that `ps -o user=` would introduce.
const OWN_FDINFO =
  '$(find /proc -maxdepth 1 -type d -user "$(id -u)" -name \'[0-9]*\' 2>/dev/null | sed \'s|$|/fdinfo/*|\')';
const OWN_FDS =
  '$(find /proc -maxdepth 1 -type d -user "$(id -u)" -name \'[0-9]*\' 2>/dev/null | sed \'s|$|/fd/*|\')';

// No pipe to `wc`: a pipeline returns wc's status and turns a permission error
// into "0", which is exactly the false-healthy this check must not produce.
// grep's own status is kept (0 match, 1 no match, 2 error), stderr is merged so
// errors are countable, and the counting happens in JS.
const WATCH_LINES = "grep -h '^inotify wd:' /dev/null " + OWN_FDINFO + " 2>&1";
const WATCHED_FDS = "grep -l '^inotify wd:' /dev/null " + OWN_FDINFO + " 2>&1";
const FDS = "ls -l /dev/null " + OWN_FDS + " 2>&1";

function count(text, re) {
  return lines(text).filter((l) => re.test(l)).length;
}

export function limitOf(res) {
  const n = Number(String(res?.stdout || "").trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

export const PARSERS = {
  watches: (text) => count(text, /^inotify wd:/),
  watchedFds: (text) => count(text, /^\/proc\/\d+\/fdinfo\//),
  inotifyFds: (text) => count(text, /anon_inode:inotify/),
  denied: (text) => count(text, /permission denied/i),
  races: (text) => count(text, /no such file|no such process|no such device/i),
};

export const inotify = defineCheck({
  id: "inotify",
  title: "File watcher limits (inotify)",
  category: "system",
  async run(ctx) {
    // Two preconditions that make a zero meaningful. Without them, "0 watches"
    // may just mean "could not look".
    const finder = await ctx.run("command -v find 2>/dev/null");
    if (!finder.ok || !finder.stdout.trim()) {
      return [finding({
        severity: "info",
        code: "inotify/skipped",
        title: "Inotify usage could not be measured",
        detail: "`find` is not available, so this user's processes cannot be enumerated and inotify usage cannot be observed.",
        evidence: "find: not found",
        fix: null,
        confidence: "high",
      })];
    }
    const readable = await ctx.run("test -r /proc/self/fdinfo 2>/dev/null && echo ok");
    if (!readable.ok || !readable.stdout.includes("ok")) {
      return [finding({
        severity: "info",
        code: "inotify/skipped",
        title: "Inotify usage could not be measured",
        detail: "`/proc/self/fdinfo` is not readable (hidepid, a sandbox, or a restricted PID namespace), so there is no reliable way to see this user's inotify instances.",
        evidence: "/proc/self/fdinfo: not readable",
        fix: null,
        confidence: "high",
      })];
    }

    const [wRes, iRes, eRes] = await Promise.all([ctx.run(MAX_WATCHES), ctx.run(MAX_INSTANCES), ctx.run(MAX_EVENTS)]);
    const maxWatches = limitOf(wRes);
    const maxInstances = limitOf(iRes);
    if (maxWatches === null && maxInstances === null) return [];

    const [watchRes, watchedRes, fdsRes] = await Promise.all([
      ctx.run(WATCH_LINES),
      ctx.run(WATCHED_FDS),
      ctx.run(FDS),
    ]);

    if (watchRes.timedOut || watchedRes.timedOut || fdsRes.timedOut) {
      return [finding({
        severity: "info",
        code: "inotify/skipped",
        title: "Inotify usage could not be measured",
        detail: "Scanning this user's `/proc` entries timed out, so the observation is incomplete and no usage claim is made.",
        evidence: "fdinfo scan: timed out",
        fix: null,
        confidence: "high",
      })];
    }

    const all = [watchRes.stdout, watchedRes.stdout, fdsRes.stdout].join("\n");
    const denied = PARSERS.denied(all);
    const races = PARSERS.races(all);

    const watches = PARSERS.watches(watchRes.stdout);
    const watchedFds = PARSERS.watchedFds(watchedRes.stdout);
    const inotifyFds = PARSERS.inotifyFds(fdsRes.stdout);

    // Exit 2 from grep/ls can mean two very different things: a permission
    // problem (the observation is blocked) or a process that exited between the
    // glob and the read (an ordinary race, not a failure). Only the first stops
    // a zero from being trustworthy; racing entries just make the estimate less
    // complete.
    const permissionProblems = denied > 0;
    const sawNothing = watches === 0 && watchedFds === 0 && inotifyFds === 0;
    if (sawNothing && permissionProblems) {
      return [finding({
        severity: "info",
        code: "inotify/skipped",
        title: "Inotify usage could not be measured",
        detail: "Every `/proc` entry this user's processes exposed was unreadable, so a zero reading would be a guess rather than a measurement.",
        evidence: `permission errors: ${denied}`,
        fix: null,
        confidence: "high",
      })];
    }
    if (sawNothing) return [];

    // Instances: watched descriptors plus descriptors that point at an inotify
    // instance with no watches. Both are descriptor counts, not instance counts.
    const instances = Math.max(watchedFds, inotifyFds);
    const zeroWatch = Math.max(0, inotifyFds - watchedFds);
    // Only permission limits make the observation partial. A process that exits
    // between the glob and the read is an ordinary race, not a restricted view;
    // treating every race as "partial" produced a permanent info finding on a
    // healthy machine.
    const partial = permissionProblems;

    const approx =
      "This is an observed estimate, not the kernel's per-user counter: a descriptor duplicated with dup() or inherited across a fork is counted once per descriptor, and instances with no watches are estimated from their fd links. It can be too high or too low.";
    const partialNote = partial
      ? " Some `/proc` entries were unreadable, which makes it less reliable still."
      : "";

    const findings = [];
    const warn = ctx.thresholds.inotifyWarnRatio ?? 0.8;

    // Severity is capped at medium on purpose: an estimate can be inflated by
    // duplicated descriptors, and a false "high" is how a report teaches people
    // to ignore it. The text says what was observed, not what the kernel knows.
    const grade = (ratio) => (ratio >= warn ? "medium" : null);

    if (maxWatches !== null) {
      const ratio = watches / maxWatches;
      const severity = grade(ratio);
      if (severity) {
        findings.push(finding({
          severity,
          code: "inotify/watches-low",
          title: `Inotify watches observed at ${Math.round(ratio * 100)}% (${watches} of ${maxWatches})`,
          detail: `About ${watches.toLocaleString("en-US")} of this user's ${maxWatches.toLocaleString("en-US")} inotify watches were observed in use. When the real limit is reached, new file watchers fail with ENOSPC and programs stop noticing changes — an editor stops reacting to saves, a sync client stops uploading — usually with no message anywhere. ${approx}${partialNote}`,
          evidence: `max_user_watches=${maxWatches} · observed ${watches} (${Math.round(ratio * 100)}%) · ${partial ? "partial scan" : "full scan"}${zeroWatch ? ` · ${zeroWatch} descriptor(s) without watches` : ""}`,
          fix: `Confirm the count before changing anything: the estimate can be inflated by duplicated descriptors. To see which processes hold the watches, look at \`grep -c '^inotify wd:' /proc/*/fdinfo/* 2>/dev/null | sort -t: -k2 -rn | head\` and close what you do not need. Raise \`fs.inotify.max_user_watches\` only after confirming the pressure is real; the estimate alone is not enough.`,
          confidence: "low",
        }));
      }
    }

    if (maxInstances !== null) {
      const ratio = instances / maxInstances;
      const severity = grade(ratio);
      if (severity) {
        findings.push(finding({
          severity,
          code: "inotify/instances-low",
          title: `Inotify instances observed at ${Math.round(ratio * 100)}% (${instances} of ${maxInstances})`,
          detail: `About ${instances} of this user's ${maxInstances} inotify instances were observed. ${zeroWatch ? `${zeroWatch} of them (by descriptor count) have no watches. ` : ""}${approx}${partialNote}`,
          evidence: `max_user_instances=${maxInstances} · observed ${instances} (${Math.round(ratio * 100)}%) · watched fds ${watchedFds}, inotify fds ${inotifyFds}${partial ? " · partial scan" : ""}`,
          fix: `Find the processes holding them before changing limits: \`ls -l /proc/*/fd/* 2>/dev/null | grep -c anon_inode:inotify\` per process, then close what you do not need. Raising \`fs.inotify.max_user_instances\` before confirming the count can hide a leak.`,
          confidence: "low",
        }));
      }
    }

    // A partial observation below the threshold is not a healthy result: say
    // that the measurement was incomplete, without penalising the score (info).
    if (findings.length === 0 && partial) {
      findings.push(finding({
        severity: "info",
        code: "inotify/partial",
        title: "Inotify usage could only be partly observed",
        detail: `Some of this user's /proc entries were unreadable, so the observed ${watches} watch(es) and ${instances} instance(s) are an incomplete picture. No usage claim is made from it. ${partialNote.trim()}`,
        evidence: `permission errors: ${denied} · races: ${races} · observed ${watches} watch(es), ${instances} instance(s)`,
        fix: null,
        confidence: "high",
      }));
    }

    return findings;
  },
});
