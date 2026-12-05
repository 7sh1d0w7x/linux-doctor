// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Helpers shared by more than one check. Keeping the detection here means the
 * same root cause is detected — and worded — identically everywhere; see
 * src/dedupe.js for how duplicate reports collapse into one finding.
 */

/**
 * Detects software (CPU) rendering via glxinfo. Returns the renderer string
 * (e.g. "llvmpipe (LLVM 19.1.4, 256 bits)") when rendering is software, or
 * null when the GPU is being used (or glxinfo is not available).
 */
export async function detectSoftwareRenderer(ctx) {
  // Spawned by both the gpu and wayland checks; memoize per run (the result
  // cannot change mid-run). Cached on the run's ctx so tests stay isolated.
  if (ctx && "__swRenderer" in ctx) return ctx.__swRenderer;
  const glx = await ctx.run("glxinfo -B 2>/dev/null | grep -i 'renderer string'");
  const renderer = glx.stdout.toLowerCase();
  const result = renderer && /llvmpipe|softpipe|swrast|software/i.test(renderer) ? glx.stdout.trim() : null;
  if (ctx) ctx.__swRenderer = result;
  return result;
}

/**
 * Firewall detection shared by the security and ports checks (one probe, one
 * wording). `nft list ruleset` needs CAP_NET_ADMIN, so on a non-root run the
 * probe fails even when nftables is filtering traffic — historically that was
 * read as "no firewall". Here `determined` is false in exactly that case, so
 * callers can say "unknown" instead of asserting a false negative (which also
 * used to drive the ufw-enable safe-fix).
 */
export async function detectFirewall(ctx) {
  const [firewalld, ufw, nftables, nftBin, nftRules] = await Promise.all([
    ctx.run("systemctl is-active firewalld 2>/dev/null"),
    ctx.run("systemctl is-active ufw 2>/dev/null"),
    ctx.run("systemctl is-active nftables 2>/dev/null"),
    // "Is the tool installed" and "could we read the ruleset" are two separate
    // questions, and the old single probe `nft list ruleset | head -5` answered
    // neither: the exit status belonged to head, so the probe always looked
    // successful. A permission failure therefore read as "readable and empty",
    // i.e. "no firewall" on a non-root run, and the unknown branch below could
    // never be reached.
    ctx.run("command -v nft 2>/dev/null"),
    ctx.run("nft list ruleset 2>/dev/null"),
  ]);
  const nftAvailable = nftBin.ok && nftBin.stdout.trim().length > 0;
  // nft's own exit status now: readable-but-empty is a success with no output,
  // a permission failure is a failure.
  const rulesReadable = nftAvailable && nftRules.ok;
  const rules = String(nftRules.stdout || "");
  const rulesPresent = rulesReadable && rules.trim().length > 0;

  const activeUnit = [["firewalld", firewalld], ["ufw", ufw], ["nftables", nftables]]
    .find(([, r]) => r.stdout.trim() === "active");
  const active = Boolean(activeUnit) || rulesPresent;
  // Conclusive when a service is active, when we could read the ruleset
  // (ok, even if empty), or when nftables is not installed at all.
  const determined = active || rulesReadable || !nftAvailable;
  const evidence = activeUnit
    ? `${activeUnit[0]} is active`
    : rulesPresent
      ? `nftables rules present (${rules.trim().split("\n").length} line(s))`
      : rulesReadable
        ? "nftables ruleset empty, no firewall service active"
        : !nftAvailable
          ? "nftables not installed, no firewall service active"
          : "nftables ruleset not readable (needs root)";
  return { active, determined, evidence };
}

/**
 * Kernel lines that mention MCE/EDAC but are routine, not faults:
 *   "mce: CPU supports 32 MCE banks"  — printed once per CPU at boot on Intel
 *   "EDAC MC: Ver: 3.0.0"             — driver init
 *   "EDAC ie31200: No ECC support"    — a probe result, the opposite of an error
 * The check matches on the bare words "mce"/"edac" to catch real events, so
 * these must be rejected before a match is treated as a hardware fault. Without
 * this, every Intel machine gets a high finding ("Machine check exceptions") and
 * every EDAC-capable machine gets a medium one on a perfectly healthy box.
 */
const BENIGN_HW_RE = /MCE banks|EDAC MC: Ver:|No ECC support|Giving out device to module|Disabling ECC|Machine check reporting (?:enabled|disabled)/i;

/** A real machine check: the kernel's own "[Hardware Error]" marker, or an mce error/exception. */
const MCE_RE = /hardware error|mce:[^\n]*\b(?:error|exception)\b|machine check exception/i;

/** A real ECC event: EDAC reporting a CE/UE count or an error, or explicit wording. */
const EDC_RE = /\bEDAC\b[^\n]*\b(?:CE|UE)\b|\bEDAC\b[^\n]*\berror\b|corrected error|ecc error/i;

/**
 * Classify one kernel log line as a real hardware event ("mce" — uncorrected,
 * serious — or "ecc" — corrected), or null when it is routine init chatter.
 * Shared by the hardware check (which reports it) and the journal check (which
 * defers to the hardware check so the same root cause is not reported twice).
 */
export function classifyHardwareLine(line) {
  if (BENIGN_HW_RE.test(line)) return null;
  if (MCE_RE.test(line)) return "mce";
  if (EDC_RE.test(line)) return "ecc";
  return null;
}

/**
 * True when the process runs inside a container. Several kernel interfaces are
 * not namespaced (`/proc/loadavg`, `/proc/meminfo`, `/proc/swaps`, and the
 * block devices `lsblk` reports): inside a container they describe the HOST,
 * so a check reading them would report the host's state as this container's.
 * `systemd-detect-virt --container` is the reliable probe where it exists;
 * the container marker files cover the rest.
 */
export async function detectContainer(ctx) {
  const virt = await ctx.run("systemd-detect-virt --container 2>/dev/null");
  const marker = await ctx.run("test -f /.dockerenv -o -f /run/.containerenv && echo container 2>/dev/null");
  const virtType = virt.ok ? virt.stdout.trim() : "";
  const inContainer = (virtType !== "" && virtType !== "none") || (marker.ok && /container/.test(marker.stdout));
  return { inContainer, virtType };
}

/**
 * Whether at least one kernel log source can actually be read. `command -v`
 * only proves the binary is installed: a non-root user can have journalctl
 * present but not be allowed to read the journal, and `dmesg` is commonly
 * blocked by kernel.dmesg_restrict=1. Both probes are read-only and redirect
 * their output, so a huge dmesg buffer is not captured just to test access.
 * Cached per run: a check should not probe the same two sources twice.
 */
export async function kernelLogReadable(ctx) {
  if (ctx && "__kernelLogReadable" in ctx) return ctx.__kernelLogReadable;
  const [journal, dmesg] = await Promise.all([
    ctx.run("journalctl -k -n0 >/dev/null 2>&1"),
    ctx.run("dmesg >/dev/null 2>&1"),
  ]);
  const readable = journal.ok || dmesg.ok;
  if (ctx) ctx.__kernelLogReadable = readable;
  return readable;
}
