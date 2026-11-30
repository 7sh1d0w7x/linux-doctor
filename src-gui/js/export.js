// SPDX-License-Identifier: GPL-3.0-or-later
/* === Markdown export — scrubbed, share-ready ===
   Keep this in sync with src/support.js scrub(): linear IPv6 patterns only
   (the old (?:[0-9A-Fa-f]{0,4}:){2,} shape backtracked quadratically), plus
   the same high-confidence credential patterns. tests/scrub-parity.test.js
   runs both implementations against the same fixtures. */
const SECRET_NAME =
  "[A-Za-z0-9_.-]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|AUTH[_-]?TOKEN|CONNECTION[_-]?STRING|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|MYSQL_PWD|REDISCLI_AUTH|DOCKER_AUTH_CONFIG)[A-Za-z0-9_.-]*";
const SECRET_NAME_ONLY =
  "(?:PASSWORD|PASSWD|SECRET|TOKEN|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CLIENT[_-]?SECRET|AUTH[_-]?TOKEN|CONNECTION[_-]?STRING|SIGNING[_-]?KEY|ENCRYPTION[_-]?KEY|MYSQL_PWD|REDISCLI_AUTH|DOCKER_AUTH_CONFIG)";
const SECRET_PLACEHOLDER = "<secret-redacted>";
const PRIVATE_KEY_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/g;
const PRIVATE_KEY_OPEN_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*/g;
const JSON_HEADER_RE = /(["'](?:proxy-)?(?:authorization|cookie|set-cookie|x-api-key|x-auth-token|x-access-token|private-token|x-amz-security-token)["']\s*:\s*)(["'])[^"']*\2/gi;
const AUTH_HEADER_RE = /\b((?:proxy-)?authorization\s*:\s*)([^\r\n]*)/gi;
const COOKIE_HEADER_RE = /\b((?:set-)?cookie\s*:\s*)[^\r\n]*/gi;
const SENSITIVE_HEADER_RE = /\b((?:x-)?(?:api[-_]?key|auth[-_]?token|access[-_]?token|private-token|x-amz-security-token)\s*:\s*)[^\r\n]*/gi;
const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+\/=-]{8,}/gi;
const URL_PASSWORD_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\/\s@:]*:[^\/\s@]+@/gi;
const URL_LONG_USER_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\/\s@]{16,}@/gi;
const QUOTED_ASSIGN_RE = new RegExp(`"([^"\\r\\n]*${SECRET_NAME_ONLY}[^"\\r\\n]*)"(\\s*[:=]\\s*)"[^"\\r\\n]*"`, "gi");
const SINGLE_QUOTED_ASSIGN_RE = new RegExp(`'([^'\\r\\n]*${SECRET_NAME_ONLY}[^'\\r\\n]*)'(\\s*[:=]\\s*)'[^'\\r\\n]*'`, "gi");
const ASSIGN_RE = new RegExp(`\\b(${SECRET_NAME})(\\s*[:=]\\s*)([^\\s&,;]+)`, "gi");
const CLI_SECRET_RE = /(^|[\s"'`])(--?(?:password|passwd|token|api[-_]?key|secret|auth[-_]?token|access[-_]?key|private[-_]?key)(?:\s*=\s*|\s+))("[^"]*"|'[^']*'|\S+)/gi;
const TOKEN_SHAPES = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g,
  /\bsk-[A-Za-z0-9_-]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bdckr_pat_[A-Za-z0-9_-]{20,}\b/g,
  /\bhf_[A-Za-z0-9]{30,}\b/g,
  /\bAGE-SECRET-KEY-1[0-9A-Z]{50,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
];
function scrubSecrets(text) {
  if (!text) return text;
  let out = String(text);
  out = out.replace(PRIVATE_KEY_BLOCK_RE, "<private-key-redacted>");
  out = out.replace(PRIVATE_KEY_OPEN_RE, "<private-key-redacted>");
  out = out.replace(JSON_HEADER_RE, "$1$2<secret-redacted>$2");
  out = out.replace(AUTH_HEADER_RE, (m, prefix, value) => {
    const scheme = /^(bearer|basic|token|digest|negotiate)\s+/i.exec(value);
    return prefix + (scheme ? scheme[0] : "") + SECRET_PLACEHOLDER;
  });
  out = out.replace(COOKIE_HEADER_RE, "$1" + SECRET_PLACEHOLDER);
  out = out.replace(SENSITIVE_HEADER_RE, "$1" + SECRET_PLACEHOLDER);
  out = out.replace(BEARER_RE, "$1" + SECRET_PLACEHOLDER);
  out = out.replace(URL_PASSWORD_RE, "$1<credentials-redacted>@");
  out = out.replace(URL_LONG_USER_RE, "$1<credentials-redacted>@");
  out = out.replace(QUOTED_ASSIGN_RE, `"$1"$2"` + SECRET_PLACEHOLDER + `"`);
  out = out.replace(SINGLE_QUOTED_ASSIGN_RE, `'$1'$2'` + SECRET_PLACEHOLDER + `'`);
  out = out.replace(ASSIGN_RE, (m, key, sep, value) => {
    if (/^(?:null|undefined|true|false|<[^>]+>)$/i.test(value)) return m;
    return key + sep + SECRET_PLACEHOLDER;
  });
  out = out.replace(CLI_SECRET_RE, "$1$2" + SECRET_PLACEHOLDER);
  for (const re of TOKEN_SHAPES) out = out.replace(re, SECRET_PLACEHOLDER);
  return out;
}
function scrub(text) {
  if (!text) return text;
  return scrubSecrets(text)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid-redacted>")
    .replace(/\b[0-9a-f]{2}(?:-[0-9a-f]{2}){5}\b/gi, "<mac-redacted>")
    .replace(/\b(serial(?:\s+number)?\s*[:=]\s*)\S+/gi, "$1<serial-redacted>")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g, "<ip-redacted>")
    .replace(/(?:[0-9A-Fa-f]{1,4}:){1,6}:[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,6}(?![0-9A-Fa-f:])/g, "<ip-redacted>")
    .replace(/::[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{1,4}){0,6}(?![0-9A-Fa-f:])/g, "<ip-redacted>")
    .replace(/(?:[0-9A-Fa-f]{1,4}:){2,}[0-9A-Fa-f]{1,4}(?![0-9A-Fa-f:])/g, (m) => /[A-Fa-f]/.test(m) ? "<ip-redacted>" : m)
    .replace(/\bfe80::[0-9A-Fa-f:]*\b/gi, "<ip-redacted>")
    .replace(/::1\b/g, "<ip-redacted>")
    .replace(/\/(home|Users)\/[^\/\s]+/g, "/$1/<user-redacted>")
    .replace(/\/(run\/media|media)\/[^\/\s]+/g, "/$1/<user-redacted>")
    .replace(/\/run\/user\/\d+/g, "/run/user/<uid-redacted>");
}
function reportMarkdown(data) {
  const { system = {}, findings = [] } = data;
  const lines = [];
  // Markdown viewers (GitHub, VSCode…) render emoji from their own fonts,
  // so the stethoscope is safe — and wanted — here, unlike inside the app UI.
  lines.push("# \u{1fa7a} Linux Doctor report");
  lines.push("");
  lines.push("- **System:** " + [scrub(system.distro), scrub(system.kernel), (system.cores || "?") + " core(s)", "up " + scrub(system.uptime)].filter(Boolean).join(" \u00b7 "));
  if (typeof data.score === "number") {
    lines.push("- **Health:** " + data.score + "/100" +
      (typeof data.scoreDelta === "number" ? " (" + (data.scoreDelta > 0 ? "+" + data.scoreDelta : data.scoreDelta) + " since last check)" : ""));
  }
  lines.push("- **Checks:** " + (data.checksRun ?? "?") + " ran, " + (data.checksSkipped ?? 0) + " skipped");
  lines.push("");
  lines.push("_IPs and home paths are redacted — safe to paste in public._");
  lines.push("");
  const names = { high: "High severity", medium: "Medium severity", info: "Informational" };
  let count = 0;
  for (const sev of SEV_ORDER) {
    const group = findings.filter((f) => f.severity === sev);
    if (!group.length) continue;
    lines.push("## " + names[sev] + " (" + group.length + ")");
    lines.push("");
    for (const f of group) {
      count++;
      lines.push((count) + ". **" + scrub(f.title || "") + "**" + (f.code ? " (`" + scrub(f.code) + "`)" : ""));
      if (f.detail) lines.push("   - Detail: " + scrub(f.detail));
      if (f.evidence) lines.push("   - Evidence: " + scrub(f.evidence));
      if (f.fix) lines.push("   - Fix: " + scrub(f.fix));
      lines.push("");
    }
  }
  if (!count) lines.push("No findings.");
  return lines.join("\n");
}
function downloadMarkdown(data) {
  const text = reportMarkdown(data);
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const ts = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = "linux-doctor-" + ts + ".md";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
}
