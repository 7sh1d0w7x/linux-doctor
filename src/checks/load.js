// SPDX-License-Identifier: GPL-3.0-or-later
import { lines, num, plural } from "../utils.js";

import { defineCheck } from "./define.js";
import { finding } from "../findings.js";
import { detectContainer } from "./shared.js";

/** Parse one PSI file: "some avg10=12.34 ..." → number, or null. */
function parsePressure(text) {
  const m = /some\s+avg10=([0-9.]+)/.exec(String(text || ""));
  return m ? num(m[1]) : null;
}

async function readPressure(ctx) {
  const names = ["cpu", "io", "memory"];
  const commands = {
    cpu: "cat /proc/pressure/cpu 2>/dev/null",
    io: "cat /proc/pressure/io 2>/dev/null",
    memory: "cat /proc/pressure/memory 2>/dev/null",
  };
  const results = await Promise.all(names.map((n) => ctx.run(commands[n])));
  const out = {};
  names.forEach((n, i) => {
    if (results[i].ok) {
      const v = parsePressure(results[i].stdout);
      if (v !== null) out[n] = v;
    }
  });
  return out;
}

export const load = defineCheck({
  id: "load",
  title: "CPU load",
  category: "system",
  async run(ctx) {
    const findings = [];
    const t = ctx.thresholds;

    // /proc/loadavg is not namespaced: inside a container it is the HOST's load
    // average, while nproc reports the container's CPUs. Comparing the two
    // invents an overloaded system out of an idle container — all five test
    // images did it — so the check says so and stays quiet there.
    const { inContainer, virtType } = await detectContainer(ctx);
    if (inContainer) {
      findings.push(finding({
        severity: "info",
        code: "load/skipped",
        title: "CPU load check skipped (container)",
        detail: "This looks like a container, and `/proc/loadavg` inside one is the host's load average, not this container's. Comparing it against the container's CPU count would invent an overloaded system, so the check stays quiet. Run it on the host for a real number.",
        evidence: `container detected: ${virtType && virtType !== "none" ? virtType : "container marker"}`,
        fix: null,
        confidence: "high",
      }));
      return findings;
    }

    const [loadRes, nprocRes] = await Promise.all([ctx.run("cat /proc/loadavg"), ctx.run("nproc")]);
    if (!loadRes.ok || !nprocRes.ok) return findings;

    const fields = lines(loadRes.stdout)[0]?.split(/\s+/) || [];
    const load1 = num(fields[0]);
    const cpus = num(nprocRes.stdout);
    if (cpus === 0 || load1 === 0) return findings;

    const ratio = load1 / cpus;
    if (ratio < t.loadWarnRatio) return findings;

    if (ratio < t.loadHighRatio) {
      findings.push(finding({
        severity: "info",
        code: "load/busy",
        title: "Load is elevated but not critical",
        detail: `Load average is ${load1.toFixed(2)} on ${plural(cpus, "core")}. The system is working and still has headroom, but load also counts I/O wait — check CPU and disk if it feels slow.`,
        evidence: `load average: ${fields.join(" ")}`,
        fix: null,
        confidence: "high",
      }));
      return findings;
    }

    // Load average counts runnable tasks AND tasks in uninterruptible sleep, so
    // a high number is not proof of CPU saturation. PSI says which resource
    // (CPU, I/O, memory) is actually stalling tasks. Without it, keep the
    // symptom but do not name a cause.
    const psi = await readPressure(ctx);
    const available = Object.entries(psi);
    const floor = t.loadPsiFloor ?? 5;
    const significant = available.filter(([, v]) => v >= floor).sort((a, b) => b[1] - a[1]);
    const evidence = `load average: ${fields.join(" ")}\ncores: ${cpus}` +
      (available.length ? `\nPSI some avg10: ${available.map(([n, v]) => `${n} ${v.toFixed(2)}%`).join(", ")}` : "\nPSI: unavailable");
    const severity = ratio >= t.loadCriticalRatio ? "high" : "medium";

    if (available.length === 0 || (significant.length === 0 && available.length < 3)) {
      findings.push(finding({
        severity,
        code: "load/overloaded",
        title: "System load is high",
        detail: `The 1-minute load average is ${load1.toFixed(2)} on a system with ${plural(cpus, "CPU core")}. Load average counts both runnable tasks and tasks in uninterruptible sleep, so it cannot tell CPU contention from I/O or memory stalls. PSI (${available.length ? "only partly readable" : "unavailable"}) does not let us separate them.`,
        evidence,
        fix: "Check both CPU and I/O: `ps aux --sort=-%cpu | head` and `ps -eo state,pid,args | awk '$1 ~ /D/'`; `dmesg | tail` often names the blocked device.",
        confidence: "medium",
      }));
      return findings;
    }

    if (significant.length === 0) {
      findings.push(finding({
        severity: "info",
        code: "load/busy",
        title: "Load average is high but no stall is visible",
        detail: `Load average is ${load1.toFixed(2)} on ${plural(cpus, "core")}, but PSI shows no significant CPU, I/O or memory stall (all below ${floor}%). Load can count short-lived runnable tasks; check again if the desktop feels slow.`,
        evidence,
        fix: null,
        confidence: "high",
      }));
      return findings;
    }

    const names = significant.map(([n]) => n);
    const top = names[0];
    const multiple = names.length > 1;
    const title = multiple
      ? "System load is high from mixed pressure"
      : top === "cpu"
        ? "CPU is overloaded"
        : top === "io"
          ? "System load is high from I/O wait"
          : "System load is high from memory pressure";
    const pressureText = significant.map(([n, v]) => `${n} ${v.toFixed(2)}%`).join(", ");
    const detail = multiple
      ? `The 1-minute load average is ${load1.toFixed(2)} on ${plural(cpus, "CPU core")}. PSI shows more than one resource stalling tasks: ${pressureText}. The load number alone cannot tell you which one to fix.`
      : top === "cpu"
        ? `The 1-minute load average is ${load1.toFixed(2)} on ${plural(cpus, "CPU core")}, and PSI confirms CPU pressure (some avg10=${psi.cpu.toFixed(2)}%). Processes are waiting for CPU time, which makes the whole desktop feel slow.`
        : top === "io"
          ? `The 1-minute load average is ${load1.toFixed(2)} on ${plural(cpus, "CPU core")}, but PSI shows the stall is I/O (some avg10=${psi.io.toFixed(2)}%), not CPU saturation. Tasks are waiting on storage or a network mount.`
          : `The 1-minute load average is ${load1.toFixed(2)} on ${plural(cpus, "CPU core")}, but PSI shows memory pressure (some avg10=${psi.memory.toFixed(2)}%), not CPU saturation. Tasks are waiting for reclaim or swap.`;
    const fix = multiple
      ? "Start with `vmstat 1 5` to see whether CPU, memory or I/O is busy, then follow the `ps` or `free` check for that resource."
      : top === "cpu"
        ? "Find the process using the most CPU with `ps aux --sort=-%cpu | head` and close or restart it. Common culprits: browsers with many tabs, video encoding, or runaway processes."
        : top === "io"
          ? "Find processes in uninterruptible I/O wait with `ps -eo state,pid,args | awk '$1 ~ /D/'` and check `dmesg | tail`; a failing disk or a slow network mount is common."
          : "Check `free -h` and close memory-heavy apps; if swap is on a disk, sustained memory pressure also causes I/O wait.";
    findings.push(finding({
      severity,
      code: "load/overloaded",
      title,
      detail,
      evidence,
      fix,
      confidence: "high",
    }));
    return findings;
  },
});
