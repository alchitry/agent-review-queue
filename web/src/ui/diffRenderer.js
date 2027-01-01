// Mobile-optimized unified diff renderer and full source code viewer.

import { detectLanguage, highlightLines, highlightLineWithState } from '../highlight.js';
import { parseUnifiedPatch } from '../parser.js';
import { escapeHtml, formatBytes, ICONS, safeExternalUrl } from './dom.js';

export function renderPatchHtml(patch, { filePath = '', wrap = false, blobUrl = '' } = {}) {
  const safeBlobUrl = safeExternalUrl(blobUrl);
  if (!patch) {
    return `
      <div class="diff-empty-note">
        <p>Patch not included in GitHub API response (binary, renamed without edits, or large file).</p>
        ${safeBlobUrl ? `<a class="inline-link" href="${escapeHtml(safeBlobUrl)}" target="_blank" rel="noopener noreferrer">Open file on GitHub ${ICONS.external}</a>` : ''}
      </div>
    `;
  }

  const rows = parseUnifiedPatch(patch);
  if (rows.length === 0) {
    return `<div class="diff-empty-note"><p>No text changes.</p></div>`;
  }

  const lang = detectLanguage(filePath);
  const parts = [`<div class="diff-scroller ${wrap ? 'is-wrapped' : ''}"><table class="diff-table" role="presentation"><tbody>`];
  // Track old/new multi-line parser states separately within each hunk so deleted
  // lines cannot leak unclosed block comments into added lines (or vice versa).
  let oldState = null;
  let newState = null;

  for (const row of rows) {
    if (row.type === 'hunk') {
      oldState = null;
      newState = null;
      parts.push(
        `<tr class="diff-row diff-hunk"><td class="diff-ln" colspan="2">@@</td><td class="diff-sign"></td><td class="diff-code">${escapeHtml(row.text)}</td></tr>`
      );
      continue;
    }

    if (row.type === 'meta') {
      parts.push(
        `<tr class="diff-row diff-meta"><td class="diff-ln" colspan="2"></td><td class="diff-sign"></td><td class="diff-code">${escapeHtml(row.text)}</td></tr>`
      );
      continue;
    }

    const cls = row.type === 'add' ? 'diff-add' : row.type === 'del' ? 'diff-del' : 'diff-ctx';
    const sign = row.type === 'add' ? '+' : row.type === 'del' ? '−' : ' ';
    const oldCol = row.oldLine ?? '';
    const newCol = row.newLine ?? '';

    let highlighted;
    if (row.type === 'del') {
      const res = highlightLineWithState(row.text, lang, oldState);
      highlighted = res.html;
      oldState = res.state;
    } else if (row.type === 'add') {
      const res = highlightLineWithState(row.text, lang, newState);
      highlighted = res.html;
      newState = res.state;
    } else {
      const res = highlightLineWithState(row.text, lang, newState);
      highlighted = res.html;
      oldState = res.state;
      newState = res.state;
    }

    parts.push(
      `<tr class="diff-row ${cls}">` +
      `<td class="diff-ln diff-ln-old">${oldCol}</td>` +
      `<td class="diff-ln diff-ln-new">${newCol}</td>` +
      `<td class="diff-sign">${sign}</td>` +
      `<td class="diff-code">${highlighted || ' '}</td>` +
      `</tr>`
    );
  }

  parts.push('</tbody></table></div>');
  return parts.join('');
}

export function renderFileViewerHtml(fileData, { wrap = false } = {}) {
  if (!fileData) return '';
  const safeHtmlUrl = safeExternalUrl(fileData.htmlUrl);

  if (fileData.tooLarge) {
    return `
      <div class="file-viewer-notice">
        <p>This file is ${escapeHtml(formatBytes(fileData.size))}, which is too large to render smoothly on mobile.</p>
        ${safeHtmlUrl ? `<a class="btn btn-secondary" href="${escapeHtml(safeHtmlUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.external} Open on GitHub</a>` : ''}
      </div>
    `;
  }

  if (fileData.imageDataUrl) {
    return `
      <div class="file-image-preview">
        <img src="${escapeHtml(fileData.imageDataUrl)}" alt="${escapeHtml(fileData.path)}" loading="lazy">
        <p class="muted-caption">${escapeHtml(fileData.path)} · ${escapeHtml(formatBytes(fileData.size))}</p>
      </div>
    `;
  }

  if (fileData.isBinary || fileData.text === null) {
    return `
      <div class="file-viewer-notice">
        <p>Binary file (${escapeHtml(formatBytes(fileData.size))}) cannot be displayed as text.</p>
        ${safeHtmlUrl ? `<a class="btn btn-secondary" href="${escapeHtml(safeHtmlUrl)}" target="_blank" rel="noopener noreferrer">${ICONS.external} Open on GitHub</a>` : ''}
      </div>
    `;
  }

  const lang = detectLanguage(fileData.path);
  const lines = fileData.text.replace(/\r\n/g, '\n').split('\n');
  const maxLines = 4000;
  const truncated = lines.length > maxLines;
  const visibleLines = truncated ? lines.slice(0, maxLines) : lines;
  const highlightedLines = highlightLines(visibleLines, lang);

  const parts = [`<div class="code-scroller ${wrap ? 'is-wrapped' : ''}"><table class="code-table" role="presentation"><tbody>`];
  for (let i = 0; i < highlightedLines.length; i++) {
    parts.push(
      `<tr class="code-row"><td class="code-ln">${i + 1}</td><td class="code-text">${highlightedLines[i] || ' '}</td></tr>`
    );
  }
  parts.push('</tbody></table></div>');

  if (truncated) {
    parts.push(
      `<div class="file-viewer-notice compact">` +
      `<p>Showing first ${maxLines.toLocaleString()} of ${lines.length.toLocaleString()} lines.</p>` +
      `${safeHtmlUrl ? `<a class="inline-link" href="${escapeHtml(safeHtmlUrl)}" target="_blank" rel="noopener noreferrer">View full file on GitHub ${ICONS.external}</a>` : ''}` +
      `</div>`
    );
  }

  return parts.join('');
}
