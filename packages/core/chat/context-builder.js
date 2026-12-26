import fs from 'node:fs';
import path from 'node:path';
import { ProviderError, UnsupportedCapabilityError, WorkspaceBoundaryError } from '../../shared/errors.js';
import { redactSensitiveText } from '../../shared/security/redaction.js';
import {
  canonicalizeWorkspaceRoot,
  isSecretPath,
  resolvePathInWorkspace,
} from '../../shared/security/workspace-guard.js';
import { readTextFile } from '../workspace/file-ops.js';
import { getReadOnlyFileDiff, getReadOnlyGitStatus } from '../workspace/git-read-service.js';

export const MAX_CONTEXT_CHARS = 64_000;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * Build explicit, bounded, secret-free context from user-selected workspace items.
 * Never automatically sends an entire repository or restricted secret files.
 * @param {object} params
 */
export function buildDiscussionContext({
  workspaceRoot,
  selectedFiles = [],
  activeSnippet = null,
  includeGitDiff = false,
  imageAttachments = [],
  providerCapabilities = {},
  maxContextChars = MAX_CONTEXT_CHARS,
}) {
  const blocks = [];
  const attachmentRefs = [];
  const contentParts = [];
  let totalChars = 0;

  const addBlock = (label, text) => {
    const safeText = redactSensitiveText(String(text));
    if (totalChars + safeText.length > maxContextChars) {
      throw new ProviderError(
        `Selected workspace context exceeds the ${maxContextChars}-character limit. Remove some files or shorten snippets.`,
        { provider: 'chat', code: 'context_too_large' },
      );
    }
    totalChars += safeText.length;
    blocks.push(`--- ${label} ---\n${safeText}`);
  };

  let realRoot = null;
  if (workspaceRoot) {
    realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
  }

  for (const relPath of selectedFiles) {
    if (!realRoot) {
      throw new WorkspaceBoundaryError('Cannot attach workspace files when no workspace is open.');
    }
    // Strictly reject secret files for AI context.
    const file = readTextFile(realRoot, relPath, {
      maxBytes: 32_768,
      allowRestrictedHumanRead: false,
    });
    addBlock(`FILE: ${file.path}`, file.content);
    attachmentRefs.push({ kind: 'file', name: file.path, path: file.path, sizeBytes: file.size });
  }

  if (activeSnippet && activeSnippet.text) {
    const label = activeSnippet.path ? `SNIPPET: ${activeSnippet.path}` : 'SNIPPET';
    addBlock(label, activeSnippet.text);
    attachmentRefs.push({
      kind: 'snippet',
      name: activeSnippet.path ?? 'selection',
      path: activeSnippet.path,
      sizeBytes: activeSnippet.text.length,
    });
  }

  if (includeGitDiff && realRoot) {
    const status = getReadOnlyGitStatus(realRoot);
    if (status.isGitRepo && status.changes.length > 0) {
      const diffParts = [];
      for (const ch of status.changes.slice(0, 10)) {
        if (isSecretPath(ch.path)) continue;
        try {
          const d = getReadOnlyFileDiff(realRoot, ch.path);
          diffParts.push(`File: ${d.path} (${ch.status})\n${d.modifiedContent.slice(0, 4000)}`);
        } catch {
          // Skip binary or unreadable entries.
        }
      }
      if (diffParts.length > 0) {
        addBlock('READ-ONLY GIT CHANGES', diffParts.join('\n\n'));
        attachmentRefs.push({ kind: 'diff', name: 'local-git-changes' });
      }
    }
  }

  for (const img of imageAttachments) {
    if (!providerCapabilities?.imageInput) {
      throw new UnsupportedCapabilityError(
        'Selected provider or model does not support image attachments.',
        { provider: 'chat', code: 'attachment_unsupported' },
      );
    }
    if (!ALLOWED_IMAGE_MIMES.has(img.mimeType)) {
      throw new UnsupportedCapabilityError(
        `Unsupported image type "${img.mimeType}". Allowed: PNG, JPEG, WebP.`,
        { provider: 'chat', code: 'attachment_unsupported' },
      );
    }

    let base64Data = img.base64Data;
    let sizeBytes = img.sizeBytes ?? 0;

    if (img.workspaceRelPath) {
      if (!realRoot) {
        throw new WorkspaceBoundaryError('No workspace open for image path.');
      }
      const absImg = resolvePathInWorkspace(realRoot, img.workspaceRelPath);
      if (isSecretPath(img.workspaceRelPath)) {
        throw new WorkspaceBoundaryError('Restricted file cannot be attached.');
      }
      const buf = fs.readFileSync(absImg);
      sizeBytes = buf.length;
      base64Data = buf.toString('base64');
    }

    if (sizeBytes > MAX_IMAGE_BYTES || (base64Data && Buffer.byteLength(base64Data, 'base64') > MAX_IMAGE_BYTES)) {
      throw new ProviderError(`Image attachment "${img.name}" exceeds 2 MB limit.`, {
        provider: 'chat',
        code: 'attachment_too_large',
      });
    }

    contentParts.push({
      type: 'input_image',
      image_url: `data:${img.mimeType};base64,${base64Data}`,
    });
    attachmentRefs.push({
      kind: 'image',
      name: img.name || path.basename(img.workspaceRelPath || 'image'),
      path: img.workspaceRelPath,
      sizeBytes,
    });
  }

  return {
    contextText: blocks.join('\n\n'),
    imageParts: contentParts,
    attachmentRefs,
    totalChars,
  };
}
