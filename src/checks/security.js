// SPDX-License-Identifier: GPL-3.0-or-later
import { lines } from "../utils.js";

import { defineCheck } from "./define.js";
import { finding } from "../findings.js";
import { detectFirewall } from "./shared.js";

export const security = defineCheck({
  id: "security",
  title: "Basic security posture",
  category: "security",
  async run(ctx) {
    const findings = [];

    const fw = await detectFirewall(ctx);

    if (fw.active) {
      findings.push(finding({
        severity: "info",
        code: "security/firewall",
        title: "Firewall is active",
        detail: "A firewall is running, which is the recommended baseline for a desktop system.",
        evidence: fw.evidence,
        fix: null,
        confidence: "high",
      }));
    } else if (!fw.determined) {
      // We could not read the ruleset (no root) and no firewall service is
      // active — say so instead of claiming there is no firewall. No fix
      // either: this must never drive an enable-firewall command.
      findings.push(finding({
        severity: "info",
        code: "security/firewall-unknown",
        title: "Firewall status could not be determined",
        detail: "`nft list ruleset` needs root to read the active ruleset and no firewalld/ufw/nftables service is active, so the firewall state is unknown. Re-run with `sudo linvisor` for a definitive answer.",
        evidence: fw.evidence,
        fix: null,
        confidence: "medium",
      }));
    } else {
      // Absence of optional hardening, not a detected fault: most distros ship
      // with no firewall and many users run behind a router. Informational so
      // a healthy default install is not penalized in the health score.
      findings.push(finding({
        severity: "info",
        code: "security/no-firewall",
        title: "No active firewall detected",
        detail: "No active firewall was detected (firewalld, ufw, or nftables). On many distros the firewall is off by default, which is fine on a trusted home network but risky on public Wi-Fi.",
        evidence: fw.evidence,
        fix: "Enabling a firewall is your call, and every family has its own front end (firewalld on Fedora and openSUSE, the ufw tool on Ubuntu, nftables on Debian and Arch, awall on Alpine, nftables through runit or OpenRC on Void and Gentoo). This tool only reports the state; it never changes firewall rules.",
        confidence: "medium",
      }));
    }

    const selinux = await ctx.run("getenforce 2>/dev/null");
    if (selinux.ok && selinux.stdout.trim() === "Enforcing") {
      findings.push(finding({
        severity: "info",
        code: "security/selinux",
        title: "SELinux is enforcing",
        detail: "SELinux is running in enforcing mode. Occasional SELinux messages in the log are normal and usually harmless.",
        evidence: "getenforce: Enforcing",
        fix: null,
        confidence: "high",
      }));
    }

    // Debian/Ubuntu/Arch use AppArmor instead of SELinux — report it when active.
    const apparmor = await ctx.run("cat /sys/kernel/security/apparmor/profiles 2>/dev/null | head -3");
    if (apparmor.ok && apparmor.stdout.trim().length > 0) {
      findings.push(finding({
        severity: "info",
        code: "security/apparmor",
        title: "AppArmor is active",
        detail: "AppArmor is enforcing application confinement, the standard hardening on Debian/Ubuntu-family systems.",
        evidence: apparmor.stdout.trim().split("\n").slice(0, 2).join("\n"),
        fix: null,
        confidence: "high",
      }));
    }

    const upRes = await ctx.run("systemctl is-active packagekit 2>/dev/null || systemctl is-active dnf-makecache 2>/dev/null");
    // Updates are checked by the dedicated "updates" check; here we just report
    // whether an automatic update service is active.
    if (upRes.ok && upRes.stdout.trim() === "active") {
      findings.push(finding({
        severity: "info",
        code: "security/auto-update",
        title: "Automatic update service is active",
        detail: "A package update service is running, so security updates are likely to arrive automatically.",
        evidence: upRes.stdout.trim(),
        fix: null,
        confidence: "medium",
      }));
    }
    return findings;
  },
});
