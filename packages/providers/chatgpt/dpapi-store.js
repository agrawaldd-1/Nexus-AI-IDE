import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { calculateJwkThumbprintUri, exportJWK, generateKeyPair } from 'jose';
import { assertOutsideWorkspace } from '../../shared/security/workspace-guard.js';
import { ProviderError } from '../../shared/errors.js';

const PROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$b64 = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrEmpty($b64)) { throw "Empty DPAPI input" }',
  '$bytes = [Convert]::FromBase64String($b64)',
  '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($enc))',
].join('; ');

const UNPROTECT_SCRIPT = [
  'Add-Type -AssemblyName System.Security',
  '$b64 = [Console]::In.ReadToEnd().Trim()',
  'if ([string]::IsNullOrEmpty($b64)) { throw "Empty DPAPI input" }',
  '$enc = [Convert]::FromBase64String($b64)',
  '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($dec))',
].join('; ');

/**
 * Resolve default ChatGPT POC auth directory outside any repository.
 * @returns {string}
 */
export function getDefaultAuthStoreDir() {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) {
    throw new ProviderError('LOCALAPPDATA is not set; cannot resolve OS-protected storage dir.', {
      provider: 'chatgpt',
      code: 'storage_unavailable',
    });
  }
  return path.join(localAppData, 'NexusAIIDE', 'poc-auth');
}

/**
 * Execute a PowerShell DPAPI helper strictly over stdin/stdout (no secrets in argv/env).
 * @param {string} script
 * @param {string} stdinData
 * @returns {Promise<string>}
 */
function runDpapiPowerShell(script, stdinData) {
  if (process.platform !== 'win32') {
    return Promise.reject(
      new ProviderError('Windows DPAPI storage is only available on win32.', {
        provider: 'chatgpt',
        code: 'unsupported_platform',
      }),
    );
  }

  return new Promise((resolve, reject) => {
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    const outChunks = [];
    const errChunks = [];

    child.stdout.on('data', (chunk) => outChunks.push(chunk));
    child.stderr.on('data', (chunk) => errChunks.push(chunk));
    child.on('error', (err) => {
      reject(
        new ProviderError(`Failed to spawn DPAPI helper: ${err.message}`, {
          provider: 'chatgpt',
          code: 'dpapi_spawn_error',
          cause: err,
        }),
      );
    });
    child.on('close', (code) => {
      if (code !== 0) {
        const stderrText = Buffer.concat(errChunks).toString('utf8').trim();
        reject(
          new ProviderError(`DPAPI operation failed (exit ${code}): ${stderrText || 'unknown error'}`, {
            provider: 'chatgpt',
            code: 'dpapi_error',
          }),
        );
        return;
      }
      resolve(Buffer.concat(outChunks).toString('utf8').trim());
    });

    child.stdin.end(stdinData, 'utf8');
  });
}

/**
 * Encrypt UTF-8 plaintext using Windows DPAPI (CurrentUser scope).
 * @param {string} plaintextUtf8
 * @returns {Promise<string>} Base64 ciphertext
 */
export async function dpapiProtect(plaintextUtf8) {
  const inputB64 = Buffer.from(String(plaintextUtf8), 'utf8').toString('base64');
  return runDpapiPowerShell(PROTECT_SCRIPT, inputB64);
}

/**
 * Decrypt Base64 DPAPI ciphertext (CurrentUser scope) to UTF-8 plaintext.
 * @param {string} ciphertextBase64
 * @returns {Promise<string>}
 */
export async function dpapiUnprotect(ciphertextBase64) {
  const outputB64 = await runDpapiPowerShell(UNPROTECT_SCRIPT, String(ciphertextBase64).trim());
  return Buffer.from(outputB64, 'base64').toString('utf8');
}

/**
 * Atomically write text to disk using a temp file + rename.
 * @param {string} filePath
 * @param {string} content
 */
function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, filePath);
}

/**
 * Ensure store directory is valid and outside an optional repo/workspace root.
 * @param {string} storeDir
 * @param {string} [workspaceRoot]
 */
export function prepareAuthStoreDir(storeDir, workspaceRoot) {
  if (workspaceRoot) {
    assertOutsideWorkspace(storeDir, workspaceRoot);
  }
  fs.mkdirSync(storeDir, { recursive: true });
  return path.resolve(storeDir);
}

/**
 * Encrypt and atomically save a JSON record using DPAPI.
 * @param {string} filePath
 * @param {unknown} data
 * @param {object} [opts]
 * @param {string} [opts.workspaceRoot]
 */
export async function saveEncryptedJson(filePath, data, opts = {}) {
  if (opts.workspaceRoot) {
    assertOutsideWorkspace(path.dirname(filePath), opts.workspaceRoot);
  }
  const ciphertext = await dpapiProtect(JSON.stringify(data));
  atomicWriteFile(filePath, ciphertext);
}

/**
 * Load and DPAPI-decrypt a JSON record. Returns null if missing.
 * @param {string} filePath
 * @returns {Promise<any|null>}
 */
export async function loadEncryptedJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const ciphertext = fs.readFileSync(filePath, 'utf8');
  const plaintext = await dpapiUnprotect(ciphertext);
  return JSON.parse(plaintext);
}

/**
 * Delete a file if it exists.
 * @param {string} filePath
 */
export function deleteFileIfExists(filePath) {
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

/**
 * Stable non-secret filename for a client registration's encrypted token blob.
 * @param {string} storeDir
 * @param {string} clientId
 * @returns {string}
 */
export function getTokenFilePath(storeDir, clientId) {
  const hash = crypto.createHash('sha256').update(clientId).digest('hex').slice(0, 16);
  return path.join(storeDir, `tokens-${hash}.dpapi`);
}

/**
 * Get or create the stable RFC 9278 JWK-thumbprint ext_agent_host_id for this host.
 * Per OpenAI SIWC docs, the host ID is an opaque identifier, not a credential.
 * @param {string} storeDir
 * @param {object} [opts]
 * @param {string} [opts.workspaceRoot]
 * @returns {Promise<string>}
 */
export async function getOrCreateHostId(storeDir, opts = {}) {
  const dir = prepareAuthStoreDir(storeDir, opts.workspaceRoot);
  const hostFile = path.join(dir, 'host.json');
  if (fs.existsSync(hostFile)) {
    const parsed = JSON.parse(fs.readFileSync(hostFile, 'utf8'));
    if (typeof parsed.extAgentHostId === 'string' && parsed.extAgentHostId.length > 0) {
      return parsed.extAgentHostId;
    }
  }

  const { publicKey } = await generateKeyPair('ES256');
  const publicJwk = await exportJWK(publicKey);
  const extAgentHostId = await calculateJwkThumbprintUri(publicJwk, 'sha256');
  atomicWriteFile(
    hostFile,
    JSON.stringify({ extAgentHostId, createdAt: new Date().toISOString() }, null, 2),
  );
  return extAgentHostId;
}

/**
 * Save non-secret account registration metadata (issued clientId, subject, label).
 * @param {string} storeDir
 * @param {object} entry
 * @param {string} entry.clientId
 * @param {string} entry.subject
 * @param {string} [entry.label]
 * @param {boolean} [entry.active]
 * @param {object} [opts]
 * @param {string} [opts.workspaceRoot]
 */
export function saveRegistrationMetadata(storeDir, entry, opts = {}) {
  const dir = prepareAuthStoreDir(storeDir, opts.workspaceRoot);
  const regFile = path.join(dir, 'registrations.json');
  let store = { activeClientId: null, registrations: [] };
  if (fs.existsSync(regFile)) {
    store = JSON.parse(fs.readFileSync(regFile, 'utf8'));
  }

  const existingIdx = store.registrations.findIndex((r) => r.clientId === entry.clientId);
  const cleanEntry = {
    clientId: entry.clientId,
    subject: entry.subject,
    label: entry.label ?? `chatgpt-${entry.clientId.slice(-6)}`,
    scopes: Array.isArray(entry.scopes) ? entry.scopes : [],
    updatedAt: new Date().toISOString(),
  };

  if (existingIdx >= 0) {
    store.registrations[existingIdx] = cleanEntry;
  } else {
    store.registrations.push(cleanEntry);
  }
  if (entry.active !== false) {
    store.activeClientId = entry.clientId;
  }

  atomicWriteFile(regFile, JSON.stringify(store, null, 2));
  return store;
}

/**
 * Load non-secret account registrations index.
 * @param {string} storeDir
 * @returns {{ activeClientId: string|null, registrations: Array<object> }}
 */
export function loadRegistrations(storeDir) {
  const regFile = path.join(storeDir, 'registrations.json');
  if (!fs.existsSync(regFile)) {
    return { activeClientId: null, registrations: [] };
  }
  return JSON.parse(fs.readFileSync(regFile, 'utf8'));
}
