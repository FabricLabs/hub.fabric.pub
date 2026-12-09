'use strict';

/**
 * @fileoverview Message chains for a contract: the Hub log rows that name it
 * (`GET /messages?contract=`, {@link module:functions/fabricMessageView}
 * `messageRow`) arranged as threads by `parent` frame id, for the Contracts
 * inspector. Framework free. A row whose parent is not among the rows is a
 * thread root flagged `missingParent`, which is what a debugger wants to see:
 * a frame that points at something this Hub never logged for the contract.
 */

/** @private */
function lower (v) {
  return typeof v === 'string' ? v.trim().toLowerCase() : '';
}

/** @private */
function bySeq (a, b) {
  const d = (Number(a.seq) || 0) - (Number(b.seq) || 0);
  if (d) return d;
  return String(a.created || '').localeCompare(String(b.created || ''));
}

/**
 * Arrange rows into threads.
 * @param {Object[]} rows `messageRow` shapes (`frameId`, `parent`, `seq`, …)
 * @returns {{ flat: Object[], roots: number, missingParents: number, depth: number, types: Object }}
 *   `flat` is depth-first: `{ row, depth, missingParent, childCount }`.
 */
function buildMessageThreads (rows) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean).slice().sort(bySeq);
  const byFrame = new Map();
  for (const r of list) if (r.frameId) byFrame.set(lower(r.frameId), r);
  const children = new Map();
  const roots = [];
  for (const r of list) {
    const p = lower(r.parent);
    if (p && byFrame.has(p) && lower(r.frameId) !== p) {
      if (!children.has(p)) children.set(p, []);
      children.get(p).push(r);
    } else {
      roots.push(r);
    }
  }
  const flat = [];
  const seen = new Set();
  let maxDepth = 0;
  let missingParents = 0;
  const visit = (row, depth) => {
    const key = row.frameId ? lower(row.frameId) : `id:${row.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    const kids = row.frameId ? (children.get(lower(row.frameId)) || []) : [];
    const missingParent = depth === 0 && !!lower(row.parent) && !byFrame.has(lower(row.parent));
    if (missingParent) missingParents++;
    if (depth > maxDepth) maxDepth = depth;
    flat.push({ row, depth, missingParent, childCount: kids.length });
    for (const k of kids) visit(k, depth + 1);
  };
  for (const r of roots) visit(r, 0);
  const types = {};
  for (const r of list) {
    const t = r.type || 'Message';
    types[t] = (types[t] || 0) + 1;
  }
  return { flat, roots: roots.length, missingParents, depth: maxDepth, types };
}

/**
 * Frame ids from a row up to its thread root, nearest first.
 * @param {Object[]} rows
 * @param {string} frameId
 * @returns {Object[]}
 */
function threadAncestors (rows, frameId) {
  const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
  const byFrame = new Map();
  for (const r of list) if (r.frameId) byFrame.set(lower(r.frameId), r);
  const out = [];
  const seen = new Set([lower(frameId)]);
  let cursor = byFrame.get(lower(frameId));
  cursor = cursor ? byFrame.get(lower(cursor.parent)) : null;
  while (cursor && !seen.has(lower(cursor.frameId))) {
    seen.add(lower(cursor.frameId));
    out.push(cursor);
    cursor = byFrame.get(lower(cursor.parent));
  }
  return out;
}

module.exports = { buildMessageThreads, threadAncestors };
