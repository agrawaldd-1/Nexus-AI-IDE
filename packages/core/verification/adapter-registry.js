import { discoverTrustedNodeRuntime } from './node-runtime.js';

/**
 * Extensible Phase 9 Verification Adapter Registry.
 * Validates available language runtimes honestly and detects acceptance-test weakening.
 */
export class VerificationAdapterRegistry {
  constructor(opts = {}) {
    this.discoverNode = opts.discoverNode ?? discoverTrustedNodeRuntime;
  }

  listAdapters() {
    let nodeAvailable = false;
    let nodeVersion = null;
    let nodeReason = null;
    try {
      const info = this.discoverNode();
      nodeAvailable = true;
      nodeVersion = info.version;
    } catch (err) {
      nodeReason = err?.message || 'Trusted Node.js runtime not found.';
    }

    return [
      {
        id: 'node',
        name: 'Node.js Test Runner (node --test)',
        available: nodeAvailable,
        version: nodeVersion,
        reason: nodeReason,
        isolation: 'node_permission_plus_fixture_registry',
      },
      {
        id: 'python',
        name: 'Python (pytest)',
        available: false,
        version: null,
        reason: 'Deferred: Python verification adapter not yet validated for isolated execution.',
        isolation: 'unavailable',
      },
      {
        id: 'java',
        name: 'Java (Maven / Gradle)',
        available: false,
        version: null,
        reason: 'Deferred: Java verification adapter not yet validated for isolated execution.',
        isolation: 'unavailable',
      },
    ];
  }

  /**
   * Detect if git diff / changes weakened acceptance tests by skipping tests or deleting assertions.
   * @param {object} params
   * @param {string} [params.gitDiff='']
   * @returns {{ weakened: boolean, reasons: string[] }}
   */
  detectAcceptanceTestWeakening({ gitDiff = '' } = {}) {
    const reasons = [];
    const lines = String(gitDiff || '').split(/\r?\n/);

    let currentFile = '';
    for (const line of lines) {
      if (line.startsWith('+++ b/')) {
        currentFile = line.slice(6).trim();
        continue;
      }
      const isTestFile = /(\.test\.|\.spec\.|__tests__)/i.test(currentFile);
      if (!isTestFile) continue;

      // Detect newly added .skip / .only / xit / xtest
      if (line.startsWith('+') && !line.startsWith('+++')) {
        if (/\b(it|test|describe)\.(skip|only|todo)\s*\(/.test(line) || /\b(xit|xtest|xdescribe)\s*\(/.test(line)) {
          reasons.push(`Skipped or disabled test added in ${currentFile}: ${line.slice(1).trim().slice(0, 80)}`);
        }
      }
      // Detect removed test assertions or test cases without replacement
      if (line.startsWith('-') && !line.startsWith('---')) {
        if (/\bassert\.(equal|strictEqual|deepStrictEqual|ok|throws|rejects)\b/.test(line)) {
          // Check if the diff added back an assertion; if not, flag potential weakening
          const hasReplacementAssert = lines.some(
            (l) => l.startsWith('+') && !l.startsWith('+++') && /\bassert\.|\bexpect\(/.test(l),
          );
          if (!hasReplacementAssert) {
            reasons.push(`Assertion removed without replacement in ${currentFile}`);
          }
        }
      }
    }

    return {
      weakened: reasons.length > 0,
      reasons: [...new Set(reasons)],
    };
  }
}
