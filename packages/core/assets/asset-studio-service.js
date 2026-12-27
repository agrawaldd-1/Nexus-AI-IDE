import fs from 'node:fs';
import path from 'node:path';
import { PermissionDeniedError, WorkspaceBoundaryError } from '../../shared/errors.js';
import { canonicalizeWorkspaceRoot, resolvePathInWorkspace } from '../../shared/security/workspace-guard.js';

const ALLOWED_CATEGORIES = new Set(['images', 'icons', 'logos', 'illustrations']);
const ALLOWED_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
const MAX_ASSET_BYTES = 5 * 1024 * 1024;

function isExecutableHeader(buf) {
  if (!buf || buf.length < 2) return false;
  // Windows PE ('MZ') or ELF ('\x7fELF') or shebang ('#!')
  if (buf[0] === 0x4d && buf[1] === 0x5a) return true;
  if (buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46) return true;
  if (buf[0] === 0x23 && buf[1] === 0x21) return true;
  return false;
}

/**
 * Phase 13 AI Asset Studio Service.
 * Manages safe local project assets under `assets/{images,icons,logos,illustrations}`
 * and honestly reports image-generation availability.
 */
export class AssetStudioService {
  getGenerationStatus() {
    return {
      available: false,
      status: 'unavailable',
      reason:
        'No authorized image-generation API integration configured; chat/subscription auth does not grant external image generation.',
    };
  }

  listAssets(workspaceRoot) {
    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const assetsRoot = path.join(realRoot, 'assets');
    if (!fs.existsSync(assetsRoot)) return [];

    const items = [];
    for (const category of ALLOWED_CATEGORIES) {
      const catDir = path.join(assetsRoot, category);
      if (!fs.existsSync(catDir)) continue;
      for (const entry of fs.readdirSync(catDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const ext = path.extname(entry.name).toLowerCase();
        if (!ALLOWED_EXTS.has(ext)) continue;
        const abs = path.join(catDir, entry.name);
        const stat = fs.statSync(abs);
        items.push({
          category,
          name: entry.name,
          relPath: `assets/${category}/${entry.name}`,
          sizeBytes: stat.size,
          updatedAt: stat.mtime.toISOString(),
        });
      }
    }
    return items;
  }

  importAsset(
    workspaceRoot,
    {
      category = 'images',
      fileName,
      base64Data,
      overwrite = false,
      privilegedCaller = false,
      ownerConfirmed = false,
    },
  ) {
    if (!privilegedCaller || !ownerConfirmed) {
      throw new PermissionDeniedError('Importing workspace assets requires owner confirmation.', {
        provider: 'asset_studio',
        code: 'owner_confirmation_required',
      });
    }
    if (!ALLOWED_CATEGORIES.has(category)) {
      throw new WorkspaceBoundaryError(`Unsupported asset category: "${category}".`);
    }
    const cleanName = path.basename(String(fileName || ''));
    const ext = path.extname(cleanName).toLowerCase();
    if (!cleanName || !ALLOWED_EXTS.has(ext)) {
      throw new WorkspaceBoundaryError(`Unsupported or unsafe asset file type: "${cleanName}".`);
    }

    const buf = Buffer.from(String(base64Data || ''), 'base64');
    if (buf.length === 0 || buf.length > MAX_ASSET_BYTES) {
      throw new WorkspaceBoundaryError(`Asset size (${buf.length} bytes) out of bounds (1..5MB).`);
    }
    if (isExecutableHeader(buf)) {
      throw new PermissionDeniedError('Executable payload disguised as image asset rejected.', {
        provider: 'asset_studio',
        code: 'executable_asset_rejected',
      });
    }

    const realRoot = canonicalizeWorkspaceRoot(workspaceRoot);
    const relPath = `assets/${category}/${cleanName}`;
    const dest = resolvePathInWorkspace(realRoot, relPath);
    if (fs.existsSync(dest) && !overwrite) {
      throw new PermissionDeniedError(`Asset "${relPath}" already exists; overwrite not confirmed.`, {
        provider: 'asset_studio',
        code: 'asset_exists',
      });
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return {
      category,
      name: cleanName,
      relPath,
      sizeBytes: buf.length,
      origin: 'imported',
    };
  }
}
