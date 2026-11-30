// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildSupportBundle,
  writeSupportBundle,
  defaultBundlePath,
  supportMessage,
  scrub,
  scrubFinding,
  scrubDeep,
  redactionTargets,
  PRIVACY_EXCLUDED,
  BUNDLE_HISTORY_LIMIT,
} from "../src/support.js";

test("scrub: redacts IPv4 and IPv6 literals", () => {
  assert.equal(scrub("connected to 192.168.1.42 port 22"), "connected to <ip-redacted> port 22");
  assert.equal(scrub("peer fe80::1ff:fe23:4567:890a up"), "peer <ip-redacted> up");
  assert.equal(scrub(null), null);
  assert.equal(scrub("no address here"), "no address here");
});

test("scrub: redacts home-directory usernames but keeps path context", () => {
  assert.equal(scrub("config at /home/alice/.config/linux-doctor/config.json"), "config at /home/<user-redacted>/.config/linux-doctor/config.json");
  assert.equal(scrub("/Users/bob/Library/Logs/app.log"), "/Users/<user-redacted>/Library/Logs/app.log");
  // /home itself (no user segment) is untouched; /run/user/<uid> is redacted.
  assert.equal(scrub("/home is a mountpoint"), "/home is a mountpoint");
  assert.equal(scrub("XDG_RUNTIME_DIR=/run/user/1000/bus"), "XDG_RUNTIME_DIR=/run/user/<uid-redacted>/bus");
});

test("buildSupportBundle: privacy-safe system subset and metadata", () => {
  const b = buildSupportBundle({
    system: { distro: "Fedora 40", family: "fedora", kernel: "6.8.9", cores: "4", uptime: "1h", immutable: true, imageBased: true, atomicVariant: "bazzite", osRelease: { SECRET: "x" } },
    findings: [],
    score: 80,
  });
  assert.equal(b.kind, "support-bundle");
  assert.equal(b.tool, "linux-doctor");
  assert.equal(b.score, 80);
  assert.deepEqual(Object.keys(b.system).sort(), ["atomicVariant", "cores", "distro", "family", "imageBased", "immutable", "kernel", "uptime"]);
  assert.equal(b.system.osRelease, undefined, "raw os-release must never be included");
  assert.deepEqual(b.privacy.excluded, PRIVACY_EXCLUDED);
});

test("buildSupportBundle: findings are scrubbed, history tail is codes-only", () => {
  const b = buildSupportBundle({
    system: { distro: "Fedora", family: "fedora", kernel: "6.8", cores: "4", uptime: "1h" },
    findings: [{ title: "ssh from 10.0.0.5", detail: "saw 10.0.0.5", evidence: "log 10.0.0.5", fix: "reboot" }],
    history: [
      { at: "t1", score: 90, counts: { high: 1 } },
      { at: "t2", score: 85, counts: { high: 0 }, findings: [{ code: "x" }] },
    ],
  });
  assert.equal(b.findings[0].title, "ssh from <ip-redacted>");
  assert.equal(b.findings[0].evidence, "log <ip-redacted>");
  assert.equal(b.history.length, 2);
  // only score/counts carried over — not the historical findings
  assert.equal(b.history[0].findings, undefined);
});

test("buildSupportBundle: history tail is capped at BUNDLE_HISTORY_LIMIT", () => {
  const history = Array.from({ length: 20 }, (_, i) => ({ at: String(i), score: i }));
  const b = buildSupportBundle({ system: { distro: "d", family: "f", kernel: "k", cores: "1", uptime: "1h" }, history });
  assert.equal(b.history.length, BUNDLE_HISTORY_LIMIT);
  assert.equal(b.history[b.history.length - 1].at, "19");
});

test("writeSupportBundle: writes a valid JSON file atomically", () => {
  const dir = mkdtempSync(join(tmpdir(), "ld-sup-"));
  try {
    const bundle = buildSupportBundle({ system: { distro: "d", family: "f", kernel: "k", cores: "1", uptime: "1h" } });
    const path = join(dir, "bundle.json");
    const written = writeSupportBundle(bundle, path);
    assert.equal(written, path);
    assert.equal(existsSync(path), true);
    assert.equal(existsSync(`${path}.tmp`), false, "no temp residue");
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(parsed.kind, "support-bundle");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writeSupportBundle: returns null when it cannot write", () => {
  const dir = mkdtempSync(join(tmpdir(), "ld-sup-"));
  const blocker = join(dir, "blocker");
  try {
    // A blocker *file* as the parent path forces ENOTDIR (matches history.js's
    // own unwritable-location test) so we exercise the null-return path.
    writeFileSync(blocker, "");
    const file = join(blocker, "bundle.json");
    assert.equal(writeSupportBundle({ kind: "support-bundle" }, file), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("defaultBundlePath: timestamped name in the given dir", () => {
  const p = defaultBundlePath("/tmp/x");
  assert.ok(p.startsWith("/tmp/x/linux-doctor-support-"));
  assert.ok(p.endsWith(".json"));
});

test("supportMessage: tells the user what to do with the file", () => {
  const m = supportMessage("/tmp/b.json");
  assert.ok(m.includes("/tmp/b.json"));
  assert.ok(/forum|issue|support/i.test(m));
});

test("scrub: linear-time on colon runs (ReDoS regression)", () => {
  const input = "x".repeat(16) + ":".repeat(100_000) + " ";
  const t0 = performance.now();
  scrub(input);
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `scrub() took ${Math.round(ms)}ms on a 100k colon run (must stay linear)`);
});

test("scrub: IPv6 forms redacted, times and code kept", () => {
  assert.equal(scrub("time 12:34:56"), "time 12:34:56");
  assert.equal(scrub("2026-09-10T12:34:56Z"), "2026-09-10T12:34:56Z");
  assert.equal(scrub("fe80::1"), "<ip-redacted>");
  assert.equal(scrub("2001:db8::1"), "<ip-redacted>");
  assert.equal(scrub("aa:bb:cc:dd:ee:ff"), "<ip-redacted>");
  assert.equal(scrub("::1"), "<ip-redacted>");
  assert.equal(scrub("192.168.1.1/24"), "<ip-redacted>");
  // Careful: the old pattern also redacted C++ scope chains.
  assert.equal(scrub("std::vector"), "std::vector");
  assert.equal(scrub("ports 443:8443"), "ports 443:8443");
});

test("scrubFinding/scrubDeep: every text field is redacted", () => {
  const f = scrubFinding({
    title: "t 10.0.0.1",
    detail: "d /home/alice/.config",
    evidence: "e fe80::1",
    fix: "f 192.168.0.1",
    code: "x/y",
  });
  const s = JSON.stringify(f);
  assert.ok(!s.includes("10.0.0.1") && !s.includes("/home/alice") && !s.includes("fe80::1") && !s.includes("192.168.0.1"));
  assert.equal(f.code, "x/y", "non-text fields are untouched");

  const deep = scrubDeep({ a: "1.2.3.4", nested: { b: ["/home/bob/x", "plain"] }, n: 5, keep: false });
  assert.equal(deep.a, "<ip-redacted>");
  assert.equal(deep.nested.b[0], "/home/<user-redacted>/x");
  assert.equal(deep.nested.b[1], "plain");
  assert.equal(deep.n, 5);
  assert.equal(deep.keep, false);
});

test("buildSupportBundle: unknown finding fields are scrubbed too", () => {
  const b = buildSupportBundle({
    findings: [
      { title: "t", detail: "d", evidence: "e", fix: "f", customField: "leak 192.168.9.9 /home/zoe/x", confidence: "high" },
    ],
  });
  const s = JSON.stringify(b);
  assert.ok(!s.includes("192.168.9.9"), "a plugin's extra field must not leak an IP");
  assert.ok(!s.includes("/home/zoe"), "a plugin's extra field must not leak a home path");
});

test("buildSupportBundle: never carries the hostname or a license key", () => {
  const b = buildSupportBundle({ system: { hostname: "secret-host", distro: "X", kernel: "6" }, findings: [] });
  const s = JSON.stringify(b);
  assert.ok(!s.includes("secret-host"), "hostname must be excluded");
  assert.ok(!s.toLowerCase().includes("licensekey"), "the config (license key) is never included");
});

// The patterns above can only see shapes (an IP, a home path). The two names
// the tool knows for certain — the hostname and the account name — leaked in
// free text: a unit name, a mount path outside /home, a log line. The bundle
// claims "no hostnames, usernames", so the claim has to be true.

test("redactionTargets: keeps real identities, drops generic ones", () => {
  assert.deepEqual(
    redactionTargets({ hostname: "my-laptop-7x", username: "alice", avoid: "Bazzite 45 fedora" }),
    { hosts: ["my-laptop-7x"], users: ["alice"] },
  );
  // Too short, or a word that would mangle ordinary prose.
  assert.deepEqual(redactionTargets({ hostname: "pi", username: "user", avoid: "" }), { hosts: [], users: [] });
});

test("redactionTargets: a hostname that is the distro name is not a secret", () => {
  // On stock Bazzite the hostname is literally "bazzite". Redacting it would
  // rewrite `distro: "Bazzite 45"` into nonsense while leaking nothing.
  assert.deepEqual(
    redactionTargets({ hostname: "bazzite", username: "alice", avoid: "Bazzite 45 fedora bazzite" }),
    { hosts: [], users: ["alice"] },
  );
});

test("scrub: the hostname and username are redacted wherever they appear", () => {
  const targets = redactionTargets({ hostname: "my-laptop-7x", username: "alice", avoid: "" });
  assert.equal(
    scrub("systemd[1]: my-laptop-7x.service failed", targets),
    "systemd[1]: <host-redacted>.service failed",
  );
  assert.equal(scrub("permission denied for /srv/alice/data", targets), "permission denied for /srv/<user-redacted>/data");
  // Case-insensitive, and absent targets leave text untouched (the GUI export
  // shares this function and has no os.hostname()).
  assert.equal(scrub("MY-LAPTOP-7X is up", targets), "<host-redacted> is up");
  assert.equal(scrub("systemd[1]: my-laptop-7x.service failed"), "systemd[1]: my-laptop-7x.service failed");
});

test("buildSupportBundle: system.hostname is redacted in finding text", () => {
  const b = buildSupportBundle({
    system: { distro: "Fedora 40", family: "fedora", hostname: "alice-desktop" },
    findings: [{ code: "services/failed", title: "alice-desktop unit failed", detail: "see alice-desktop", evidence: "alice-desktop", fix: null }],
  });
  assert.match(b.findings[0].title, /<host-redacted>/);
  assert.match(b.findings[0].detail, /<host-redacted>/);
  assert.match(b.findings[0].evidence, /<host-redacted>/);
});

test("buildSupportBundle: a hostname equal to the distro name leaves distro intact", () => {
  const b = buildSupportBundle({
    system: { distro: "Bazzite 45", family: "fedora", atomicVariant: "bazzite", hostname: "bazzite" },
    findings: [],
  });
  assert.equal(b.system.distro, "Bazzite 45");
  assert.equal(b.system.atomicVariant, "bazzite");
});

test("support bundle: warns that unshaped secrets can still survive", () => {
  const b = buildSupportBundle({ system: { distro: "Fedora 44" }, findings: [] });
  assert.match(b.privacy.warning, /High-confidence credentials are redacted/);
  assert.match(b.privacy.warning, /without a recognizable shape can still survive/);
  assert.match(supportMessage("/tmp/x.json"), /without a recognizable shape can still survive/);
});

test("support bundle: the warning does not mean redacting evidence", () => {
  // The bundle exists to carry evidence; a path and an error line must survive.
  const b = buildSupportBundle({
    system: { distro: "Fedora 44" },
    findings: [{
      code: "fs/io-errors",
      severity: "medium",
      title: "I/O errors",
      detail: "read error on /var/lib/data at sector 1234",
      evidence: "kernel: blk_update_request: I/O error, dev sda, sector 1234",
      fix: null,
    }],
  });
  assert.match(b.findings[0].detail, /\/var\/lib\/data/);
  assert.match(b.findings[0].evidence, /sector 1234/);
});

// ---- credentials ---------------------------------------------------------
// Synthetic values only. A regression here means a share-ready file spoiled
// the reason it exists: the reader can see which header/key failed, not its
// value.

test("scrub: Authorization and Cookie headers keep the label, lose the value", () => {
  assert.equal(
    scrub("Authorization: Bearer SYNTHETIC_BEARER_TOKEN_1234567890"),
    "Authorization: Bearer <secret-redacted>",
  );
  assert.equal(
    scrub("authorization: Basic U1lOVEhFVElDX1VTRVI6U1lOVEhFVElDX1BBU1M="),
    "authorization: Basic <secret-redacted>",
  );
  assert.equal(
    scrub("X-Api-Key: SYNTHETIC_HEADER_API_KEY"),
    "X-Api-Key: <secret-redacted>",
  );
  assert.equal(
    scrub("Cookie: session=SYNTHETIC_SESSION_VALUE; theme=dark"),
    "Cookie: <secret-redacted>",
  );
  assert.equal(
    scrub('{"Authorization":"Basic U1lOVEhFVElDX1VTRVI6U1lOVEhFVElDX1BBU1M=","Cookie":"session=SYNTHETIC"}'),
    '{"Authorization":"<secret-redacted>","Cookie":"<secret-redacted>"}',
  );
});

test("scrub: URL userinfo and query credentials are redacted, host and path stay", () => {
  assert.equal(
    scrub("fetch https://synthetic-user:SYNTHETIC_PASSWORD_123@example.invalid/path"),
    "fetch https://<credentials-redacted>@example.invalid/path",
  );
  assert.equal(
    scrub("GET https://example.invalid/api?token=SYNTHETIC_QUERY_TOKEN&api_key=SYNTHETIC_API_KEY_123"),
    "GET https://example.invalid/api?token=<secret-redacted>&api_key=<secret-redacted>",
  );
  // A bare username in a git URL is not a credential and must stay useful.
  assert.equal(scrub("git@github.com:org/repo.git"), "git@github.com:org/repo.git");
  assert.equal(scrub("ssh://git@github.com/org/repo"), "ssh://git@github.com/org/repo");
});

test("scrub: labelled env, JSON, CLI and private-key values are redacted", () => {
  assert.equal(scrub("GITHUB_TOKEN=SYNTHETIC_GITHUB_TOKEN"), "GITHUB_TOKEN=<secret-redacted>");
  assert.equal(scrub("AWS_SECRET_ACCESS_KEY=SYNTHETIC_AWS_SECRET"), "AWS_SECRET_ACCESS_KEY=<secret-redacted>");
  assert.equal(scrub("MYSQL_PWD=SYNTHETIC_MYSQL_PASSWORD"), "MYSQL_PWD=<secret-redacted>");
  assert.equal(scrub("password=SYNTHETIC_PASSWORD_987654321"), "password=<secret-redacted>");
  assert.equal(
    scrub('{"password":"SYNTHETICJSONPASSWORD"}'),
    '{"password":"<secret-redacted>"}',
  );
  assert.equal(scrub("--password SYNTHETIC_CLI_PASSWORD"), "--password <secret-redacted>");
  assert.equal(
    scrub("-----BEGIN OPENSSH PRIVATE KEY-----\nSYNTHETICKEYMATERIAL\n-----END OPENSSH PRIVATE KEY-----"),
    "<private-key-redacted>",
  );
  // A truncated block must not leave the key material behind.
  assert.equal(
    scrub("-----BEGIN RSA PRIVATE KEY-----\nSYNTHETICKEYMATERIAL"),
    "<private-key-redacted>",
  );
});

test("scrub: common token prefixes are redacted even without a label", () => {
  const secrets = [
    "ghp_" + "S".repeat(36),
    "github_pat_" + "S".repeat(30),
    "glpat-" + "S".repeat(24),
    "xoxb-" + "S".repeat(18),
    "sk_live_" + "S".repeat(20),
    "sk-" + "S".repeat(24),
    "AIza" + "S".repeat(35),
    "npm_" + "S".repeat(36),
    "eyJ" + "S".repeat(10) + "." + "S".repeat(10) + "." + "S".repeat(10),
    "AKIA" + "S".repeat(16),
  ];
  for (const secret of secrets) {
    const out = scrub("credential " + secret + " end");
    assert.ok(!out.includes(secret), `token shape leaked: ${secret.slice(0, 8)}…`);
    assert.match(out, /<secret-redacted>/);
  }
});

test("scrub: benign diagnostic text is not mistaken for a secret", () => {
  for (const text of [
    "password authentication failed for user root",
    "token bucket exhausted",
    "git@github.com:org/repo.git",
    "std::vector<int> and ports 443:8443",
    "time 12:34:56 and kernel 6.8.0",
    "read error on /var/lib/data at sector 1234",
  ]) {
    assert.equal(scrub(text), text);
  }
});

test("scrub: credential redaction is idempotent", () => {
  const once = scrub("Authorization: Bearer SYNTHETIC_BEARER_TOKEN_1234567890 token=SYNTHETIC_QUERY");
  assert.equal(scrub(once), once);
});

test("buildSupportBundle: secrets in nested fields, diff and checkErrors are redacted", () => {
  const secret = "SYNTHETIC_NESTED_SECRET_1234567890";
  const b = buildSupportBundle({
    system: { distro: "Fedora 44", family: "fedora" },
    findings: [{
      code: "synthetic/leak",
      severity: "medium",
      title: "Authorization: Bearer " + secret,
      detail: "https://user:" + secret + "@example.invalid/x",
      evidence: "password=" + secret,
      fix: "--token " + secret,
      custom: { nested: ["api_key=" + secret] },
    }],
    diffSinceLast: { added: [{ code: "a/b", severity: "high", title: "token=" + secret }], fixed: [], unchanged: 0 },
    checkErrors: [{ check: "x", error: "failed with GITHUB_TOKEN=" + secret }],
  });
  const json = JSON.stringify(b);
  assert.ok(!json.includes(secret), "no synthetic secret may survive anywhere in the bundle");
  assert.match(json, /<secret-redacted>/);
  assert.match(json, /<credentials-redacted>/);
});

test("scrub: UUIDs, hyphenated MACs and labelled serials are identifiers too", () => {
  assert.equal(
    scrub("disk /dev/disk/by-uuid/123e4567-e89b-12d3-a456-426614174000"),
    "disk /dev/disk/by-uuid/<uuid-redacted>",
  );
  assert.equal(scrub("mac aa-bb-cc-dd-ee-ff up"), "mac <mac-redacted> up");
  assert.equal(scrub("serial=SYNTHETIC-SERIAL-123"), "serial=<serial-redacted>");
  assert.equal(scrub("Serial Number: SYNTHETIC-SERIAL-123"), "Serial Number: <serial-redacted>");
});
