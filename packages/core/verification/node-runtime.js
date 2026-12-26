import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ProviderError } from '../../shared/errors.js';

let cachedRuntime = null;

function probeNodeCandidate(candidatePath) {
  if (!candidatePath || !fs.existsSync(candidatePath)) return null;
  const base = path.basename(candidatePath).toLowerCase();
  if (base.includes('electron')) return null;

  const res = spawnSync(
    candidatePath,
    ['-p', 'JSON.stringify({ node: process.versions.node, electron: process.versions.electron || null })'],
    {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 5000,
    },
  );
  if (res.status !== 0 || !res.stdout) return null;
  try {
    const parsed = JSON.parse(res.stdout.trim());
    if (parsed.electron) return null;
    const major = Number(String(parsed.node || '').split('.')[0]);
    if (!Number.isInteger(major) || major < 20) return null;
    return {
      exe: path.resolve(candidatePath),
      version: parsed.node,
      major,
      supportsPermissionModel: major >= 22,
    };
  } catch {
    return null;
  }
}

/**
 * Discover and validate a trusted standalone Node.js runtime.
 * Never returns an Electron executable, and never accepts renderer/agent-supplied paths.
 */
export function discoverTrustedNodeRuntime({ forceRefresh = false } = {}) {
  if (cachedRuntime && !forceRefresh) return cachedRuntime;

  const candidates = [];
  if (!process.versions?.electron) {
    candidates.push(process.execPath);
  }

  if (process.platform === 'win32') {
    const whereRes = spawnSync('where.exe', ['node.exe'], {
      shell: false,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 3000,
    });
    if (whereRes.status === 0 && whereRes.stdout) {
      for (const line of whereRes.stdout.split(/\r?\n/)) {
        if (line.trim()) candidates.push(line.trim());
      }
    }
    candidates.push('C:\\Program Files\\nodejs\\node.exe');
    if (process.env.ProgramFiles) {
      candidates.push(path.join(process.env.ProgramFiles, 'nodejs', 'node.exe'));
    }
  } else {
    const whichRes = spawnSync('which', ['node'], {
      shell: false,
      encoding: 'utf8',
      timeout: 3000,
    });
    if (whichRes.status === 0 && whichRes.stdout) {
      candidates.push(whichRes.stdout.trim());
    }
  }

  for (const candidate of [...new Set(candidates)]) {
    const probed = probeNodeCandidate(candidate);
    if (probed) {
      cachedRuntime = probed;
      return probed;
    }
  }

  throw new ProviderError(
    'No trusted standalone Node.js runtime (>= 20) could be verified. Electron executables cannot be used for project verification.',
    { provider: 'verification', code: 'trusted_node_runtime_unavailable' },
  );
}

export function clearTrustedNodeRuntimeCache() {
  cachedRuntime = null;
}
