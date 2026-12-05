// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectDistro } from "../src/distro.js";
import { loadThresholds } from "../src/thresholds.js";
import { ssh } from "../src/checks/ssh.js";
import { snap } from "../src/checks/snap.js";
import { zram } from "../src/checks/zram.js";
import { locales } from "../src/checks/locales.js";
import { autologin } from "../src/checks/autologin.js";
import { fstrim } from "../src/checks/fstrim.js";
import { kernel } from "../src/checks/kernel.js";
import { network } from "../src/checks/network.js";
import { inotify, PARSERS } from "../src/checks/inotify.js";
import { score } from "../src/history.js";
import { gpuErrors } from "../src/checks/gpu-errors.js";
import { maxMapCount } from "../src/checks/max-map-count.js";
import { services } from "../src/checks/services.js";
import { ostree } from "../src/checks/ostree.js";

function stubCtx(map, osRelease = { id: "bazzite", id_like: "fedora" }) {
  return {
    dist: detectDistro(osRelease),
    thresholds: loadThresholds({}),
    run: async (cmd) => {
      const entry = map[cmd];
      if (entry === undefined) return { ok: false, code: 1, stdout: "", stderr: "" };
      return { ok: true, code: 0, stdout: entry, stderr: "" };
    },
  };
}

const SSH_CFG = "grep -rhE '^\\s*(PermitRootLogin|PasswordAuthentication)\\s+' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/ 2>/dev/null";

test("ssh: silent when no SSH server is installed", async () => {
  const ctx = stubCtx({});
  assert.deepEqual(await ssh.run(ctx), []);
});

test("ssh: root login with password is high severity", async () => {
  const ctx = stubCtx({
    "systemctl is-active sshd 2>/dev/null": "active",
    [SSH_CFG]: "PermitRootLogin yes\nPasswordAuthentication yes\n",
  });
  const findings = await ssh.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "high");
  assert.match(findings[0].code, /ssh\/root-password/);
});

test("ssh: root login key-only still allows password mode is medium", async () => {
  const ctx = stubCtx({
    "systemctl is-active sshd 2>/dev/null": "active",
    [SSH_CFG]: "PermitRootLogin yes\nPasswordAuthentication no\n",
  });
  const findings = await ssh.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].code, /ssh\/root-login/);
});

test("ssh: last drop-in wins (prohibit-password overrides earlier yes)", async () => {
  const ctx = stubCtx({
    "systemctl is-active sshd 2>/dev/null": "active",
    [SSH_CFG]: "PermitRootLogin yes\nPermitRootLogin prohibit-password\n",
  });
  const findings = await ssh.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /ssh\/ok/);
});

test("ssh: sane config (or defaults) is informational", async () => {
  const ctx = stubCtx({ "systemctl is-active sshd 2>/dev/null": "active" });
  const findings = await ssh.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /ssh\/ok/);
});

test("snap: silent when snap is not installed", async () => {
  const ctx = stubCtx({});
  assert.deepEqual(await snap.run(ctx), []);
});

test("snap: pending refreshes with an active timer are informational", async () => {
  const ctx = stubCtx({
    "command -v snap 2>/dev/null": "/usr/bin/snap",
    "snap refresh --list 2>/dev/null": "Name          Version   Rev    Publisher     Notes\ncore20        2/2026    2285   canonical**    -\nfirefox       140/2026  3797   mozilla       -\n",
    "systemctl list-timers snapd.* --no-pager 2>/dev/null": "NEXT                         LEFT       LAST                         PASSED    UNIT\nMon 2026-08-24 00:00:00 UTC  4 days     N/A                          N/A       snapd.refresh.timer",
  });
  const findings = await snap.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /snap\/pending/);
});

test("snap: a large backlog is medium severity", async () => {
  const ctx = stubCtx({
    "command -v snap 2>/dev/null": "/usr/bin/snap",
    "snap refresh --list 2>/dev/null": "Name          Version   Rev    Publisher\ncore20        1\ncore22        1\nfirefox       1\nspotify       1\nvlc           1\ngimp          1\n",
    "systemctl list-timers snapd.* --no-pager 2>/dev/null": "NEXT  LAST  UNIT\nMon 2026-08-24 00:00:00 UTC N/A  snapd.refresh.timer",
  });
  const findings = await snap.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
});

test("snap: disabled refresh timer is flagged even with zero pending", async () => {
  const ctx = stubCtx({
    "command -v snap 2>/dev/null": "/usr/bin/snap",
    "snap refresh --list 2>/dev/null": "",
    "snap list 2>/dev/null": "Name  Version  Rev  Tracking\nfirefox 140 3797 latest/stable",
  });
  const findings = await snap.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].code, /snap\/no-timer/);
});

test("zram: healthy zram is informational", async () => {
  const ctx = stubCtx({
    "cat /proc/sys/vm/swappiness": "60",
    "swapon --show --bytes": "NAME       TYPE      SIZE        USED      PRIO\n/dev/zram0 partition 8388608000 1048576000 100",
  });
  const findings = await zram.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /zram\/ok/);
});

test("zram: compressed swap nearly full is medium", async () => {
  const ctx = stubCtx({
    "cat /proc/sys/vm/swappiness": "60",
    "swapon --show --bytes": "NAME       TYPE      SIZE        USED      PRIO\n/dev/zram0 partition 8388608000 7717519360 100",
  });
  const findings = await zram.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].code, /zram\/full/);
});

test("zram: no zram but very high swappiness is informational", async () => {
  const ctx = stubCtx({
    "cat /proc/sys/vm/swappiness": "100",
  });
  const findings = await zram.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /zram\/swappiness/);
});

test("zram: no zram and sane swappiness is silent", async () => {
  const ctx = stubCtx({ "cat /proc/sys/vm/swappiness": "60" });
  assert.deepEqual(await zram.run(ctx), []);
});

test("locales: broken locale is medium", async () => {
  const ctx = stubCtx({
    "env -u LC_ALL locale 2>&1": "locale: Cannot set LC_CTYPE to default locale: No such file or directory\nLANG=en_US.UTF-8\nLC_ALL=\n",
  });
  const findings = await locales.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].code, /locales\/broken/);
});

test("locales: healthy locale is silent", async () => {
  const ctx = stubCtx({
    "env -u LC_ALL locale 2>&1": "LANG=en_US.UTF-8\nLC_CTYPE=\"en_US.UTF-8\"\nLC_ALL=\n",
  });
  assert.deepEqual(await locales.run(ctx), []);
});

// The check greps widely and decides in JS, so the raw matches include things
// that are not autologin: commented examples that ship in the default GDM
// config, an explicit `false`, and a bare `[Autologin]` section header. All
// three used to be reported as "Automatic login is enabled".
const AUTOLOGIN_GREP =
  "grep -rEn 'AutomaticLoginEnable|AutologinUser|autologin-user|\\[Autologin\\]|^[[:space:]]*User[[:space:]]*=' /etc/gdm /etc/gdm3 /etc/sddm.conf /etc/sddm.conf.d/ /etc/lightdm/ /etc/lxdm/ 2>/dev/null";

// Debian/Ubuntu/Mint keep the GDM config in /etc/gdm3 (Red Hat uses /etc/gdm),
// so a check that only listed /etc/gdm never read an enabled autologin there.
test("autologin: the Debian GDM path (/etc/gdm3) is read", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]:
      "/etc/gdm3/daemon.conf:3:AutomaticLoginEnable=true\n/etc/gdm3/daemon.conf:4:AutomaticLogin=jane\n",
  });
  const findings = await autologin.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
});

// The file Debian ships is full of commented examples, including
// "#  AutomaticLoginEnable = true". Adding the path is only safe together with
// the comment filter above.
test("autologin: the commented example in Debian's daemon.conf is not enabled", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]: "/etc/gdm3/daemon.conf:10:#  AutomaticLoginEnable = true\n/etc/gdm3/daemon.conf:11:#  AutomaticLogin = user1\n",
  });
  assert.deepEqual(await autologin.run(ctx), []);
});

test("autologin: enabled automatic login is medium", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]: "/etc/sddm.conf.d/autologin.conf:3:AutologinUser=jane\n",
  });
  const findings = await autologin.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].code, /security\/autologin/);
});

test("autologin: a commented example is not enabled", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]: "/etc/gdm/custom.conf:12:# AutomaticLoginEnable=true\n",
  });
  assert.deepEqual(await autologin.run(ctx), []);
});

test("autologin: an explicit false is not enabled", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]: "/etc/gdm/custom.conf:12:AutomaticLoginEnable=false\n",
  });
  assert.deepEqual(await autologin.run(ctx), []);
});

test("autologin: a bare [Autologin] section header sets nothing", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]: "/etc/sddm.conf.d/autologin.conf:1:[Autologin]\n",
  });
  assert.deepEqual(await autologin.run(ctx), []);
});

test("autologin: SDDM User= inside an [Autologin] section is medium", async () => {
  const ctx = stubCtx({
    [AUTOLOGIN_GREP]:
      "/etc/sddm.conf.d/autologin.conf:1:[Autologin]\n/etc/sddm.conf.d/autologin.conf:2:User=jane\n",
  });
  const findings = await autologin.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].evidence, /User=jane/);
});

test("autologin: no autologin config is silent", async () => {
  const ctx = stubCtx({});
  assert.deepEqual(await autologin.run(ctx), []);
});
test("fstrim: weekly timer enabled is informational", async () => {
  const ctx = stubCtx({
    "lsblk -dno NAME,ROTA 2>/dev/null": "sda 1\nnvme0n1 0\n",
    "systemctl is-enabled fstrim.timer 2>/dev/null": "enabled\n",
    "systemctl show fstrim.timer -p LastTriggerUSec --value 2>/dev/null": "Mon 2026-08-17 00:12:44 EEST\n",
  });
  const findings = await fstrim.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /fstrim\/ok$/);
});

test("fstrim: continuous discard mount covers without a timer", async () => {
  const ctx = stubCtx({
    "lsblk -dno NAME,ROTA 2>/dev/null": "nvme0n1 0\n",
    "systemctl is-enabled fstrim.timer 2>/dev/null": "disabled\n",
    "findmnt -no OPTIONS -t ext4,xfs,btrfs,f2fs 2>/dev/null": "rw,relatime,discard=async,ssd\n",
  });
  const findings = await fstrim.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info");
  assert.match(findings[0].code, /discard/);
});

test("fstrim: HDD-only system stays silent", async () => {
  const ctx = stubCtx({
    "lsblk -dno NAME,ROTA 2>/dev/null": "sda 1\nsdb 1\n",
  });
  assert.deepEqual(await fstrim.run(ctx), []);
});

test("fstrim: SSD with no TRIM mechanism is medium with an enable fix", async () => {
  const ctx = stubCtx({
    "lsblk -dno NAME,ROTA 2>/dev/null": "nvme0n1 0\nsda 1\n",
    "systemctl is-enabled fstrim.timer 2>/dev/null": "disabled\n",
  });
  const findings = await fstrim.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].fix, /systemctl enable --now fstrim\.timer/);
});

test("fstrim: zram/loop ROTA=0 devices are not treated as SSDs", async () => {
  const ctx = stubCtx({ "lsblk -dno NAME,ROTA 2>/dev/null": "zram0 0\nloop0 0\n" });
  const findings = await fstrim.run(ctx);
  assert.equal(findings.length, 0, "no trimmable storage means TRIM is not applicable");
});

test("zram: substantial compressed swap in use is described honestly, not called healthy", async () => {
  // 4.6 GiB of 7.7 GiB is 60%: normal over a long uptime, so the severity must
  // not be inflated (that would be grading by distance from normal). But
  // "healthy" hides that the kernel is compressing a lot of memory and the
  // machine can feel slow because of it, and says nothing about what to do.
  const ctx = stubCtx({
    "cat /proc/sys/vm/swappiness": "60",
    "swapon --show --bytes": "NAME       TYPE      SIZE        USED      PRIO\n/dev/zram0 partition 8271224832 4939212390 100",
  });
  const findings = await zram.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, "info", "60% is not a risk level; do not inflate it");
  assert.ok(!/healthy/i.test(findings[0].title), `do not call 60% occupancy healthy: ${findings[0].title}`);
  assert.match(findings[0].detail, /processes|cache|reclaimable|compressing/i, "point at what is actionable");
});

// ---------------------------------------------------------------- kernel taint --

const KERNEL = "cat /proc/sys/kernel/tainted 2>/dev/null";

test("kernel: a clean kernel produces no finding", async () => {
  assert.deepEqual(await kernel.run(stubCtx({ [KERNEL]: "0\n" })), []);
});

test("kernel: an unreadable taint file stays silent", async () => {
  assert.deepEqual(await kernel.run(stubCtx({})), [], "absence of the file is not a taint");
  assert.deepEqual(await kernel.run(stubCtx({ [KERNEL]: "not-a-number\n" })), []);
});

test("kernel: the proprietary bit is decoded", async () => {
  const f = (await kernel.run(stubCtx({ [KERNEL]: "1\n" })))[0];
  assert.equal(f.code, "kernel/tainted");
  assert.equal(f.severity, "info", "an NVIDIA desktop is not a fault");
  assert.match(f.evidence, /proprietary module loaded/);
  assert.equal(f.fix, null);
});

test("kernel: several flags are all named, out-of-tree included", async () => {
  // 1 (proprietary) | 12 (out-of-tree, 4096) | 13 (unsigned, 8192)
  const f = (await kernel.run(stubCtx({ [KERNEL]: String(1 + 4096 + 8192) + "\n" })))[0];
  assert.match(f.evidence, /proprietary module loaded/);
  assert.match(f.evidence, /out-of-tree module/);
  assert.match(f.evidence, /unsigned module/);
  assert.match(f.title, /3 flags/);
});

test("kernel: a bit newer than the table is reported by number, not dropped", async () => {
  const f = (await kernel.run(stubCtx({ [KERNEL]: String(1 << 25) + "\n" })))[0];
  assert.match(f.evidence, /unknown taint bit 25/);
});

// ---------------------------------------------------------------- conntrack --

const NET_BASE = {
  "command -v ip 2>/dev/null": "/usr/sbin/ip\n",
  "ip -brief addr show 2>/dev/null": "wlan0            UP             192.168.1.5/24\n",
  "ip route show default 2>/dev/null": "default via 192.168.1.1 dev wlan0 proto dhcp metric 600\n",
  "getent ahostsv4 kernel.org 2>&1 | head -1": "151.101.1.69     STREAM kernel.org\n",
};

test("network: no conntrack module is silence, not a finding", async () => {
  const findings = await network.run(stubCtx(NET_BASE));
  assert.deepEqual(findings.map((f) => f.code), ["network/ok"]);
});

test("network: a conntrack table at 85% is medium", async () => {
  const findings = await network.run(stubCtx({
    ...NET_BASE,
    "cat /proc/sys/net/netfilter/nf_conntrack_count 2>/dev/null": "87040\n",
    "cat /proc/sys/net/netfilter/nf_conntrack_max 2>/dev/null": "102400\n",
  }));
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "network/conntrack");
  assert.equal(findings[0].severity, "medium");
  assert.match(findings[0].title, /85% full/);
  assert.match(findings[0].evidence, /count=87040 .*max=102400/);
});

test("network: a conntrack table at 96% is high", async () => {
  const findings = await network.run(stubCtx({
    ...NET_BASE,
    "cat /proc/sys/net/netfilter/nf_conntrack_count 2>/dev/null": "98304\n",
    "cat /proc/sys/net/netfilter/nf_conntrack_max 2>/dev/null": "102400\n",
  }));
  assert.equal(findings[0].code, "network/conntrack");
  assert.equal(findings[0].severity, "high");
});

// ------------------------------------------------------------------ inotify --
// The check reports an *observed estimate*: duplicated descriptors inflate it,
// zero-watch instances are estimated from fd links, and unreadable procfs must
// never read as healthy. These pin each of those cases.

function ok(stdout, code = 0) {
  return { ok: code === 0, code, stdout, stderr: "" };
}

function inoCtx(opts = {}) {
  const {
    max = 1000, maxi = 100, maxq = 16384,
    watches = "", watched = "", fds = "",
    watchCode = watches ? 0 : 1, watchedCode = watched ? 0 : 1, fdsCode = fds ? 0 : 1,
    ps = true, readable = true, timedOut = false,
  } = opts;
  return {
    dist: detectDistro({ id: "fedora" }),
    thresholds: loadThresholds({}),
    run: async (cmd) => {
      if (cmd.includes("command -v find")) return ps ? ok("/usr/bin/find\n") : { ok: false, code: 127, stdout: "" };
      if (cmd.includes("test -r /proc/self/fdinfo")) return readable ? ok("ok\n") : { ok: false, code: 1, stdout: "" };
      if (cmd.includes("max_user_watches")) return ok(`${max}\n`);
      if (cmd.includes("max_user_instances")) return ok(`${maxi}\n`);
      if (cmd.includes("max_queued_events")) return ok(`${maxq}\n`);
      if (timedOut) return { ok: false, code: 1, stdout: "", stderr: "", timedOut: true };
      if (cmd.includes("grep -h '^inotify wd:'")) return { ok: watchCode === 0, code: watchCode, stdout: watches, stderr: "" };
      if (cmd.includes("grep -l '^inotify wd:'")) return { ok: watchedCode === 0, code: watchedCode, stdout: watched, stderr: "" };
      if (cmd.includes("ls -l")) return { ok: fdsCode === 0, code: fdsCode, stdout: fds, stderr: "" };
      return { ok: false, code: 1, stdout: "", stderr: "" };
    },
  };
}

const wd = (n = 1) => Array.from({ length: n }, () => "inotify wd:1 ino:2 sdev:3 mask:4").join("\n") + (n ? "\n" : "");
const fdPath = (pid, fd) => `/proc/${pid}/fdinfo/${fd}`;

test("inotify: a healthy machine is silent", async () => {
  assert.deepEqual(await inotify.run(inoCtx({ watches: wd(100), watched: fdPath(10, 3) + "\n", fds: "[...] anon_inode:inotify\n" })), []);
});

test("inotify: 80% observed is medium with low confidence and no sysctl command", async () => {
  const f = (await inotify.run(inoCtx({ watches: wd(800), watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n" })))[0];
  assert.equal(f.code, "inotify/watches-low");
  assert.equal(f.severity, "medium");
  assert.equal(f.confidence, "low");
  assert.match(f.title, /80%/);
  assert.doesNotMatch(f.fix, /sysctl -w/, "an estimate must not prescribe raising the limit");
  assert.match(f.detail, /duplicated|inherited/);
});

test("inotify: an estimate is never graded high, even at 99%", async () => {
  const f = (await inotify.run(inoCtx({ watches: wd(990), watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n" })))[0];
  assert.equal(f.severity, "medium", "an approximate count cannot claim exhaustion");
});

test("inotify: four duplicate descriptors count four times, and say so", async () => {
  // One instance, one watch, four fds (dup) — the audit reproduction.
  const f = (await inotify.run(inoCtx({ max: 4, watches: wd(4), watched: [1, 2, 3, 4].map((n) => fdPath(10, n)).join("\n") + "\n", fds: "anon_inode:inotify\n".repeat(4) })))[0];
  assert.equal(f.code, "inotify/watches-low");
  assert.match(f.title, /4 of 4/);
  assert.equal(f.confidence, "low");
  assert.match(f.detail, /descriptor duplicated with dup\(\) or inherited/);
});

test("inotify: two independent instances with wd:1 are not merged", async () => {
  // Identical watch descriptors from different instances must both count; naive
  // dedupe by (pid, wd) or content would hide real usage.
  const f = (await inotify.run(inoCtx({ max: 2, watches: wd(1) + wd(1), watched: fdPath(10, 3) + "\n" + fdPath(11, 3) + "\n", fds: "anon_inode:inotify\n".repeat(2) })))[0];
  assert.match(f.title, /2 of 2/);
  assert.match(f.evidence, /observed 2/);
});

test("inotify: an instance with no watches is counted from fd links", async () => {
  const f = (await inotify.run(inoCtx({ maxi: 2, watches: "", watched: "", fds: "anon_inode:inotify\n".repeat(2) })))[0];
  assert.equal(f.code, "inotify/instances-low");
  assert.match(f.detail, /no watches/);
  assert.match(f.evidence, /inotify fds 2/);
});

test("inotify: permission-denied collection is a skip, never a healthy zero", async () => {
  const denied = "grep: /proc/10/fdinfo/3: Permission denied\n";
  const f = (await inotify.run(inoCtx({ watches: denied, watched: denied, fds: "ls: cannot access '/proc/10/fd': Permission denied\n", watchCode: 2, watchedCode: 2, fdsCode: 2 })))[0];
  assert.equal(f.code, "inotify/skipped");
  assert.equal(f.severity, "info");
  assert.match(f.detail, /unreadable/);
});

test("inotify: a partial scan keeps the finding but marks it partial", async () => {
  const denied = "grep: /proc/10/fdinfo/9: Permission denied\n";
  const f = (await inotify.run(inoCtx({ max: 1000, watches: wd(900) + denied, watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n", watchCode: 2 })))[0];
  assert.equal(f.code, "inotify/watches-low");
  assert.equal(f.severity, "medium");
  assert.match(f.detail, /unreadable/);
  assert.match(f.evidence, /partial scan/);
});

test("inotify: an empty successful observation is silence, not a skip", async () => {
  assert.deepEqual(await inotify.run(inoCtx({ watches: "", watched: "", fds: "" })), []);
});

test("inotify: a timed-out scan is a skip", async () => {
  const f = (await inotify.run(inoCtx({ timedOut: true })))[0];
  assert.equal(f.code, "inotify/skipped");
  assert.match(f.detail, /timed out/);
});

test("inotify: no find or no readable procfs is a skip, not zero usage", async () => {
  assert.equal((await inotify.run(inoCtx({ ps: false })))[0].code, "inotify/skipped");
  assert.equal((await inotify.run(inoCtx({ readable: false })))[0].code, "inotify/skipped");
});

test("inotify: below the threshold there is no finding", async () => {
  assert.deepEqual(await inotify.run(inoCtx({ watches: wd(799), watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n" })), []);
});

test("inotify: partial visibility below the threshold is info, not silence", async () => {
  const denied = "grep: /proc/10/fdinfo/9: Permission denied\n";
  const f = (await inotify.run(inoCtx({ max: 1000, watches: wd(100) + denied, watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n", watchCode: 2 })))[0];
  assert.equal(f.code, "inotify/partial");
  assert.equal(f.severity, "info", "limited permissions must not cost score");
  assert.equal(score([f]), 100, "an info finding is free");
  assert.match(f.detail, /incomplete/);
});

test("inotify: a race during the scan is not a partial observation", async () => {
  // A process that exits between the glob and the read is normal; it must not
  // produce a permanent info finding on a healthy machine.
  const race = "grep: /proc/99/fdinfo/3: No such file or directory\n";
  assert.deepEqual(await inotify.run(inoCtx({ max: 1000, watches: wd(10) + race, watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n", watchCode: 2 })), []);
});

test("inotify: zero-watch descriptors are not double-counted", async () => {
  // 5 inotify fds, 2 of them watched → 5 instances, 3 without watches. The
  // estimate must not add watched + all fds.
  const f = (await inotify.run(inoCtx({ maxi: 5, watches: wd(2), watched: fdPath(10, 3) + "\n" + fdPath(11, 3) + "\n", fds: "anon_inode:inotify\n".repeat(5) })))[0];
  assert.equal(f.code, "inotify/instances-low");
  assert.match(f.evidence, /observed 5 /);
  assert.match(f.detail, /3 of them/);
});

test("inotify: enumeration is numeric EUID, never a username", async () => {
  const cmds = [];
  const ctx = inoCtx({ max: 1000, watches: wd(10), watched: fdPath(10, 3) + "\n", fds: "anon_inode:inotify\n" });
  const inner = ctx.run;
  ctx.run = async (cmd) => { cmds.push(cmd); return inner(cmd); };
  await inotify.run(ctx);
  assert.ok(cmds.some((c) => c.includes('find /proc') && c.includes('-user "$(id -u)"')), "numeric effective UID");
  assert.ok(!cmds.some((c) => c.includes("id -un")), "a truncated username must never decide visibility");
});

test("inotify: the parsers count what they claim, and nothing else", () => {
  const mixed = "inotify wd:1 ino:2\ninotify wd:2 ino:3\n/proc/10/fdinfo/3\n/proc/11/fdinfo/4\nanon_inode:inotify\ngrep: /proc/9/fdinfo/1: Permission denied\nls: cannot access '/proc/9/fd/1': No such file or directory\n";
  assert.equal(PARSERS.watches(mixed), 2);
  assert.equal(PARSERS.watchedFds(mixed), 2);
  assert.equal(PARSERS.inotifyFds(mixed), 1);
  assert.equal(PARSERS.denied(mixed), 1);
  assert.equal(PARSERS.races(mixed), 1);
});

// --------------------------------------------------------------- gpu errors --

function gpuCtx(journal, dmesg = "", { bin = true } = {}) {
  return {
    dist: detectDistro({ id: "bazzite", id_like: "fedora" }),
    thresholds: loadThresholds({}),
    run: async (cmd) => {
      if (cmd === "journalctl -k -n0 >/dev/null 2>&1" || cmd === "dmesg >/dev/null 2>&1") {
        return bin ? { ok: true, code: 0, stdout: "", stderr: "" } : { ok: false, code: 1, stdout: "", stderr: "" };
      }
      if (cmd.includes("command -v journalctl")) return bin ? { ok: true, code: 0, stdout: "/usr/bin/journalctl\n" } : { ok: false, code: 127, stdout: "" };
      if (cmd.includes("command -v dmesg")) return bin ? { ok: true, code: 0, stdout: "/usr/bin/dmesg\n" } : { ok: false, code: 127, stdout: "" };
      if (cmd.includes("journalctl -k --since")) return { ok: true, code: 0, stdout: journal };
      if (cmd.includes("dmesg 2>/dev/null | grep")) return { ok: true, code: 0, stdout: dmesg };
      return { ok: false, code: 1, stdout: "", stderr: "" };
    },
  };
}

test("gpu-errors: Xid 79 is high — the card fell off the bus", async () => {
  const f = (await gpuErrors.run(gpuCtx("Nov 18 10:00:01 host kernel: NVRM: Xid (PCI:0000:01:00): 79, pid=1234\n")))[0];
  assert.equal(f.code, "gpu-errors/xid");
  assert.equal(f.severity, "high");
  assert.match(f.title, /Xid 79/);
  assert.match(f.fix, /power|PSU|seating/i);
});

test("gpu-errors: a recoverable Xid is medium and keeps the code", async () => {
  const f = (await gpuErrors.run(gpuCtx("Nov 18 10:00:01 host kernel: NVRM: Xid (PCI:0000:01:00): 13, pid=99\n")))[0];
  assert.equal(f.severity, "medium");
  assert.match(f.title, /Xid 13/);
});

test("gpu-errors: an AMDGPU ring timeout is its own finding", async () => {
  const f = (await gpuErrors.run(gpuCtx("Nov 18 10:00:01 host kernel: amdgpu 0000:03:00.0: ring gfx_0.0.0 timeout, signaled seq=1\n")))[0];
  assert.equal(f.code, "gpu-errors/ring");
  assert.equal(f.severity, "medium");
});

test("gpu-errors: a failed GPU reset is reported, not hidden behind the timeout", async () => {
  const f = (await gpuErrors.run(gpuCtx("Nov 18 10:00:02 host kernel: amdgpu: GPU reset failed\n")))[0];
  assert.equal(f.code, "gpu-errors/reset");
});

test("gpu-errors: Intel GPU hang is caught", async () => {
  const f = (await gpuErrors.run(gpuCtx("Nov 18 10:00:03 host kernel: i915 0000:00:02.0: GPU HANG: ecode 12:1:85dffffb\n")))[0];
  assert.equal(f.code, "gpu-errors/hang");
});

test("gpu-errors: the same fault with a journal prefix and a dmesg prefix counts once", async () => {
  // Real shape: journalctl prints "Nov 18 10:00:01 host kernel: ..." and dmesg
  // prints "[  123.456] ...". Comparing raw lines would count the event twice.
  const f = (await gpuErrors.run(gpuCtx(
    "Nov 18 10:00:01 host kernel: NVRM: Xid (PCI:0000:01:00): 13, pid=99\n",
    "[  123.456] NVRM: Xid (PCI:0000:01:00): 13, pid=99\n",
  )))[0];
  assert.match(f.title, /1 event/, `the same fault twice is one event: ${f.title}`);
});

test("gpu-errors: a clean log is an explicit ok, not silence", async () => {
  const f = (await gpuErrors.run(gpuCtx("")))[0];
  assert.equal(f.code, "gpu-errors/ok");
  assert.equal(f.severity, "info");
});

test("gpu-errors: no log tools is an explicit skip", async () => {
  const f = (await gpuErrors.run(gpuCtx("", "", { bin: false })))[0];
  assert.equal(f.code, "gpu-errors/skipped");
});

// ------------------------------------------------------------- max map count --

const MMC = "cat /proc/sys/vm/max_map_count 2>/dev/null";
const GAMING_BINS = "command -v steam lutris heroic 2>/dev/null";
const GAMING_FLATPAK = "flatpak list --app 2>/dev/null | grep -icE 'steam|lutris|heroic|bottles'";
const GAMING_PROCS = "pgrep -c -f '[p]roton|[w]ine(64|server)?' 2>/dev/null";

test("max-map-count: a high limit is silent even with games installed", async () => {
  assert.deepEqual(await maxMapCount.run(stubCtx({ [MMC]: "2147483642\n", [GAMING_BINS]: "/usr/bin/steam\n" })), []);
});

test("max-map-count: a low limit without gaming is not a finding", async () => {
  const ctx = stubCtx({ [MMC]: "65530\n", [GAMING_BINS]: "", [GAMING_FLATPAK]: "0\n", [GAMING_PROCS]: "0\n" });
  assert.deepEqual(await maxMapCount.run(ctx), [], "a laptop that does not game is not at risk");
});

test("max-map-count: a low limit with Steam installed is medium", async () => {
  const ctx = stubCtx({ [MMC]: "65530\n", [GAMING_BINS]: "/usr/bin/steam\n", [GAMING_FLATPAK]: "0\n", [GAMING_PROCS]: "0\n" });
  const f = (await maxMapCount.run(ctx))[0];
  assert.equal(f.code, "max-map-count/low");
  assert.equal(f.severity, "medium");
  assert.match(f.evidence, /65530/);
  assert.match(f.fix, /sysctl -w vm\.max_map_count=1048576/);
});

test("max-map-count: a running Proton process is enough to flag it", async () => {
  const ctx = stubCtx({ [MMC]: "65530\n", [GAMING_BINS]: "", [GAMING_FLATPAK]: "0\n", [GAMING_PROCS]: "2\n" });
  const f = (await maxMapCount.run(ctx))[0];
  assert.match(f.evidence, /Proton\/Wine/);
});

test("max-map-count: an unreadable sysctl is silence", async () => {
  assert.deepEqual(await maxMapCount.run(stubCtx({})), []);
});

// --------------------------------------------------------- services: OpenRC --

const ALPINE = { id: "alpine", id_like: "" };

test("services: OpenRC crashed services are high, with rc-service instructions", async () => {
  const ctx = stubCtx({
    "rc-status --crashed 2>/dev/null": "crond\n",
  }, ALPINE);
  const f = (await services.run(ctx))[0];
  assert.equal(f.code, "services/failed");
  assert.equal(f.severity, "high");
  assert.match(f.evidence, /crond\topenrc/);
  assert.match(f.fix, /rc-service crond status/);
  assert.match(f.fix, /rc-service crond restart/);
});

test("services: an OpenRC system with nothing crashed is silent", async () => {
  const ctx = stubCtx({ "rc-status --crashed 2>/dev/null": "" }, ALPINE);
  assert.deepEqual(await services.run(ctx), []);
});

test("services: the --all fallback catches a crash on older OpenRC", async () => {
  const ctx = stubCtx({
    "rc-status --crashed 2>/dev/null": "",
    "rc-status --all 2>/dev/null | grep -i crashed": " sshd [  crashed  ]\n",
  }, ALPINE);
  const f = (await services.run(ctx))[0];
  assert.equal(f.code, "services/failed");
  assert.match(f.evidence, /sshd/);
});

// ------------------------------------------------------------------ ostree --

function ostreeCtx(deployments) {
  return {
    dist: detectDistro({ id: "bazzite", id_like: "fedora" }),
    thresholds: loadThresholds({}),
    run: async (cmd) => {
      if (cmd.includes("command -v rpm-ostree")) return { ok: true, code: 0, stdout: "/usr/bin/rpm-ostree\n" };
      if (cmd.includes("rpm-ostree status --json")) return { ok: true, code: 0, stdout: JSON.stringify({ deployments }), stderr: "" };
      return { ok: false, code: 1, stdout: "", stderr: "" };
    },
  };
}

test("ostree: a staged deployment is reported as waiting for reboot", async () => {
  const f = (await ostree.run(ostreeCtx([
    { booted: true, staged: false, version: "45.1", timestamp: Math.floor(Date.now() / 1000) - 86400 },
    { booted: false, staged: true, version: "45.2", timestamp: Math.floor(Date.now() / 1000) },
  ])))[0];
  assert.equal(f.code, "ostree/staged");
  assert.equal(f.severity, "info");
  assert.match(f.title, /45\.2/);
  assert.match(f.evidence, /booted: 45\.1/);
});

test("ostree: a same-version staged deployment is a deployment, not an image update", async () => {
  const now = Math.floor(Date.now() / 1000);
  const f = (await ostree.run(ostreeCtx([
    { booted: true, staged: false, version: "45.20261125", timestamp: now - 86400 },
    { booted: false, staged: true, version: "45.20261125", timestamp: now },
  ])))[0];
  assert.equal(f.code, "ostree/staged");
  assert.match(f.title, /new deployment/i);
  assert.doesNotMatch(f.title, /Image update/i);
  assert.match(f.detail, /layered packages/);
});

test("ostree: a booted image older than the limit is medium", async () => {
  const old = Math.floor(Date.now() / 1000) - 40 * 86400;
  const f = (await ostree.run(ostreeCtx([{ booted: true, staged: false, version: "45.1", timestamp: old }])))[0];
  assert.equal(f.code, "ostree/stale");
  assert.equal(f.severity, "medium");
  assert.match(f.title, /40 days/);
});

test("ostree: a fresh booted image with nothing staged is silent", async () => {
  const fresh = Math.floor(Date.now() / 1000) - 2 * 86400;
  assert.deepEqual(await ostree.run(ostreeCtx([{ booted: true, staged: false, version: "45.1", timestamp: fresh }])), []);
});

test("ostree: a classic system has no rpm-ostree and no finding", async () => {
  const ctx = stubCtx({});
  assert.deepEqual(await ostree.run(ctx), []);
});

test("snap: 'All snaps up to date' is not one pending update", async () => {
  const ctx = stubCtx({
    "command -v snap 2>/dev/null": "/usr/bin/snap",
    "snap refresh --list 2>/dev/null": "All snaps up to date.\n",
    "systemctl list-timers snapd.* --no-pager 2>/dev/null": "NEXT  LAST  UNIT\nMon 2026-08-24 00:00:00 UTC N/A  snapd.refresh.timer",
  });
  const findings = await snap.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "snap/ok");
  assert.equal(findings[0].severity, "info");
});

test("snap: an unreadable refresh list is a skip, never 'up to date'", async () => {
  const ctx = stubCtx({
    "command -v snap 2>/dev/null": "/usr/bin/snap",
    "snap list 2>/dev/null": "Name  Version  Rev  Tracking\nfirefox 140 3797 latest/stable",
    "systemctl list-timers snapd.* --no-pager 2>/dev/null": "NEXT  LAST  UNIT\nMon 2026-08-24 00:00:00 UTC N/A  snapd.refresh.timer",
  });
  const findings = await snap.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "snap/skipped");
  assert.doesNotMatch(findings[0].title, /up to date/i);
});

test("ssh: an unreadable config is a skip, not assumed defaults", async () => {
  const ctx = {
    osRelease: { id: "fedora", id_like: "fedora" },
    dist: detectDistro({ id: "fedora", id_like: "fedora" }),
    thresholds: {},
    run: async (cmd) => {
      if (cmd.includes("systemctl is-active sshd")) return { ok: true, code: 0, stdout: "active\n", stderr: "" };
      if (cmd.startsWith("grep -rhE")) return { ok: false, code: 2, stdout: "", stderr: "Permission denied" };
      return { ok: false, code: 1, stdout: "", stderr: "" };
    },
  };
  const findings = await ssh.run(ctx);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, "ssh/skipped");
  assert.doesNotMatch(findings[0].title, /reasonably/i);
});
