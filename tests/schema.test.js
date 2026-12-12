// SPDX-License-Identifier: GPL-3.0-or-later
import { test } from "node:test";
import assert from "node:assert/strict";
import { reportSchema } from "../src/schema.js";

test("reportSchema: is a draft-07 schema with the core report shape", () => {
  assert.equal(reportSchema.$schema, "http://json-schema.org/draft-07/schema#");
  assert.equal(reportSchema.type, "object");
  for (const key of ["schemaVersion", "tool", "version", "generatedAt", "findings"]) {
    assert.ok(reportSchema.required.includes(key), `required should include ${key}`);
  }
  assert.equal(reportSchema.properties.schemaVersion.const, 1);
  assert.equal(reportSchema.properties.tool.const, "linvisor");
});

test("reportSchema: finding definition requires check/code/severity/title", () => {
  const finding = reportSchema.definitions.finding;
  for (const key of ["id", "check", "code", "severity", "title"]) {
    assert.ok(finding.required.includes(key), `finding should require ${key}`);
  }
  assert.deepEqual(finding.properties.severity.enum, ["high", "medium", "info"]);
});

test("reportSchema: a real report validates against its own schema", () => {
  // Structural check with the minimal validator: every required key present.
  const report = {
    schemaVersion: 1,
    tool: "linvisor",
    version: "0.1.0",
    generatedAt: "2026-08-18T00:00:00.000Z",
    durationMs: 42,
    score: 85,
    newCount: 1,
    fixedCount: 0,
    counts: { high: 1, medium: 0, info: 2 },
    diffSinceLast: { added: [{ severity: "high", title: "x" }], fixed: [] },
    system: { kind: "laptop" },
    findings: [
      { id: 1, check: "memory", code: "memory/x", dedupeKey: null, severity: "high", title: "x", detail: null, evidence: "e", fix: "f", confidence: "high", isNew: true },
    ],
  };
  for (const key of reportSchema.required) {
    assert.ok(key in report, `report should carry ${key}`);
  }
  assert.equal(reportSchema.properties.findings.items.$ref, "#/definitions/finding");
  assert.equal(reportSchema.properties.system.properties.kind.enum.includes("server"), true);
});

test("reportSchema: documents every optional top-level field the payload carries", () => {
  // Phase 5: the machine channel's contract covers the whole payload.
  for (const key of [
    "nextAction", "cleanStreak", "scoreDelta", "previousScore",
    "lastRunAt", "unchanged", "scoreBreakdown", "durations",
    "diffSinceLast", "historyDisabled", "changeMessage", "skippedChecks",
    "checksAtomicSkipped", "ignoredCount",
  ]) {
    assert.ok(key in reportSchema.properties, `schema should document ${key}`);
  }
});

test("reportSchema: nullable fields allow null where the runtime emits null", () => {
  // pickNextFinding returns null on fixless machines; scoreDelta/previousScore/
  // lastRunAt are null without history. A schema that forbids null would
  // reject honest payloads.
  for (const key of ["nextAction", "scoreDelta", "previousScore", "lastRunAt"]) {
    const t = reportSchema.properties[key].type;
    assert.ok(Array.isArray(t) && t.includes("null"), `${key} must allow null`);
  }
  assert.equal(reportSchema.properties.scoreBreakdown.items.required.includes("penalty"), true);
});
