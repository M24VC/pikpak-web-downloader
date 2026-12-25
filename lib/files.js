const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_SEGMENT_LENGTH = 110;
const MAX_PATH_LENGTH = 200;
const MAX_ROOT_DEPTH = 4;
const MAX_ROOT_LENGTH = 120;

function shortenSegment(segment, maxLength) {
  if (segment.length <= maxLength) return segment;
  const dot = segment.lastIndexOf('.');
  const extension = dot > 0 && segment.length - dot <= 18 ? segment.slice(dot) : '';
  const baseLength = Math.max(1, maxLength - extension.length);
  return `${segment.slice(0, baseLength).trimEnd()}${extension}`;
}

export function sanitizeSegment(name, fallback = '未命名') {
  let value = String(name ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');

  if (!value || value === '.' || value === '..') value = String(fallback || '未命名');
  if (WINDOWS_RESERVED.test(value)) value = `_${value}`;
  value = shortenSegment(value, MAX_SEGMENT_LENGTH).replace(/[. ]+$/g, '');
  return value || String(fallback || '未命名');
}

/**
 * Normalize the user-defined download sub-folder (relative to the browser's
 * default Downloads folder). Supports up to MAX_ROOT_DEPTH nested folders,
 * e.g. "我的下載/PikPak". Never returns an absolute path or "..".
 */
export function normalizeRootFolder(value, fallback = 'PikPak') {
  const source = String(value ?? '').trim().replace(/\\/g, '/');
  const segments = [];
  for (const part of source.split('/')) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === '.' || trimmed === '..') continue;
    segments.push(sanitizeSegment(trimmed, '未命名'));
    if (segments.length >= MAX_ROOT_DEPTH) break;
  }

  if (!segments.length) {
    const fallbackParts = String(fallback ?? '')
      .trim()
      .replace(/\\/g, '/')
      .split('/')
      .map((part) => part.trim())
      .filter((part) => part && part !== '.' && part !== '..')
      .map((part) => sanitizeSegment(part, 'PikPak'))
      .slice(0, MAX_ROOT_DEPTH);
    return fallbackParts.length ? fallbackParts.join('/') : 'PikPak';
  }

  let joined = segments.join('/');
  while (joined.length > MAX_ROOT_LENGTH && segments.length > 1) {
    segments.pop();
    joined = segments.join('/');
  }
  if (joined.length > MAX_ROOT_LENGTH) {
    joined = shortenSegment(joined, MAX_ROOT_LENGTH).replace(/[. ]+$/g, '') || 'PikPak';
  }
  return joined;
}

export function buildDownloadPath(rootName, segments = []) {
  const rootPath = normalizeRootFolder(rootName);
  const parts = segments
    .filter((segment) => segment !== null && segment !== undefined && String(segment).length > 0)
    .map((segment) => sanitizeSegment(segment, '未命名'));

  if (!parts.length) return rootPath;

  let totalLength = rootPath.length + 1
    + parts.reduce((sum, part) => sum + part.length, 0)
    + Math.max(0, parts.length - 1);

  while (totalLength > MAX_PATH_LENGTH && parts.length > 1) {
    let longestIndex = 0;
    for (let i = 1; i < parts.length; i += 1) {
      if (parts[i].length > parts[longestIndex].length) longestIndex = i;
    }
    if (parts[longestIndex].length <= 24) {
      totalLength -= parts[longestIndex].length + 1;
      parts.splice(longestIndex, 1);
    } else {
      const nextLength = Math.max(24, parts[longestIndex].length - 16);
      totalLength -= parts[longestIndex].length - nextLength;
      parts[longestIndex] = shortenSegment(parts[longestIndex], nextLength);
    }
  }

  if (totalLength > MAX_PATH_LENGTH) {
    const available = Math.max(24, MAX_PATH_LENGTH - rootPath.length - 1);
    const file = shortenSegment(parts[parts.length - 1], available);
    return `${rootPath}/${file}`;
  }

  return `${rootPath}/${parts.join('/')}`;
}

export function isFolderEntry(entry) {
  return entry?.kind === 'drive#folder' || entry?.kind === 'folder';
}

export function normalizeEntry(entry, fallbackParentId = null) {
  if (!entry || typeof entry !== 'object') return null;
  const id = String(entry.id || '').trim();
  const name = String(entry.name || '').trim();
  if (!id || !name) return null;
  return {
    id,
    kind: isFolderEntry(entry) ? 'folder' : 'file',
    name,
    size: Number(entry.size) || 0,
    parentId: entry.parent_id ?? entry.parentId ?? fallbackParentId ?? null,
    mimeType: String(entry.mime_type || entry.mimeType || ''),
    modifiedTime: String(entry.modified_time || entry.modifiedTime || ''),
    hash: String(entry.hash || '')
  };
}

export function summarizeItems(items = []) {
  let totalFiles = 0;
  let totalFolders = 0;
  let totalBytes = 0;
  for (const item of items) {
    if (!item) continue;
    if (item.kind === 'folder') {
      totalFolders += 1;
    } else {
      totalFiles += 1;
      totalBytes += Number(item.size) || 0;
    }
  }
  return { totalFiles, totalFolders, totalBytes, totalItems: totalFiles + totalFolders };
}
