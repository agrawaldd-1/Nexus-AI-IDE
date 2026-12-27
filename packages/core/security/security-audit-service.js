import { spawnSync } from 'node:child_process';

/**
 * Phase 12 Security & Isolation Audit Service.
 * Honestly classifies host isolation capabilities without silently altering OS configuration.
 */
export function getSecurityAuditStatus() {
  let dockerAvailable = false;
  let dockerReason = 'Docker Desktop daemon is not running or unavailable on this host.';
  try {
    const res = spawnSync('docker', ['info'], {
      shell: false,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    if (!res.error && res.status === 0) {
      dockerAvailable = true;
      dockerReason = null;
    }
  } catch {
    // Docker unavailable
  }

  return {
    // Docker daemon presence alone never implies verified container execution isolation.
    realProjectAutonomousExecution: 'BLOCKED_ISOLATION_UNAVAILABLE',
    containerIsolation: {
      available: false,
      dockerDaemonDetected: dockerAvailable,
      verified: false,
      reason: dockerAvailable
        ? 'Docker daemon detected, but verified container sandbox enforcement is not yet enabled.'
        : dockerReason,
    },
    trustedFixtureIsolation: {
      available: true,
      mechanism: 'FixtureRegistry + Node.js --permission (defense-in-depth)',
    },
    electronSecurity: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      cspEnforced: true,
    },
    expressSecurity: {
      bindHost: '127.0.0.1',
      perLaunchBearerAuth: true,
      originAndHostValidated: true,
    },
    credentialStorage: {
      providerTokens: 'Windows DPAPI (AppData/NexusAIIDE/poc-auth)',
      storedInSqlite: false,
      storedInWorkspace: false,
    },
  };
}
