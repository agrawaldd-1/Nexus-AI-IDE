import crypto from 'node:crypto';
import { z } from 'zod';

export const SEVERITY_LEVELS = Object.freeze(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']);

export function normalizeReviewSeverity(sev) {
  const s = String(sev || 'INFO').trim().toUpperCase();
  if (SEVERITY_LEVELS.includes(s)) return s;
  if (s === 'ERROR' || s === 'BLOCKER') return 'HIGH';
  if (s === 'WARNING') return 'MEDIUM';
  if (s === 'SUGGESTION') return 'LOW';
  return 'INFO';
}

export function mapSeverityToLegacy(sev) {
  const norm = normalizeReviewSeverity(sev);
  if (norm === 'CRITICAL' || norm === 'HIGH') return 'error';
  if (norm === 'MEDIUM') return 'warning';
  return 'suggestion';
}

export const StructuredFindingSchema = z.object({
  severity: z.enum(SEVERITY_LEVELS),
  criterion: z.string().min(1),
  path: z.string().min(1),
  evidence: z.string().min(1),
  suggestedFix: z.string().min(1),
});

/**
 * Phase 9 Independent Review Engine.
 * Builds EvidenceManifests attributing pre-existing vs agent changes,
 * enforces deterministic completion gates, and persists review records in SQLite.
 */
export class ReviewEngine {
  /**
   * @param {object} opts
   * @param {import('../persistence/database.js').NexusDatabase} opts.db
   * @param {import('../verification/adapter-registry.js').VerificationAdapterRegistry} [opts.adapterRegistry]
   */
  constructor({ db, adapterRegistry = null }) {
    this.db = db;
    this.adapterRegistry = adapterRegistry;
  }

  buildEvidenceManifest({
    runId,
    taskId,
    workspaceRoot,
    evidence,
    preExistingDirtyFiles = [],
    verificationResults = [],
  }) {
    const preSet = new Set(preExistingDirtyFiles);
    const allChanged = evidence?.actualChangedFiles ?? [];
    const agentChangedFiles = allChanged.filter((f) => !preSet.has(f));
    const preExistingFiles = allChanged.filter((f) => preSet.has(f));
    const testWeakening = this.adapterRegistry
      ? this.adapterRegistry.detectAcceptanceTestWeakening({ gitDiff: evidence?.gitDiff ?? '' })
      : { weakened: false, reasons: [] };

    const manifest = {
      manifestId: `man-${crypto.randomUUID()}`,
      runId,
      taskId,
      workspaceRoot,
      snapshotDigest: evidence?.snapshotDigest ?? null,
      agentChangedFiles,
      preExistingDirtyFiles: preExistingFiles,
      outOfScopeChangedFiles: evidence?.outOfScopeChangedFiles ?? [],
      verificationSpecIds: verificationResults.map((v) => v.verificationSpecId ?? v.commandId),
      testWeakening,
      createdAt: new Date().toISOString(),
    };

    if (this.db) {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO evidence_manifests
           (manifest_id, run_id, task_id, snapshot_digest, payload_json, collected_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          manifest.manifestId,
          runId,
          taskId,
          manifest.snapshotDigest ?? '',
          JSON.stringify(manifest),
          manifest.createdAt,
        );
    }

    return manifest;
  }

  /**
   * Authoritatively evaluate completion gates.
   * A Supervisor PASS cannot override failed tests, stale evidence, out-of-scope edits,
   * acceptance-test weakening, or unresolved CRITICAL/HIGH findings.
   */
  evaluateCompletionGates({
    manifest,
    verificationResults = [],
    reviewResult,
  }) {
    const normalizedFindings = (reviewResult?.findings ?? []).map((f) => ({
      ...f,
      severity5: normalizeReviewSeverity(f?.severity),
    }));

    const blockingReasons = [];
    if (manifest?.outOfScopeChangedFiles?.length > 0) {
      blockingReasons.push(`Out-of-scope modifications: ${manifest.outOfScopeChangedFiles.join(', ')}`);
    }
    if (manifest?.testWeakening?.weakened) {
      blockingReasons.push(`Acceptance-test weakening detected: ${manifest.testWeakening.reasons.join('; ')}`);
    }
    const failedRequired = verificationResults.filter((v) => v.required !== false && !v.passed);
    if (failedRequired.length > 0 || verificationResults.length === 0) {
      blockingReasons.push('Required deterministic verification did not pass.');
    }
    const openCriticalOrHigh = normalizedFindings.filter(
      (f) => f.severity5 === 'CRITICAL' || f.severity5 === 'HIGH',
    );
    if (reviewResult?.verdict === 'PASS' && openCriticalOrHigh.length > 0) {
      blockingReasons.push(`Open ${openCriticalOrHigh[0].severity5} review finding(s) prevent PASS.`);
    }

    const passed = reviewResult?.verdict === 'PASS' && blockingReasons.length === 0;
    return {
      passed,
      effectiveVerdict: passed
        ? 'PASS'
        : reviewResult?.verdict === 'BLOCKED' || manifest?.outOfScopeChangedFiles?.length > 0
          ? 'BLOCKED'
          : 'CHANGES_REQUIRED',
      blockingReasons,
      findings: normalizedFindings,
    };
  }

  recordReview({ runId, taskId, projectId = 'default', reviewerProvider, evidenceDigest = null, reviewResult, gateResult }) {
    if (!this.db) return null;
    const reviewId = `rev-${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO review_results (review_id, run_id, task_id, project_id, reviewer_provider, verdict, summary, evidence_digest, payload_json, reviewed_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          reviewId,
          runId,
          taskId,
          projectId,
          reviewerProvider,
          gateResult.effectiveVerdict,
          reviewResult?.summary ?? '',
          evidenceDigest,
          JSON.stringify({ reviewResult, gateResult }),
          now,
        );

      for (const f of gateResult.findings ?? []) {
        this.db
          .prepare(
            `INSERT INTO review_findings (finding_id, review_id, severity, criterion, path, evidence, suggested_fix)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `fnd-${crypto.randomUUID()}`,
            reviewId,
            f.severity5,
            f.criterion ?? 'Verification',
            f.path ?? '.',
            f.evidence ?? '',
            f.suggestedFix ?? '',
          );
      }
    });

    return reviewId;
  }
}
