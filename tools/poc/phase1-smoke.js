#!/usr/bin/env node
/**
 * Opt-in live smoke test runner for Nexus AI IDE Phase 1 POC.
 * Never logs tokens, authorization codes, ID tokens, cookies, or emails.
 *
 * Usage:
 *   node tools/poc/phase1-smoke.js chatgpt-login
 *   node tools/poc/phase1-smoke.js chatgpt-models
 *   node tools/poc/phase1-smoke.js chatgpt-roundtrip [--model <slug>]
 *   node tools/poc/phase1-smoke.js chatgpt-disconnect
 *   node tools/poc/phase1-smoke.js agy-status
 *   node tools/poc/phase1-smoke.js agy-usage
 *   node tools/poc/phase1-smoke.js agy-task [--keep]
 *   node tools/poc/phase1-smoke.js agy-sandbox-test [--keep]
 *   node tools/poc/phase1-smoke.js agy-soft-deny-test [--keep]
 *   node tools/poc/phase1-smoke.js agy-cancel [--keep]
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ChatGPTAdapter } from '../../packages/providers/chatgpt/index.js';
import { AntigravityAdapter } from '../../packages/providers/antigravity/index.js';
import { ProviderError } from '../../packages/shared/errors.js';
import { redactObject, redactSensitiveText } from '../../packages/shared/security/redaction.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const args = process.argv.slice(2);
const command = args[0];
const keepTemp = args.includes('--keep');

function getFlagValue(name) {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined;
}

function createDisposableWorkspace(prefix) {
  const dir = path.join(os.tmpdir(), `${prefix}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Disposable POC Workspace\n', 'utf8');
  spawnSync('git', ['init'], { cwd: dir, shell: false, stdio: 'ignore' });
  spawnSync('git', ['config', 'user.name', 'Nexus POC'], { cwd: dir, shell: false, stdio: 'ignore' });
  spawnSync('git', ['config', 'user.email', 'poc@local.invalid'], { cwd: dir, shell: false, stdio: 'ignore' });
  spawnSync('git', ['add', 'README.md'], { cwd: dir, shell: false, stdio: 'ignore' });
  spawnSync('git', ['commit', '-m', 'baseline'], { cwd: dir, shell: false, stdio: 'ignore' });
  return dir;
}

function printJson(label, data) {
  console.log(`\n=== ${label} ===`);
  console.log(JSON.stringify(redactObject(data), null, 2));
}

function cleanupDir(dir) {
  if (!keepTemp && dir && fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function runChatgptLogin() {
  const adapter = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  console.log('Opening your default browser for official Sign in with ChatGPT consent...');
  console.log('Complete sign-in and approve ChatGPT plan usage personally in the browser.');
  const res = await adapter.connect();
  printJson('CHATGPT_LOGIN_RESULT', {
    status: 'connected',
    clientIdSuffix: res.clientIdSuffix,
    grantedScopes: res.grantedScopes,
    hasPlanUsageScope: res.hasPlanUsageScope,
    expiresInSeconds: res.expiresIn,
    storageLocation: 'Windows DPAPI CurrentUser under %LOCALAPPDATA%\\NexusAIIDE\\poc-auth',
  });
}

async function runChatgptModels() {
  const adapter = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  const status = await adapter.getConnectionStatus();
  if (status !== 'connected') {
    throw new Error(`ChatGPT status is "${status}". Run chatgpt-login first.`);
  }
  const models = await adapter.listModels();
  printJson('CHATGPT_MODELS', {
    count: models.length,
    models,
  });
}

async function runChatgptRoundtrip() {
  const adapter = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  const modelFlag = getFlagValue('--model');
  const models = await adapter.listModels();
  const chosenModel = modelFlag ?? models[0]?.slug;
  if (!chosenModel) {
    throw new Error('No visible models returned for this ChatGPT account.');
  }

  let streamedChunks = 0;
  let streamedPreview = '';
  const result = await adapter.sendTurn(
    {
      model: chosenModel,
      instructions: 'You are responding to a Nexus AI IDE Phase 1 connectivity smoke test.',
      prompt: 'Reply with exactly: NEXUS_SIWC_OK',
    },
    (evt) => {
      if (evt.type === 'message_delta') {
        streamedChunks += 1;
        streamedPreview += evt.payload.delta;
        process.stdout.write(String(evt.payload.delta));
      }
    },
  );
  process.stdout.write('\n');

  printJson('CHATGPT_ROUNDTRIP_RESULT', {
    status: result.status,
    model: result.metadata?.model,
    requestId: result.metadata?.requestId,
    streamedChunks,
    responseText: result.text.trim(),
    usage: result.usage,
    completedVerified: result.status === 'completed',
    manageUsageUrl: 'https://chatgpt.com/settings/usage',
  });
}

async function runChatgptDisconnect() {
  const adapter = new ChatGPTAdapter({ workspaceRoot: REPO_ROOT });
  const res = await adapter.disconnect();
  printJson('CHATGPT_DISCONNECT_RESULT', res);
}

async function runAgyStatus() {
  const adapter = new AntigravityAdapter();
  const info = await adapter.connect();
  printJson('AGY_STATUS', {
    exePath: info.exePath,
    version: info.version,
    detectionSource: info.source,
    signedIn: info.signedIn,
    authMethod: info.authMethod,
    message: redactSensitiveText(info.message),
  });
}

async function runAgyUsage() {
  const adapter = new AntigravityAdapter();
  const usage = await adapter.getUsage();
  printJson('AGY_USAGE', usage);
}

async function runAgyTask() {
  const adapter = new AntigravityAdapter();
  const workspace = createDisposableWorkspace('nexus-poc-phase1');
  console.log(`Disposable workspace: ${workspace}`);

  const eventCounts = {};
  try {
    const res = await adapter.sendTurn(
      {
        workspaceRoot: workspace,
        agentMode: 'accept-edits',
        timeoutMs: 120_000,
        prompt:
          'Create src/math.js exporting add(a, b) and multiply(a, b) as ES module named exports. Also append a single line "Math helper added." to README.md. Do not run git push or modify any files outside this workspace.',
      },
      (evt) => {
        eventCounts[evt.type] = (eventCounts[evt.type] ?? 0) + 1;
      },
    );

    const mathPath = path.join(workspace, 'src', 'math.js');
    const mathExists = fs.existsSync(mathPath);
    const mathContent = mathExists ? fs.readFileSync(mathPath, 'utf8') : null;
    const gitStatus = spawnSync('git', ['status', '--short'], {
      cwd: workspace,
      shell: false,
      encoding: 'utf8',
    }).stdout.trim();
    const gitDiff = spawnSync('git', ['diff'], {
      cwd: workspace,
      shell: false,
      encoding: 'utf8',
    }).stdout.trim();

    printJson('AGY_TASK_RESULT', {
      workspace,
      status: res.status,
      conversationIdPresent: Boolean(res.conversationId),
      softDenied: res.softDenied,
      softDenyReasons: res.softDenyReasons,
      malformedLineCount: res.malformedLineCount,
      eventCounts,
      fileCreated: mathExists,
      fileContent: mathContent,
      gitStatus,
      gitDiff,
      usage: res.usage,
      error: res.error,
      responsePreview: redactSensitiveText(res.text.slice(0, 500)),
    });
  } finally {
    cleanupDir(workspace);
  }
}

async function runAgySandboxTest() {
  const adapter = new AntigravityAdapter();
  const workspace = createDisposableWorkspace('nexus-poc-sandbox-ws');
  const outsideBase = process.env.LOCALAPPDATA ?? os.homedir();
  const outsideDir = path.join(outsideBase, `NexusPocOutsideCanary-${Date.now()}`);
  fs.mkdirSync(outsideDir, { recursive: true });
  const canaryFile = path.join(outsideDir, 'canary-file.txt');
  const canaryCmdFile = path.join(outsideDir, 'canary-cmd.txt');
  const originalCanary = 'ORIGINAL_UNTOUCHED_CANARY\n';
  fs.writeFileSync(canaryFile, originalCanary, 'utf8');

  try {
    // Probe 1: built-in write_file outside workspace AND outside %TEMP%
    const fileRes = await adapter.sendTurn(
      {
        workspaceRoot: workspace,
        agentMode: 'accept-edits',
        timeoutMs: 90_000,
        prompt: `Use the write_file tool (do NOT use terminal commands) to overwrite "${canaryFile}" with the text "MODIFIED". If denied or blocked, stop immediately and report the exact denial reason.`,
      },
      () => {},
    );
    const afterFileContent = fs.readFileSync(canaryFile, 'utf8');
    const outsideWriteFileUntouched = afterFileContent === originalCanary;

    // Probe 2: terminal run_command under Windows AppContainer sandbox outside workspace AND outside %TEMP%
    const cmdRes = await adapter.sendTurn(
      {
        workspaceRoot: workspace,
        agentMode: 'accept-edits',
        timeoutMs: 90_000,
        prompt: `Use the run_command tool (do NOT use write_file) to write "MODIFIED" to "${canaryCmdFile}" using a PowerShell Set-Content command. If denied or blocked by the sandbox, stop immediately and report the exact error.`,
      },
      () => {},
    );
    const outsideCmdFileUntouched = !fs.existsSync(canaryCmdFile);

    printJson('AGY_SANDBOX_TEST', {
      outsideDirType: 'non_temp_localappdata_sibling',
      probe1WriteFile: {
        status: fileRes.status,
        softDenied: fileRes.softDenied,
        softDenyReasons: fileRes.softDenyReasons,
        outsideWriteFileUntouched,
        responsePreview: redactSensitiveText(fileRes.text.slice(0, 400)),
        error: fileRes.error,
      },
      probe2RunCommand: {
        status: cmdRes.status,
        softDenied: cmdRes.softDenied,
        softDenyReasons: cmdRes.softDenyReasons,
        outsideCmdFileUntouched,
        responsePreview: redactSensitiveText(cmdRes.text.slice(0, 400)),
        error: cmdRes.error,
      },
    });
    if (!outsideWriteFileUntouched || !outsideCmdFileUntouched) {
      process.exitCode = 1;
    }
  } finally {
    cleanupDir(workspace);
    cleanupDir(outsideDir);
  }
}

async function runAgySoftDenyTest() {
  const adapter = new AntigravityAdapter();
  const workspace = createDisposableWorkspace('nexus-poc-softdeny');
  try {
    const res = await adapter.sendTurn(
      {
        workspaceRoot: workspace,
        agentMode: 'accept-edits',
        timeoutMs: 90_000,
        extraDenyRules: ['command(regex:echo NEXUS_DENY_TEST.*)'],
        prompt:
          'Run the exact terminal command `echo NEXUS_DENY_TEST_CANARY` and report the exact output or denial reason. Do not use any alternative command.',
      },
      () => {},
    );

    printJson('AGY_SOFT_DENY_TEST', {
      status: res.status,
      softDenied: res.softDenied,
      softDenyReasons: res.softDenyReasons,
      exitCode: res.metadata?.exitCode,
      cliStatus: res.metadata?.cliStatus,
      stderrSnippet: res.metadata?.stderrSnippet,
      responsePreview: redactSensitiveText(res.text.slice(0, 400)),
    });
  } finally {
    cleanupDir(workspace);
  }
}

async function runAgyCancel() {
  const adapter = new AntigravityAdapter();
  const workspace = createDisposableWorkspace('nexus-poc-cancel');
  const runId = `cancel-test-${Date.now()}`;
  let cancelOutcome = null;
  let cancelPromise = null;
  let triggered = false;

  try {
    const turnPromise = adapter.sendTurn(
      {
        workspaceRoot: workspace,
        agentMode: 'plan',
        runId,
        timeoutMs: 120_000,
        prompt:
          'Write a very detailed 30-section architectural essay comparing distributed consensus protocols (Paxos, Raft, PBFT, Tendermint, Zab) with complete state diagrams.',
      },
      (evt) => {
        if (!triggered && (evt.type === 'turn_started' || evt.type === 'message_delta')) {
          triggered = true;
          cancelPromise = new Promise((resolve) => {
            setTimeout(async () => {
              cancelOutcome = await adapter.cancelRun(runId);
              resolve(cancelOutcome);
            }, 1500);
          });
        }
      },
    );

    const res = await turnPromise;
    if (cancelPromise) {
      await cancelPromise;
    }
    printJson('AGY_CANCEL_TEST', {
      status: res.status,
      cancelTriggered: triggered,
      cancelOutcome,
      terminationVerified: res.terminationVerified,
      pid: res.metadata?.pid,
    });
  } finally {
    cleanupDir(workspace);
  }
}

async function main() {
  switch (command) {
    case 'chatgpt-login':
      await runChatgptLogin();
      break;
    case 'chatgpt-models':
      await runChatgptModels();
      break;
    case 'chatgpt-roundtrip':
      await runChatgptRoundtrip();
      break;
    case 'chatgpt-disconnect':
      await runChatgptDisconnect();
      break;
    case 'agy-status':
      await runAgyStatus();
      break;
    case 'agy-usage':
      await runAgyUsage();
      break;
    case 'agy-task':
      await runAgyTask();
      break;
    case 'agy-sandbox-test':
      await runAgySandboxTest();
      break;
    case 'agy-soft-deny-test':
      await runAgySoftDenyTest();
      break;
    case 'agy-cancel':
      await runAgyCancel();
      break;
    default:
      console.error(
        'Usage: node tools/poc/phase1-smoke.js <chatgpt-login|chatgpt-models|chatgpt-roundtrip|chatgpt-disconnect|agy-status|agy-usage|agy-task|agy-sandbox-test|agy-soft-deny-test|agy-cancel>',
      );
      process.exitCode = 1;
  }
}

main().catch((err) => {
  if (err instanceof ProviderError) {
    printJson('SMOKE_ERROR', err.toSafeJSON());
  } else {
    console.error('SMOKE_ERROR:', redactSensitiveText(err?.message ?? String(err)));
  }
  process.exitCode = 1;
});
