import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ProviderError } from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';

/**
 * Run a short trusted executable command without shell interpolation.
 * @param {string} exePath
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string }>}
 */
function execArgv(exePath, args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(exePath, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = [];
    const err = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(
          new ProviderError(`Timed out running ${path.basename(exePath)} ${args.join(' ')}`, {
            provider: 'antigravity',
            code: 'cli_timeout',
          }),
        );
      }
    }, timeoutMs);

    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(e);
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({
          code,
          stdout: Buffer.concat(out).toString('utf8'),
          stderr: Buffer.concat(err).toString('utf8'),
        });
      }
    });
  });
}

/**
 * Safely detect the unmodified official Antigravity CLI executable path.
 * Checks explicit override, PATH (`where.exe agy`), and `%USERPROFILE%\.gemini\bin\agy.exe`.
 * @param {object} [opts]
 * @param {string} [opts.overridePath]
 * @returns {Promise<{ found: boolean, exePath: string|null, source: string|null }>}
 */
export async function detectAgyExecutable(opts = {}) {
  if (opts.overridePath) {
    const resolved = path.resolve(opts.overridePath);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
      return { found: true, exePath: resolved, source: 'override' };
    }
    return { found: false, exePath: null, source: 'override_missing' };
  }

  try {
    const whereExe = process.platform === 'win32' ? 'where.exe' : 'which';
    const res = await execArgv(whereExe, ['agy'], 5_000);
    if (res.code === 0) {
      const firstLine = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && fs.existsSync(l));
      if (firstLine) {
        return { found: true, exePath: path.resolve(firstLine), source: 'path' };
      }
    }
  } catch {
    // Fall through to standard official install path.
  }

  const exeName = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const defaultPath = path.join(os.homedir(), '.gemini', 'bin', exeName);
  if (fs.existsSync(defaultPath) && fs.statSync(defaultPath).isFile()) {
    return { found: true, exePath: path.resolve(defaultPath), source: 'user_gemini_bin' };
  }

  return { found: false, exePath: null, source: null };
}

/**
 * Query installed Antigravity CLI version via `--version`.
 * @param {string} exePath
 * @returns {Promise<string>}
 */
export async function getAgyVersion(exePath) {
  const res = await execArgv(exePath, ['--version'], 10_000);
  if (res.code !== 0) {
    throw new ProviderError(`agy --version failed (exit ${res.code}): ${redactSensitiveText(res.stderr)}`, {
      provider: 'antigravity',
      code: 'version_check_failed',
    });
  }
  return res.stdout.trim();
}

/**
 * Check Antigravity CLI authentication status via `login --status` without reading credential files.
 * @param {string} exePath
 * @returns {Promise<{ signedIn: boolean, authMethod: string, message: string }>}
 */
export async function getAgyAuthStatus(exePath) {
  const res = await execArgv(exePath, ['login', '--status'], 10_000);
  const combined = redactSensitiveText(`${res.stdout}\n${res.stderr}`.trim());
  const signedIn = res.code === 0;
  const authMethod = /google oauth/i.test(combined)
    ? 'google_oauth'
    : /api key/i.test(combined)
      ? 'api_key'
      : 'unknown';
  return {
    signedIn,
    authMethod,
    message: combined,
  };
}
