// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Pure assessment contract.
 *
 * This module owns the run-level vocabulary and arithmetic that the frozen
 * architecture defines independently of the CLI:
 *
 *   - per-check outcome states and reason codes;
 *   - assessment status, scope and coverage;
 *   - count reconciliation;
 *   - profile-scoped applicability fingerprints;
 *   - score eligibility and deterministic score reasons;
 *   - exit-code derivation.
 *
 * It has no filesystem, network, environment or process side effects. The CLI
 * integration is a separate change; this module is the contract the CLI will
 * consume.
 */
import { createHash } from "node:crypto";

/** Every terminal state a selected check can report. */
export const OUTCOME_STATES = Object.freeze([
  "PASS",
  "FINDINGS",
  "PARTIAL",
  "ERROR",
  "TIMEOUT",
  "UNAVAILABLE",
  "INVALID_RESULT",
  "UNKNOWN",
  "SKIPPED",
  "ABORTED",
  "NOT_APPLICABLE",
]);

/**
 * Closed registry for score reasons. The order is the contract's canonical
 * ordering; consumers must not sort alphabetically.
 */
export const SCORE_REASON_ORDER = Object.freeze([
  "SUBSET_SCOPE",
  "PARTIAL_EVIDENCE",
  "CHECK_ERROR",
  "CHECK_TIMEOUT",
  "CHECK_UNAVAILABLE",
  "INVALID_RESULT",
  "CHECK_SKIPPED",
  "RUN_ABORTED_BEFORE_START",
  "RUN_ABORTED_MID_RUN",
  "LEGACY_UNKNOWN",
  "NO_APPLICABLE_CHECKS",
  "NO_COMPLETED_EVIDENCE",
  "NO_SCORING_EVIDENCE",
]);

/** Closed registry for per-check outcome reasons. */
export const OUTCOME_REASON_CODES = Object.freeze([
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

const OUTCOME_SET = new Set(OUTCOME_STATES);
const SCORE_REASON_INDEX = new Map(SCORE_REASON_ORDER.map((code, i) => [code, i]));
const OUTCOME_REASON_SET = new Set(OUTCOME_REASON_CODES);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Deterministic JSON serialization: object keys sorted by code unit, arrays
 * keep their order. Fingerprint inputs sort their arrays explicitly.
 */
export function canonicalJson(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    assert(Number.isFinite(value), "canonicalJson: non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new TypeError(`canonicalJson: unsupported value ${typeof value}`);
}

/** SHA-256, lowercase hex, truncated to the contract's 32 characters. */
export function hashFingerprint(value) {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex").slice(0, 32);
}

/**
 * Deduplicate and order score reasons by the frozen registry. Unknown codes
 * are rejected; execution order must not affect the result.
 */
export function orderScoreReasons(reasons = []) {
  assert(Array.isArray(reasons), "scoreReasons must be an array");
  const seen = new Set();
  for (const code of reasons) {
    assert(typeof code === "string", "score reason must be a string");
    assert(SCORE_REASON_INDEX.has(code), `unknown score reason: ${code}`);
    seen.add(code);
  }
  return [...seen].sort((a, b) => SCORE_REASON_INDEX.get(a) - SCORE_REASON_INDEX.get(b));
}

function normalizeOutcomeReason(reason) {
  const code = typeof reason === "string" ? reason : reason?.code;
  assert(typeof code === "string" && code !== "", "outcome reason must carry a code");
  assert(OUTCOME_REASON_SET.has(code), `unknown outcome reason: ${code}`);
  return { ...(isPlainObject(reason) ? reason : {}), code };
}

function makeOutcome({ check, state, reasons = [], findings = [], invalidFindingCount = 0, evidenceComplete }) {
  assert(OUTCOME_SET.has(state), `unknown outcome state: ${state}`);
  assert(Array.isArray(findings), "outcome findings must be an array");
  const normalizedReasons = reasons.map(normalizeOutcomeReason);
  return {
    check: check ?? null,
    state,
    reasons: normalizedReasons,
    findings,
    findingsCount: findings.length,
    invalidFindingCount,
    evidenceComplete: typeof evidenceComplete === "boolean"
      ? evidenceComplete
      : state === "PASS" || state === "FINDINGS",
  };
}

/**
 * Classify one check result.
 *
 * M0 rule: a raw array carries no completeness evidence, so it is UNKNOWN even
 * when empty. Findings are preserved. A thrown check is ERROR regardless of
 * missing legacy metadata. An explicit outcome envelope is trusted after its
 * state and reason codes are validated.
 */
export function classifyOutcome({ check = {}, result, error, timedOut = false } = {}) {
  const id = check?.id ?? null;
  if (error) {
    return makeOutcome({
      check: id,
      state: "ERROR",
      reasons: [{ code: "CHECK_THREW" }],
      findings: [],
    });
  }
  if (timedOut) {
    return makeOutcome({
      check: id,
      state: "TIMEOUT",
      reasons: [{ code: "CHECK_DEADLINE" }],
      findings: [],
    });
  }
  if (Array.isArray(result)) {
    return makeOutcome({
      check: id,
      state: "UNKNOWN",
      reasons: [{ code: "LEGACY_NO_COMPLETENESS_CLAIM" }],
      findings: result,
    });
  }
  if (isPlainObject(result) && OUTCOME_SET.has(result.state)) {
    return makeOutcome({
      check: id,
      state: result.state,
      reasons: Array.isArray(result.reasons) ? result.reasons : [],
      findings: Array.isArray(result.findings) ? result.findings : [],
      invalidFindingCount: Number.isInteger(result.invalidFindingCount) ? result.invalidFindingCount : 0,
      evidenceComplete: result.evidence?.requiredComplete,
    });
  }
  return makeOutcome({
    check: id,
    state: "INVALID_RESULT",
    reasons: [{ code: "INVALID_RETURN_TYPE" }],
    findings: [],
  });
}

function coverageFor(counts) {
  if (counts.applicable === 0) return "EMPTY";
  if (counts.completed === 0) return "UNKNOWN";
  if (counts.completed === counts.applicable) return "FULL";
  return "PARTIAL";
}

/**
 * Build the run-level assessment from the selected checks and their outcomes.
 *
 * `selectedIds` is the selected set before applicability; outcomes must be one
 * per selected check, including NOT_APPLICABLE. `catalogued` is the full
 * catalog size; `unrequested` and `explicitlyExcluded` are selection counts.
 */
export function buildAssessment({
  catalogued,
  selectedIds,
  outcomes,
  unrequested = 0,
  explicitlyExcluded = 0,
  scopeKind = "FULL",
  abortKind = null,
} = {}) {
  assert(Array.isArray(selectedIds), "selectedIds must be an array");
  assert(Array.isArray(outcomes), "outcomes must be an array");
  assert(scopeKind === "FULL" || scopeKind === "SUBSET", `unknown scopeKind: ${scopeKind}`);
  assert(selectedIds.length === outcomes.length, "outcomes must match the selected checks one-for-one");
  assert(new Set(selectedIds).size === selectedIds.length, "selectedIds must be unique");

  const cataloguedCount = catalogued ?? selectedIds.length + unrequested + explicitlyExcluded;
  assert(Number.isInteger(cataloguedCount) && cataloguedCount >= 0, "catalogued must be a non-negative integer");
  assert(Number.isInteger(unrequested) && unrequested >= 0, "unrequested must be a non-negative integer");
  assert(Number.isInteger(explicitlyExcluded) && explicitlyExcluded >= 0, "explicitlyExcluded must be a non-negative integer");
  assert(
    cataloguedCount === selectedIds.length + unrequested + explicitlyExcluded,
    "catalogued must equal selected + unrequested + explicitlyExcluded"
  );
  if (scopeKind === "FULL") {
    assert(unrequested === 0, "a FULL assessment cannot have unrequested checks");
    assert(explicitlyExcluded === 0, "a FULL assessment cannot have explicitly excluded checks");
  }

  const counts = {
    catalogued: cataloguedCount,
    selected: selectedIds.length,
    unrequested,
    explicitlyExcluded,
    applicable: 0,
    notApplicable: 0,
    attempted: 0,
    completed: 0,
    pass: 0,
    withFindings: 0,
    partial: 0,
    error: 0,
    timeout: 0,
    unavailable: 0,
    invalidResult: 0,
    unknown: 0,
    skipped: 0,
    aborted: 0,
  };

  const selected = new Set(selectedIds);
  const seenOutcomes = new Set();
  for (const outcome of outcomes) {
    assert(isPlainObject(outcome), "outcome must be an object");
    assert(selected.has(outcome.check), `outcome for unselected check: ${outcome.check}`);
    assert(!seenOutcomes.has(outcome.check), `duplicate outcome for check: ${outcome.check}`);
    seenOutcomes.add(outcome.check);
    assert(OUTCOME_SET.has(outcome.state), `unknown outcome state: ${outcome.state}`);
    switch (outcome.state) {
      case "PASS": counts.pass += 1; break;
      case "FINDINGS": counts.withFindings += 1; break;
      case "PARTIAL": counts.partial += 1; break;
      case "ERROR": counts.error += 1; break;
      case "TIMEOUT": counts.timeout += 1; break;
      case "UNAVAILABLE": counts.unavailable += 1; break;
      case "INVALID_RESULT": counts.invalidResult += 1; break;
      case "UNKNOWN": counts.unknown += 1; break;
      case "SKIPPED": counts.skipped += 1; break;
      case "ABORTED": counts.aborted += 1; break;
      case "NOT_APPLICABLE": counts.notApplicable += 1; break;
      default: assert(false, `unhandled outcome state: ${outcome.state}`);
    }
  }

  counts.applicable = counts.selected - counts.notApplicable;
  counts.attempted = counts.pass + counts.withFindings + counts.partial + counts.error
    + counts.timeout + counts.unavailable + counts.invalidResult + counts.unknown;
  counts.completed = counts.pass + counts.withFindings;

  assert(
    counts.selected === counts.applicable + counts.notApplicable,
    "selected must equal applicable + notApplicable"
  );
  assert(
    counts.applicable === counts.attempted + counts.skipped + counts.aborted,
    "applicable must equal attempted + skipped + aborted"
  );
  assert(
    counts.selected === counts.pass + counts.withFindings + counts.partial + counts.error
      + counts.timeout + counts.unavailable + counts.invalidResult + counts.unknown
      + counts.skipped + counts.aborted + counts.notApplicable,
    "selected must equal the sum of all terminal states"
  );

  if (counts.aborted > 0) {
    assert(
      abortKind === "BEFORE_START" || abortKind === "MID_RUN",
      "aborted outcomes require abortKind BEFORE_START or MID_RUN"
    );
  }

  const coverage = coverageFor(counts);
  return {
    status: coverage === "FULL" ? "COMPLETE" : "INCOMPLETE",
    scopeKind,
    coverage,
    counts,
    abortKind: counts.aborted > 0 ? abortKind : null,
  };
}

/**
 * Score eligibility.
 *
 * A numeric score is returned only for a COMPLETE, FULL assessment. Every
 * other assessment gets `score: null`, `scoreBreakdown: []`, and deterministic
 * reasons. The caller owns the arithmetic; this function owns the gate.
 */
export function scoreEligibility({ assessment, findings = [], score = null, scoreBreakdown = [] } = {}) {
  assert(isPlainObject(assessment), "assessment is required");
  assert(Array.isArray(findings), "findings must be an array");
  assert(Array.isArray(scoreBreakdown), "scoreBreakdown must be an array");

  const counts = assessment.counts;
  assert(isPlainObject(counts), "assessment.counts is required");

  const hasValidatedFindings = findings.length > 0;
  const hasCompletedEvidence = counts.completed >= 1;
  const hasScoreBasis = hasValidatedFindings || hasCompletedEvidence;

  if (assessment.status === "COMPLETE" && assessment.scopeKind === "FULL") {
    assert(
      typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 100,
      "an authoritative assessment requires a numeric score between 0 and 100"
    );
    return {
      score,
      scoreStatus: "AUTHORITATIVE",
      scoreBreakdown,
      scoreReasons: [],
    };
  }

  const reasons = [];
  if (assessment.scopeKind === "SUBSET") reasons.push("SUBSET_SCOPE");
  if (counts.partial > 0) reasons.push("PARTIAL_EVIDENCE");
  if (counts.error > 0) reasons.push("CHECK_ERROR");
  if (counts.timeout > 0) reasons.push("CHECK_TIMEOUT");
  if (counts.unavailable > 0) reasons.push("CHECK_UNAVAILABLE");
  if (counts.invalidResult > 0) reasons.push("INVALID_RESULT");
  if (counts.skipped > 0) reasons.push("CHECK_SKIPPED");
  if (counts.aborted > 0) {
    assert(
      assessment.abortKind === "BEFORE_START" || assessment.abortKind === "MID_RUN",
      "aborted assessment requires abortKind"
    );
    reasons.push(assessment.abortKind === "BEFORE_START"
      ? "RUN_ABORTED_BEFORE_START"
      : "RUN_ABORTED_MID_RUN");
  }
  if (counts.unknown > 0) reasons.push("LEGACY_UNKNOWN");
  if (counts.applicable === 0) reasons.push("NO_APPLICABLE_CHECKS");
  if (counts.completed === 0) reasons.push("NO_COMPLETED_EVIDENCE");

  const scoreStatus = hasScoreBasis ? "WITHHELD" : "UNAVAILABLE";
  if (scoreStatus === "UNAVAILABLE") reasons.push("NO_SCORING_EVIDENCE");

  return {
    score: null,
    scoreStatus,
    scoreBreakdown: [],
    scoreReasons: orderScoreReasons(reasons),
  };
}

/**
 * Exit code for a produced assessment.
 *
 * `canonicalFindings` is the validated, deduplicated, non-ignored finding set
 * BEFORE story aggregation. Do not pass post-story display findings: story
 * parents must not replace the canonical exit set.
 *
 * Fatal invocation/usage/output failures are handled by the CLI before this
 * function. Findings outrank assessment status: an incomplete run with a
 * validated HIGH/MEDIUM still exits 1 so the finding is not hidden.
 * A non-authoritative score does not imply an incomplete assessment: a
 * COMPLETE SUBSET run without HIGH/MEDIUM exits 0.
 */
export function exitCodeFor({ assessment, canonicalFindings } = {}) {
  assert(isPlainObject(assessment), "assessment is required");
  assert(Array.isArray(canonicalFindings), "canonicalFindings must be an array");
  if (canonicalFindings.some((f) => f && (f.severity === "high" || f.severity === "medium"))) return 1;
  return assessment.status === "COMPLETE" ? 0 : 3;
}

function assertStringArray(value, label) {
  assert(Array.isArray(value), `${label} must be an array`);
  for (const item of value) assert(typeof item === "string", `${label} must contain strings`);
}

/**
 * Per-check identity input. The frozen contract requires explicit contract and
 * detection versions; legacy checks without them cannot be fingerprinted.
 */
export function checkFingerprint(check) {
  assert(isPlainObject(check), "check must be an object");
  assert(typeof check.id === "string" && check.id !== "", "check.id is required");
  assert(Number.isInteger(check.contractVersion) && check.contractVersion >= 1, `check ${check.id}: contractVersion is required`);
  assert(Number.isInteger(check.detectionVersion) && check.detectionVersion >= 1, `check ${check.id}: detectionVersion is required`);
  assertStringArray(check.requiredSources ?? [], `check ${check.id}: requiredSources`);
  assertStringArray(check.optionalSources ?? [], `check ${check.id}: optionalSources`);
  const requiredSources = [...(check.requiredSources ?? [])].sort();
  const optionalSources = [...(check.optionalSources ?? [])].sort();
  return hashFingerprint({
    id: check.id,
    contractVersion: check.contractVersion,
    detectionVersion: check.detectionVersion,
    requiredSources,
    optionalSources,
  });
}

/**
 * Profile-scoped applicability fingerprint.
 *
 * `checks` must be the effective applicable set for the evaluated profile and
 * system class. Callers are responsible for applying `appliesTo` and
 * `skipOnAtomic`; this function hashes exactly what was measured. The hash is
 * independent of registry order and does not include the global catalog.
 */
export function applicabilityFingerprint({
  profileId,
  profileVersion,
  systemClass,
  applicabilityPolicyVersion,
  checks,
  scopeKind = "FULL",
  scoringVersion = 3,
} = {}) {
  assert(profileId === "desktop" || profileId === "laptop" || profileId === "server", `unknown profileId: ${profileId}`);
  assert(Number.isInteger(profileVersion) && profileVersion >= 1, "profileVersion must be a positive integer");
  assert(systemClass === "mutable" || systemClass === "atomic", `unknown systemClass: ${systemClass}`);
  assert(
    Number.isInteger(applicabilityPolicyVersion) && applicabilityPolicyVersion >= 1,
    "applicabilityPolicyVersion must be a positive integer"
  );
  assert(scopeKind === "FULL" || scopeKind === "SUBSET", `unknown scopeKind: ${scopeKind}`);
  assert(Number.isInteger(scoringVersion) && scoringVersion >= 1, "scoringVersion must be a positive integer");
  assert(Array.isArray(checks), "checks must be an array");
  assert(new Set(checks.map((c) => c.id)).size === checks.length, "checks must be unique");

  const fingerprints = checks.map(checkFingerprint).sort();
  const setFingerprint = hashFingerprint(fingerprints);
  const evidenceIdentity = hashFingerprint({
    kind: scopeKind,
    profileId,
    profileVersion,
    systemClass,
    applicabilityPolicyVersion,
    setFingerprint,
  });
  return {
    setFingerprint,
    evidenceIdentity,
    scoreIdentity: scopeKind === "FULL" ? hashFingerprint({ evidenceIdentity, scoringVersion }) : null,
    selectedSetHash: scopeKind === "SUBSET" ? setFingerprint : null,
  };
}
