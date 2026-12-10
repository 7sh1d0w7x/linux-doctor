// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  OUTCOME_STATES,
  OUTCOME_REASON_CODES,
  SCORE_REASON_ORDER,
  canonicalJson,
  orderScoreReasons,
  classifyOutcome,
  buildAssessment,
  scoreEligibility,
  exitCodeFor,
  checkFingerprint,
  applicabilityFingerprint,
} from "../src/assessment.js";

const CHECK = (id, extra = {}) => ({
  id,
  title: id,
  category: "test",
  appliesTo: ["desktop", "laptop", "server"],
  contractVersion: 1,
  detectionVersion: 1,
  requiredSources: [],
  optionalSources: [],
  ...extra,
});

function assessmentFor(states, opts = {}) {
  const selectedIds = states.map((_, i) => `check-${i + 1}`);
  const outcomes = states.map((state, i) => ({ check: selectedIds[i], state }));
  return buildAssessment({
    catalogued: opts.catalogued ?? selectedIds.length,
    selectedIds,
    outcomes,
    unrequested: opts.unrequested ?? 0,
    explicitlyExcluded: opts.explicitlyExcluded ?? 0,
    scopeKind: opts.scopeKind ?? "FULL",
    abortKind: opts.abortKind ?? null,
  });
}

const IDENTITY = {
  profileId: "server",
  profileVersion: 1,
  systemClass: "mutable",
  applicabilityPolicyVersion: 1,
};

test("outcome vocabulary is the frozen set", () => {
  assert.deepEqual([...OUTCOME_STATES], [
    "PASS", "FINDINGS", "PARTIAL", "ERROR", "TIMEOUT", "UNAVAILABLE",
    "INVALID_RESULT", "UNKNOWN", "SKIPPED", "ABORTED", "NOT_APPLICABLE",
  ]);
  assert.equal(new Set(OUTCOME_STATES).size, 11);
});

test("score reason registry is closed and ordered", () => {
  assert.deepEqual([...SCORE_REASON_ORDER], [
    "SUBSET_SCOPE", "PARTIAL_EVIDENCE", "CHECK_ERROR", "CHECK_TIMEOUT",
    "CHECK_UNAVAILABLE", "INVALID_RESULT", "CHECK_SKIPPED",
    "RUN_ABORTED_BEFORE_START", "RUN_ABORTED_MID_RUN", "LEGACY_UNKNOWN",
    "NO_APPLICABLE_CHECKS", "NO_COMPLETED_EVIDENCE", "NO_SCORING_EVIDENCE",
  ]);
  assert.equal(new Set(SCORE_REASON_ORDER).size, 13);
  assert.equal(new Set(OUTCOME_REASON_CODES).size, OUTCOME_REASON_CODES.length);
});

test("outcome reason registry is the exact frozen list", () => {
  assert.deepEqual([...OUTCOME_REASON_CODES], [
    "CHECK_THREW",
    "WORKER_FAILED",
    "CHECK_DEADLINE",
    "COMMAND_TIMEOUT",
    "REQUIRED_SOURCE_TIMEOUT",
    "MISSING_TOOL",
    "PERMISSION_DENIED",
    "SOURCE_UNREADABLE",
    "PARTIAL_EVIDENCE",
    "INVALID_FINDING",
    "INVALID_RETURN_TYPE",
    "LEGACY_NO_COMPLETENESS_CLAIM",
    "POLICY_SKIP",
    "NOT_APPLICABLE_PROFILE",
    "NOT_APPLICABLE_ATOMIC",
    "RUN_ABORTED_BEFORE_START",
    "RUN_ABORTED_MID_RUN",
    "FATAL_OUTPUT",
  ]);
});

test("canonicalJson sorts object keys and preserves array order", () => {
  assert.equal(
    canonicalJson({ b: 1, a: [2, 1], nested: { z: true, y: null } }),
    '{"a":[2,1],"b":1,"nested":{"y":null,"z":true}}'
  );
});

test("orderScoreReasons deduplicates and uses registry order", () => {
  assert.deepEqual(
    orderScoreReasons(["NO_SCORING_EVIDENCE", "CHECK_ERROR", "CHECK_ERROR", "SUBSET_SCOPE"]),
    ["SUBSET_SCOPE", "CHECK_ERROR", "NO_SCORING_EVIDENCE"]
  );
  assert.throws(() => orderScoreReasons(["NOT_A_REASON"]), /unknown score reason/);
});

test("classifyOutcome: legacy empty array is UNKNOWN, never PASS", () => {
  const outcome = classifyOutcome({ check: { id: "legacy" }, result: [] });
  assert.equal(outcome.state, "UNKNOWN");
  assert.deepEqual(outcome.reasons.map((r) => r.code), ["LEGACY_NO_COMPLETENESS_CLAIM"]);
  assert.deepEqual(outcome.findings, []);
  assert.equal(outcome.evidenceComplete, false);
});

test("classifyOutcome: legacy valid findings are preserved", () => {
  const finding = { severity: "high", code: "legacy/fault", title: "Legacy fault" };
  const outcome = classifyOutcome({ check: { id: "legacy" }, result: [finding] });
  assert.equal(outcome.state, "UNKNOWN");
  assert.deepEqual(outcome.findings, [finding]);
  assert.equal(outcome.findingsCount, 1);
});

test("classifyOutcome: a thrown check is ERROR / CHECK_THREW", () => {
  const outcome = classifyOutcome({ check: { id: "boom" }, error: new Error("kaboom") });
  assert.equal(outcome.state, "ERROR");
  assert.deepEqual(outcome.reasons.map((r) => r.code), ["CHECK_THREW"]);
  assert.deepEqual(outcome.findings, []);
});

test("classifyOutcome: a timed-out check is TIMEOUT / CHECK_DEADLINE", () => {
  const outcome = classifyOutcome({ check: { id: "slow" }, timedOut: true });
  assert.equal(outcome.state, "TIMEOUT");
  assert.deepEqual(outcome.reasons.map((r) => r.code), ["CHECK_DEADLINE"]);
});

test("classifyOutcome: every explicit outcome state is accepted", () => {
  const reasonByState = {
    PARTIAL: "PARTIAL_EVIDENCE",
    ERROR: "CHECK_THREW",
    TIMEOUT: "CHECK_DEADLINE",
    UNAVAILABLE: "MISSING_TOOL",
    INVALID_RESULT: "INVALID_RETURN_TYPE",
    UNKNOWN: "LEGACY_NO_COMPLETENESS_CLAIM",
    SKIPPED: "POLICY_SKIP",
    ABORTED: "RUN_ABORTED_MID_RUN",
    NOT_APPLICABLE: "NOT_APPLICABLE_PROFILE",
  };
  for (const state of OUTCOME_STATES) {
    const findings = state === "FINDINGS"
      ? [{ severity: "medium", code: "x/y", title: "x" }]
      : [];
    const reasons = state === "PASS" || state === "FINDINGS"
      ? []
      : [{ code: reasonByState[state] }];
    const outcome = classifyOutcome({
      check: { id: "check" },
      result: { state, findings, reasons },
    });
    assert.equal(outcome.state, state, state);
  }
});

test("classifyOutcome: an invalid return type is INVALID_RESULT", () => {
  const outcome = classifyOutcome({ check: { id: "bad" }, result: "not-an-array" });
  assert.equal(outcome.state, "INVALID_RESULT");
  assert.deepEqual(outcome.reasons.map((r) => r.code), ["INVALID_RETURN_TYPE"]);
});

test("buildAssessment: all PASS is COMPLETE / FULL", () => {
  const assessment = assessmentFor(["PASS", "PASS"]);
  assert.equal(assessment.status, "COMPLETE");
  assert.equal(assessment.scopeKind, "FULL");
  assert.equal(assessment.coverage, "FULL");
  assert.equal(assessment.counts.applicable, 2);
  assert.equal(assessment.counts.attempted, 2);
  assert.equal(assessment.counts.completed, 2);
  assert.equal(assessment.counts.pass, 2);
});

test("buildAssessment: COMPLETE is independent of SUBSET scope", () => {
  const assessment = assessmentFor(["PASS", "PASS"], {
    scopeKind: "SUBSET",
    catalogued: 3,
    unrequested: 1,
  });
  assert.equal(assessment.status, "COMPLETE");
  assert.equal(assessment.scopeKind, "SUBSET");
  assert.equal(assessment.coverage, "FULL");
  assert.equal(assessment.counts.catalogued, 3);
  assert.equal(assessment.counts.selected, 2);
  assert.equal(assessment.counts.unrequested, 1);
});

test("buildAssessment: all NOT_APPLICABLE is EMPTY / INCOMPLETE", () => {
  const assessment = assessmentFor(["NOT_APPLICABLE", "NOT_APPLICABLE"]);
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(assessment.coverage, "EMPTY");
  assert.equal(assessment.counts.applicable, 0);
  assert.equal(assessment.counts.notApplicable, 2);
  assert.equal(assessment.counts.attempted, 0);
});

test("buildAssessment: zero completed checks is UNKNOWN coverage", () => {
  const assessment = assessmentFor(["ERROR", "TIMEOUT"]);
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(assessment.coverage, "UNKNOWN");
  assert.equal(assessment.counts.attempted, 2);
  assert.equal(assessment.counts.completed, 0);
});

test("buildAssessment: mixed completed and failed checks is PARTIAL", () => {
  const assessment = assessmentFor(["PASS", "ERROR"]);
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(assessment.coverage, "PARTIAL");
  assert.equal(assessment.counts.applicable, 2);
  assert.equal(assessment.counts.completed, 1);
});

test("buildAssessment: counts reconcile across every terminal state", () => {
  const states = [
    "PASS", "FINDINGS", "PARTIAL", "ERROR", "TIMEOUT", "UNAVAILABLE",
    "INVALID_RESULT", "UNKNOWN", "SKIPPED", "ABORTED", "NOT_APPLICABLE",
  ];
  const assessment = assessmentFor(states, { abortKind: "MID_RUN" });
  const c = assessment.counts;
  assert.equal(c.catalogued, 11);
  assert.equal(c.selected, 11);
  assert.equal(c.applicable, 10);
  assert.equal(c.notApplicable, 1);
  assert.equal(c.attempted, 8);
  assert.equal(c.completed, 2);
  assert.equal(c.skipped, 1);
  assert.equal(c.aborted, 1);
  assert.equal(c.pass, 1);
  assert.equal(c.withFindings, 1);
  assert.equal(c.partial, 1);
  assert.equal(c.error, 1);
  assert.equal(c.timeout, 1);
  assert.equal(c.unavailable, 1);
  assert.equal(c.invalidResult, 1);
  assert.equal(c.unknown, 1);
  assert.equal(assessment.coverage, "PARTIAL");
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(c.catalogued, c.selected + c.unrequested + c.explicitlyExcluded);
  assert.equal(c.selected, c.applicable + c.notApplicable);
  assert.equal(c.applicable, c.attempted + c.skipped + c.aborted);
  assert.equal(c.attempted, c.pass + c.withFindings + c.partial + c.error
    + c.timeout + c.unavailable + c.invalidResult + c.unknown);
  assert.equal(c.completed, c.pass + c.withFindings);
});

test("buildAssessment: aborted outcomes require an abort kind", () => {
  assert.throws(
    () => assessmentFor(["ABORTED"]),
    /aborted outcomes require abortKind/
  );
});

test("buildAssessment: selection counts must reconcile", () => {
  assert.throws(
    () => buildAssessment({
      catalogued: 5,
      selectedIds: ["a"],
      outcomes: [{ check: "a", state: "PASS" }],
    }),
    /catalogued must equal selected/
  );
});

test("buildAssessment: each selected check has exactly one outcome", () => {
  assert.throws(
    () => buildAssessment({
      catalogued: 2,
      selectedIds: ["a", "b"],
      outcomes: [
        { check: "a", state: "PASS" },
        { check: "a", state: "ERROR" },
      ],
    }),
    /duplicate outcome for check/
  );
});

test("checkFingerprint is stable across source ordering and is 32 hex", () => {
  const a = CHECK("a", {
    requiredSources: ["proc:meminfo", "cmd:free"],
    optionalSources: ["cmd:sensors"],
  });
  const b = CHECK("a", {
    requiredSources: ["cmd:free", "proc:meminfo"],
    optionalSources: ["cmd:sensors"],
  });
  assert.equal(checkFingerprint(a), checkFingerprint(b));
  assert.match(checkFingerprint(a), /^[0-9a-f]{32}$/);
});

test("checkFingerprint refuses legacy checks without contract metadata", () => {
  assert.throws(() => checkFingerprint({ id: "legacy" }), /contractVersion is required/);
});

test("applicabilityFingerprint is independent of registry order", () => {
  const checks = [CHECK("memory"), CHECK("disk"), CHECK("ssh")];
  const forward = applicabilityFingerprint({ ...IDENTITY, checks });
  const reverse = applicabilityFingerprint({ ...IDENTITY, checks: [...checks].reverse() });
  assert.equal(forward.setFingerprint, reverse.setFingerprint);
  assert.equal(forward.evidenceIdentity, reverse.evidenceIdentity);
});

test("applicabilityFingerprint: desktop-only change leaves server identity unchanged", () => {
  const serverChecks = [CHECK("memory"), CHECK("disk")];
  const desktopChecks = [CHECK("memory"), CHECK("gpu")];
  const desktopIdentity = { ...IDENTITY, profileId: "desktop" };

  const serverBefore = applicabilityFingerprint({ ...IDENTITY, checks: serverChecks });
  const desktopBefore = applicabilityFingerprint({ ...desktopIdentity, checks: desktopChecks });
  const serverAfter = applicabilityFingerprint({ ...IDENTITY, checks: serverChecks });
  const desktopAfter = applicabilityFingerprint({
    ...desktopIdentity,
    checks: [CHECK("memory"), CHECK("gpu", { detectionVersion: 2 })],
  });

  assert.equal(serverAfter.evidenceIdentity, serverBefore.evidenceIdentity);
  assert.notEqual(desktopAfter.evidenceIdentity, desktopBefore.evidenceIdentity);
});

test("applicabilityFingerprint: profile and system class are identity inputs", () => {
  const checks = [CHECK("memory")];
  const mutable = applicabilityFingerprint({ ...IDENTITY, checks });
  const atomic = applicabilityFingerprint({ ...IDENTITY, systemClass: "atomic", checks });
  const desktop = applicabilityFingerprint({ ...IDENTITY, profileId: "desktop", checks });
  assert.notEqual(mutable.evidenceIdentity, atomic.evidenceIdentity);
  assert.notEqual(mutable.evidenceIdentity, desktop.evidenceIdentity);
});

test("applicabilityFingerprint: SUBSET has no score identity", () => {
  const full = applicabilityFingerprint({ ...IDENTITY, checks: [CHECK("memory")] });
  const subset = applicabilityFingerprint({
    ...IDENTITY,
    checks: [CHECK("memory")],
    scopeKind: "SUBSET",
  });
  assert.equal(subset.scoreIdentity, null);
  assert.equal(subset.selectedSetHash, subset.setFingerprint);
  assert.equal(full.selectedSetHash, null);
  assert.notEqual(subset.evidenceIdentity, full.evidenceIdentity);
});

test("applicabilityFingerprint: explicit empty effective set is valid", () => {
  const result = applicabilityFingerprint({ ...IDENTITY, checks: [] });
  assert.match(result.setFingerprint, /^[0-9a-f]{32}$/);
  assert.match(result.evidenceIdentity, /^[0-9a-f]{32}$/);
  assert.match(result.scoreIdentity, /^[0-9a-f]{32}$/);
});

test("applicabilityFingerprint: omitted checks is rejected", () => {
  assert.throws(
    () => applicabilityFingerprint({ ...IDENTITY }),
    /checks must be an array/
  );
});

test("checkFingerprint: fixed golden vectors", () => {
  const memory = CHECK("memory", {
    contractVersion: 1,
    detectionVersion: 1,
    requiredSources: ["cmd:free", "proc:meminfo"],
    optionalSources: ["cmd:sensors"],
  });
  const disk = CHECK("disk", {
    contractVersion: 1,
    detectionVersion: 2,
    requiredSources: ["cmd:df"],
    optionalSources: [],
  });
  const gpuV2 = CHECK("gpu", {
    contractVersion: 1,
    detectionVersion: 2,
    requiredSources: [],
    optionalSources: [],
  });
  const gpuV3 = CHECK("gpu", {
    contractVersion: 1,
    detectionVersion: 3,
    requiredSources: [],
    optionalSources: [],
  });

  assert.equal(checkFingerprint(memory), "960f2a4cd4a0be0356c17469f6de2c5e");
  assert.equal(checkFingerprint(disk), "b212f05aeadbacc3dbdba62eb60441dc");
  assert.equal(checkFingerprint(gpuV2), "9e017022b046f4fad2d585d4f06cd1f9");
  assert.equal(checkFingerprint(gpuV3), "188e0a6165a472d257e67d75599571b7");
});

test("applicabilityFingerprint: fixed golden identity vectors", () => {
  const memory = CHECK("memory", {
    contractVersion: 1,
    detectionVersion: 1,
    requiredSources: ["cmd:free", "proc:meminfo"],
    optionalSources: ["cmd:sensors"],
  });
  const disk = CHECK("disk", {
    contractVersion: 1,
    detectionVersion: 2,
    requiredSources: ["cmd:df"],
    optionalSources: [],
  });
  const gpuV2 = CHECK("gpu", {
    contractVersion: 1,
    detectionVersion: 2,
    requiredSources: [],
    optionalSources: [],
  });
  const gpuV3 = CHECK("gpu", {
    contractVersion: 1,
    detectionVersion: 3,
    requiredSources: [],
    optionalSources: [],
  });

  const server = applicabilityFingerprint({ ...IDENTITY, checks: [memory, disk] });
  assert.equal(server.setFingerprint, "8b179970de7ca57e25336b330a6e7ad2");
  assert.equal(server.evidenceIdentity, "df8d638210e2082028c3739e26d44987");
  assert.equal(server.scoreIdentity, "aea08bca6cf658fb66799ff0b766e94c");
  assert.equal(server.selectedSetHash, null);

  const desktop = applicabilityFingerprint({
    ...IDENTITY,
    profileId: "desktop",
    checks: [memory, gpuV2],
  });
  assert.equal(desktop.setFingerprint, "253217ce171c5b88675f1be51560cc5d");
  assert.equal(desktop.evidenceIdentity, "089b307a131c31268b51ba1a2144c47e");
  assert.equal(desktop.scoreIdentity, "767cc3e229f9cf771acb7a72b2506678");

  const desktopGpuV3 = applicabilityFingerprint({
    ...IDENTITY,
    profileId: "desktop",
    checks: [memory, gpuV3],
  });
  assert.equal(desktopGpuV3.evidenceIdentity, "32e9a1abd08e63070d02932d6733ef23");

  const subset = applicabilityFingerprint({
    ...IDENTITY,
    checks: [memory],
    scopeKind: "SUBSET",
  });
  assert.equal(subset.setFingerprint, "9d9599ad7df5c92d3468c65b55812a66");
  assert.equal(subset.evidenceIdentity, "d6b709f2cb5f800a3a4d1e0497d0c2ad");
  assert.equal(subset.scoreIdentity, null);
  assert.equal(subset.selectedSetHash, "9d9599ad7df5c92d3468c65b55812a66");
});

test("scoreEligibility: complete FULL with findings is authoritative", () => {
  const assessment = assessmentFor(["PASS", "FINDINGS"]);
  const breakdown = [{ code: "disk/full", severity: "high", title: "Disk full", penalty: 15 }];
  const result = scoreEligibility({
    assessment,
    findings: [{ severity: "high" }],
    score: 85,
    scoreBreakdown: breakdown,
  });
  assert.equal(result.score, 85);
  assert.equal(result.scoreStatus, "AUTHORITATIVE");
  assert.deepEqual(result.scoreReasons, []);
  assert.deepEqual(result.scoreBreakdown, breakdown);
});

test("scoreEligibility: complete FULL with no findings is authoritative 100", () => {
  const assessment = assessmentFor(["PASS", "PASS"]);
  const result = scoreEligibility({
    assessment,
    findings: [],
    score: 100,
    scoreBreakdown: [],
  });
  assert.equal(result.score, 100);
  assert.equal(result.scoreStatus, "AUTHORITATIVE");
  assert.deepEqual(result.scoreReasons, []);
});

test("scoreEligibility: incomplete with completed evidence is WITHHELD", () => {
  const assessment = assessmentFor(["PASS", "ERROR"]);
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["CHECK_ERROR"]);
});

test("scoreEligibility: incomplete with INFO-only findings is WITHHELD", () => {
  const assessment = assessmentFor(["ERROR"]);
  const result = scoreEligibility({
    assessment,
    findings: [{ severity: "info" }],
  });
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["CHECK_ERROR", "NO_COMPLETED_EVIDENCE"]);
});

test("scoreEligibility: complete SUBSET is WITHHELD", () => {
  const assessment = assessmentFor(["PASS", "PASS"], {
    scopeKind: "SUBSET",
    catalogued: 3,
    unrequested: 1,
  });
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["SUBSET_SCOPE"]);
  assert.deepEqual(result.scoreBreakdown, []);
});

test("scoreEligibility: COMPLETE SUBSET with a finding is WITHHELD", () => {
  const assessment = assessmentFor(["PASS", "FINDINGS"], {
    scopeKind: "SUBSET",
    catalogued: 3,
    unrequested: 1,
  });
  const result = scoreEligibility({
    assessment,
    findings: [{ severity: "high" }],
    score: 85,
    scoreBreakdown: [{ severity: "high", penalty: 15 }],
  });
  assert.equal(assessment.status, "COMPLETE");
  assert.equal(assessment.scopeKind, "SUBSET");
  assert.equal(assessment.coverage, "FULL");
  assert.equal(result.score, null);
  assert.notEqual(typeof result.score, "number");
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["SUBSET_SCOPE"]);
  assert.deepEqual(result.scoreBreakdown, []);
});

test("scoreEligibility: T03-08 exact reasons", () => {
  const assessment = assessmentFor(["ERROR"]);
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(assessment.scopeKind, "FULL");
  assert.equal(assessment.coverage, "UNKNOWN");
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "UNAVAILABLE");
  assert.deepEqual(result.scoreReasons, [
    "CHECK_ERROR",
    "NO_COMPLETED_EVIDENCE",
    "NO_SCORING_EVIDENCE",
  ]);
  assert.deepEqual(result.scoreBreakdown, []);
});

test("scoreEligibility: incomplete with a valid finding is WITHHELD", () => {
  const assessment = assessmentFor(["ERROR"]);
  const result = scoreEligibility({
    assessment,
    findings: [{ severity: "high" }],
    score: 100,
    scoreBreakdown: [{ severity: "high", penalty: 15 }],
  });
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["CHECK_ERROR", "NO_COMPLETED_EVIDENCE"]);
  assert.deepEqual(result.scoreBreakdown, []);
});

test("scoreEligibility: legacy UNKNOWN with findings is WITHHELD", () => {
  const assessment = assessmentFor(["UNKNOWN"]);
  const result = scoreEligibility({
    assessment,
    findings: [{ severity: "medium" }],
  });
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "WITHHELD");
  assert.deepEqual(result.scoreReasons, ["LEGACY_UNKNOWN", "NO_COMPLETED_EVIDENCE"]);
});

test("scoreEligibility: no applicable checks is UNAVAILABLE", () => {
  const assessment = assessmentFor(["NOT_APPLICABLE"]);
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(result.scoreStatus, "UNAVAILABLE");
  assert.deepEqual(result.scoreReasons, [
    "NO_APPLICABLE_CHECKS",
    "NO_COMPLETED_EVIDENCE",
    "NO_SCORING_EVIDENCE",
  ]);
});

test("scoreEligibility: partial, skipped and aborted reasons are deterministic", () => {
  const assessment = assessmentFor(["PARTIAL", "SKIPPED", "ABORTED"], { abortKind: "MID_RUN" });
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(result.scoreStatus, "UNAVAILABLE");
  assert.deepEqual(result.scoreReasons, [
    "PARTIAL_EVIDENCE",
    "CHECK_SKIPPED",
    "RUN_ABORTED_MID_RUN",
    "NO_COMPLETED_EVIDENCE",
    "NO_SCORING_EVIDENCE",
  ]);
});

test("scoreEligibility: aborted before start has deterministic reasons", () => {
  const assessment = assessmentFor(["ABORTED"], { abortKind: "BEFORE_START" });
  const result = scoreEligibility({ assessment, findings: [] });
  assert.equal(assessment.status, "INCOMPLETE");
  assert.equal(assessment.coverage, "UNKNOWN");
  assert.equal(result.score, null);
  assert.equal(result.scoreStatus, "UNAVAILABLE");
  assert.deepEqual(result.scoreReasons, [
    "RUN_ABORTED_BEFORE_START",
    "NO_COMPLETED_EVIDENCE",
    "NO_SCORING_EVIDENCE",
  ]);
  assert.deepEqual(result.scoreBreakdown, []);
});

test("scoreEligibility: timeout, unavailable and invalid-result reasons", () => {
  const assessment = assessmentFor(["TIMEOUT", "UNAVAILABLE", "INVALID_RESULT"]);
  const result = scoreEligibility({ assessment, findings: [] });
  assert.deepEqual(result.scoreReasons, [
    "CHECK_TIMEOUT",
    "CHECK_UNAVAILABLE",
    "INVALID_RESULT",
    "NO_COMPLETED_EVIDENCE",
    "NO_SCORING_EVIDENCE",
  ]);
});

test("exitCodeFor: frozen precedence", () => {
  const complete = assessmentFor(["PASS", "PASS"]);
  const incomplete = assessmentFor(["ERROR"]);
  const subset = assessmentFor(["PASS"], {
    scopeKind: "SUBSET",
    catalogued: 2,
    unrequested: 1,
  });

  assert.equal(exitCodeFor({ assessment: complete, canonicalFindings: [] }), 0);
  assert.equal(exitCodeFor({
    assessment: complete,
    canonicalFindings: [{ severity: "medium" }],
  }), 1);
  assert.equal(exitCodeFor({ assessment: incomplete, canonicalFindings: [] }), 3);
  assert.equal(exitCodeFor({ assessment: subset, canonicalFindings: [] }), 0);
  assert.equal(exitCodeFor({
    assessment: subset,
    canonicalFindings: [{ severity: "high" }],
  }), 1);
  assert.equal(exitCodeFor({
    assessment: subset,
    canonicalFindings: [{ severity: "medium" }],
  }), 1);
  assert.equal(exitCodeFor({
    assessment: incomplete,
    canonicalFindings: [{ severity: "high" }],
  }), 1);
  assert.equal(exitCodeFor({
    assessment: incomplete,
    canonicalFindings: [{ severity: "medium" }],
  }), 1);
});

test("exitCodeFor: canonicalFindings is required", () => {
  const complete = assessmentFor(["PASS"]);
  assert.throws(
    () => exitCodeFor({ assessment: complete }),
    /canonicalFindings must be an array/
  );
  assert.equal(exitCodeFor({ assessment: complete, canonicalFindings: [] }), 0);
});
