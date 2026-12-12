// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Recorded machine fixtures.
 *
 * A fixture is a real machine's command outputs (captured with
 * LINUX_DOCTOR_RECORD, see CONTRIBUTING.md) replayed through the real pipeline.
 * The clean-image gate in CI covers bare containers; these cover the desktops
 * and laptops those images cannot represent — the case where a check fires
 * because of what a real system printed, not because of what we assumed.
 *
 * A fixture is a promise about behaviour, so it fails on:
 *   - a hardware-fault code appearing (scripts/baseline-lib.mjs NEVER_ON_CLEAN);
 *   - a high/medium finding with no justification in `expected`;
 *   - an expectation that still carries a TODO reason.
 * Host-dependent codes (memory/load/updates) are tolerated, same list as the gate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { collectReport } from "../src/cli.js";
import { checks as CHECKS } from "../src/checks/index.js";
import { loadThresholds } from "../src/thresholds.js";
import { cassetteRun } from "../src/record.js";
import { compareFindings } from "../scripts/baseline-lib.mjs";

// Fixture replay must use the captured commands. Without this, a fresh
// developer cache can answer for `updates` and the fixture silently stops
// testing the recorded rpm-ostree output.
process.env.LINUX_DOCTOR_UPDATES_TTL_MS = "0";
process.env.LINUX_DOCTOR_PACKAGES_TTL_MS = "0";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

function loadFixture(file) {
  const raw = readFileSync(join(DIR, file));
  const text = file.endsWith(".gz") ? gunzipSync(raw).toString("utf8") : raw.toString("utf8");
  return JSON.parse(text);
}

const files = readdirSync(DIR).filter((f) => f.endsWith(".json") || f.endsWith(".json.gz"));

assert.ok(files.length > 0, "expected at least one recorded fixture in tests/fixtures/");

for (const file of files) {
  test(`fixture: ${file} replays to the same findings`, async () => {
    const fixture = loadFixture(file);
    assert.ok(
      fixture.kind === "linvisor-fixture" || fixture.kind === "linux-doctor-fixture",
      `${file} is not a fixture`
    );

    // Replay through the real pipeline: applicability, atomic skips, ignore
    // rules and dedupe all run as they do on a live machine. system/profile are
    // injected from the fixture, so no real probe is executed.
    const report = await collectReport({
      checkIds: [],
      checks: CHECKS,
      ignorePatterns: [],
      ignoreCodes: [],
      thresholds: loadThresholds({}),
      run: cassetteRun(fixture.commands),
      system: fixture.system,
      profile: { kind: fixture.system.kind },
    });

    assert.deepEqual(report.checkErrors, [], `${file}: a check threw while replaying`);

    // The correlation layer must actually be wired into the pipeline. Without
    // this, deleting the applyStories() call would keep every test green: the
    // fixture only *permits* story/services, it never requires it.
    if (file.startsWith("bazzite-44")) {
      assert.ok(
        report.findings.some((f) => f.code === "story/services"),
        `${file}: services/failed + timers/broken must fold into story/services`,
      );
    }

    // Bazzite 45 is the immutable/layered-package case: a staged deployment,
    // fwupd 2.x's no-update listing, Flatpak updates, and a clean systemd
    // state. These assertions keep the replay from being satisfied by the
    // developer's cache or by silently skipping a check.
    if (file.startsWith("bazzite-45")) {
      const codes = new Set(report.findings.map((f) => f.code));
      assert.ok(codes.has("updates/none"), `${file}: the recorded rpm-ostree check must be parsed, not answered from cache`);
      assert.ok(codes.has("firmware/none"), `${file}: fwupd 2.x no-update output must be recognized`);
      const staged = report.findings.find((f) => f.code === "ostree/staged");
      assert.ok(staged, `${file}: the staged rpm-ostree deployment must be detected`);
      assert.match(staged.title, /new deployment/i, `${file}: a same-version staged deployment is not an image update`);
      assert.ok(codes.has("flatpak/pending"), `${file}: the 12 pending Flatpak updates must be counted`);
      assert.ok(
        report.skippedChecks.some((s) => s.id === "reboot"),
        `${file}: reboot must be skipped on an atomic system, not guessed from /boot`,
      );
      assert.ok(!codes.has("disk/full") && !codes.has("inodes/full"), `${file}: composefs/ostree root must not be treated as a full filesystem`);
      assert.ok(!codes.has("packages/broken"), `${file}: layered packages must not imply a broken package database`);
      assert.ok(!codes.has("services/failed"), `${file}: a clean systemd state must not invent a failed service`);
    }

    const { never, unexpected, unjustified, stale } = compareFindings(report.findings, fixture.expected);
    const line = (f) => `    ${f.code} [${f.severity}] ${f.title}\n      evidence: ${String(f.evidence ?? "").split("\n")[0]}`;

    assert.deepEqual(never, [], `${file}: hardware-fault code(s) on a recorded machine: ${never.join(", ")}`);
    assert.deepEqual(
      unexpected.map(([, f]) => f.code),
      [],
      `${file}: finding(s) with no justification in the fixture:\n${unexpected.map(([, f]) => line(f)).join("\n")}\n` +
        `    if the check is wrong, fix it; if the machine really has this, add a reason to "expected" in the fixture.`,
    );
    assert.deepEqual(unjustified, [], `${file}: expectation(s) still carry a TODO reason: ${unjustified.join(", ")}`);

    if (stale.length) {
      console.log(`note: ${file} no longer produces ${stale.join(", ")} — re-record to refresh the fixture`);
    }
  });
}
