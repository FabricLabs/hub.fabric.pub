'use strict';

/**
 * DevTools warning for Hub and the apps built on it.
 * Printed when the console opens (F12), not onto the page.
 * A red ASCII stop sign (STOP, with ACHTUNG! in smaller lettering beneath)
 * sits beside a large ASCII DANGER!.
 * Sensemaker, GoonCitizen, and Doorman keep a copy of this file so the
 * warning ships before their installed @fabric/hub includes it.
 */

const LINE_PX = 16;
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const RED = '#d40000';
const GAP = 6;
const FLAG = '__fabricConsoleDangerWarned';
const ARMED = '__fabricConsoleDangerArmed';

const EXPLANATION = 'Pasting commands here can cause you to lose your funds. Only proceed if you know exactly what you are doing.';

const EXPLANATION_STYLE = 'white-space:pre-wrap;font-size:18px;font-weight:bold;line-height:1.45;color:' + RED + ';';

/** @type {Object<string, string[]>} */
const LETTERS = {
  D: [
    '###### ',
    '##   ##',
    '##   ##',
    '##   ##',
    '##   ##',
    '###### '
  ],
  A: [
    ' ##### ',
    '##   ##',
    '#######',
    '##   ##',
    '##   ##',
    '##   ##'
  ],
  N: [
    '##   ##',
    '###  ##',
    '#### ##',
    '## ####',
    '##  ###',
    '##   ##'
  ],
  G: [
    ' ######',
    '##     ',
    '## ####',
    '##   ##',
    '##   ##',
    ' ######'
  ],
  E: [
    '#######',
    '##     ',
    '#####  ',
    '##     ',
    '##     ',
    '#######'
  ],
  R: [
    '###### ',
    '##   ##',
    '###### ',
    '##  ## ',
    '##   ##',
    '##   ##'
  ],
  '!': [
    '  ##   ',
    '  ##   ',
    '  ##   ',
    '  ##   ',
    '       ',
    '  ##   '
  ]
};

const DANGER_WORD = ['D', 'A', 'N', 'G', 'E', 'R', '!'];

function dangerLines () {
  const height = LETTERS.D.length;
  const lines = [];
  for (let row = 0; row < height; row++) {
    lines.push(DANGER_WORD.map((ch) => LETTERS[ch][row]).join(' '));
  }
  return lines;
}

function centerText (text, width) {
  const label = String(text);
  const gap = Math.max(0, width - label.length);
  const left = Math.floor(gap / 2);
  return ' '.repeat(left) + label + ' '.repeat(gap - left);
}

/**
 * Filled octagon. Flat top is `flat` cells; each slope step grows by 2.
 * STOP is normal lettering; ACHTUNG! sits on the next row.
 * @returns {Array<{ indent: number, body: string, kind: string }>}
 */
function stopSignRows () {
  const flat = 20;
  const slope = 5;
  const thick = 2;
  const widest = flat + 2 * slope;
  const rows = [];

  function push (width, body, kind) {
    const indent = Math.floor((widest - width) / 2);
    rows.push({ indent, body, kind: kind || 'border' });
  }

  for (let i = 0; i < slope; i++) {
    const width = flat + 2 * i;
    push(width, '#'.repeat(width));
  }

  const inner = widest - thick * 2;
  function band (text, kind) {
    push(widest, '#'.repeat(thick) + centerText(text, inner) + '#'.repeat(thick), kind);
  }

  band('');
  band('');
  band('STOP', 'stop');
  band('ACHTUNG!', 'achtung');
  band('');
  band('');

  for (let i = slope - 1; i >= 0; i--) {
    const width = flat + 2 * i;
    push(width, '#'.repeat(width));
  }

  return rows;
}

function styleFor (kind) {
  const base = 'white-space:pre;font-family:' + MONO + ';line-height:' + LINE_PX + 'px;background:transparent;color:' + RED + ';';
  // Smaller glyphs, stretched so this word still occupies the same cells as
  // full-size type. Otherwise the octagon's right edge and DANGER! shift.
  if (kind === 'achtung') {
    return base + 'font-size:11px;font-weight:normal;letter-spacing:0.36em;';
  }
  if (kind === 'stop') return base + 'font-size:' + LINE_PX + 'px;font-weight:normal;';
  return base + 'font-size:' + LINE_PX + 'px;font-weight:bold;';
}

function legendSegments (body, word, wordRole) {
  // `#…# WORD #…#`: the word between runs of `#`, with any spaces. Plain
  // string checks, so a word with regex characters (`ACHTUNG!`) is literal.
  const at = body.indexOf(word);
  const left = at > 0 ? body.slice(0, at) : '';
  const right = at > 0 ? body.slice(at + word.length) : '';
  if (!/^#+\s*$/.test(left) || !/^\s*#+$/.test(right)) return [{ text: body, role: wordRole }];
  return [
    { text: left, role: 'border' },
    { text: word, role: wordRole },
    { text: right, role: 'border' }
  ];
}

const CLEAR_STYLE = 'white-space:pre;font-family:' + MONO + ';font-size:' + LINE_PX +
  'px;line-height:' + LINE_PX + 'px;background:transparent;color:transparent;';

const DANGER_STYLE = 'white-space:pre;font-family:' + MONO + ';font-size:' + LINE_PX +
  'px;line-height:' + LINE_PX + 'px;font-weight:bold;background:transparent;color:' + RED + ';';

function escapeFormat (value) {
  return String(value).replace(/%/g, '%%');
}

/**
 * Rows of the side-by-side sign and DANGER! word.
 * @returns {Array<{ indent: number, body: string, pad: number, danger: string, kind: string }>}
 */
function consoleDangerRows () {
  const sign = stopSignRows();
  const danger = dangerLines();
  const signWidth = sign.reduce((max, row) => Math.max(max, row.indent + row.body.length), 0);
  const dangerWidth = danger.reduce((max, line) => Math.max(max, line.length), 0);
  const dangerTop = Math.max(0, Math.floor((sign.length - danger.length) / 2));
  return sign.map((row, index) => {
    const used = row.indent + row.body.length;
    const di = index - dangerTop;
    const word = (di >= 0 && di < danger.length) ? danger[di] : '';
    return {
      indent: row.indent,
      body: row.body,
      pad: signWidth - used,
      danger: word.padEnd(dangerWidth),
      kind: row.kind
    };
  });
}

/**
 * console.log arguments: format string plus one style per %c.
 * @returns {{ format: string, styles: string[], explanation: string, explanationStyle: string }}
 */
function renderConsoleDangerWarning () {
  const rows = consoleDangerRows();
  let format = '';
  const styles = [];
  function push (text, style) {
    format += '%c' + escapeFormat(text);
    styles.push(style);
  }
  rows.forEach((row, index) => {
    push(' '.repeat(row.indent), CLEAR_STYLE);
    const segments = (row.kind === 'stop' || row.kind === 'achtung')
      ? legendSegments(row.body, row.kind === 'stop' ? 'STOP' : 'ACHTUNG!', row.kind)
      : [{ text: row.body, role: 'border' }];
    segments.forEach((segment) => push(segment.text, styleFor(segment.role)));
    push(' '.repeat(row.pad + GAP), CLEAR_STYLE);
    push(row.danger, DANGER_STYLE);
    if (index < rows.length - 1) format += '\n';
  });
  return {
    format,
    styles,
    explanation: EXPLANATION,
    explanationStyle: EXPLANATION_STYLE
  };
}

/**
 * True for the shortcuts that open DevTools (F12, Ctrl/Cmd+Shift+I, Cmd+Opt+I).
 * @param {Object} event
 * @returns {boolean}
 */
function isDevtoolsHotkey (event) {
  if (!event) return false;
  const key = String(event.key || '');
  if (key === 'F12') return true;
  const lower = key.toLowerCase();
  if (lower !== 'i') return false;
  if ((event.ctrlKey || event.metaKey) && event.shiftKey) return true;
  if (event.metaKey && event.altKey) return true;
  return false;
}

/**
 * Print the warning once. Used when DevTools is actually showing the console.
 * @returns {boolean}
 */
function printConsoleDangerWarning () {
  if (typeof window === 'undefined' || !window || window[FLAG]) return false;
  if (typeof console === 'undefined' || typeof console.log !== 'function') return false;
  window[FLAG] = true;
  const rendered = renderConsoleDangerWarning();
  console.log(rendered.format, ...rendered.styles);
  console.log('%c' + rendered.explanation, rendered.explanationStyle);
  return true;
}

/**
 * Arm the warning so it prints when the console opens (F12), not at page load.
 * Chrome formats logged objects only while DevTools is rendering them, so the
 * probe's id getter runs at that moment. The hotkey covers F12 itself.
 * @returns {boolean} true when this call armed it
 */
function warnBrowserConsole () {
  if (typeof window === 'undefined' || !window || window[ARMED]) return false;
  if (typeof console === 'undefined' || typeof console.log !== 'function') return false;
  window[ARMED] = true;

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('keydown', (event) => {
      if (isDevtoolsHotkey(event)) printConsoleDangerWarning();
    }, true);
  }

  const probe = (typeof Image === 'function') ? new Image() : {};
  Object.defineProperty(probe, 'id', {
    configurable: true,
    get () {
      printConsoleDangerWarning();
      return '';
    }
  });
  try {
    console.log(probe);
  } catch (err) {}
  return true;
}

module.exports = {
  CONSOLE_DANGER_EXPLANATION: EXPLANATION,
  LETTERS,
  consoleDangerRows,
  dangerLines,
  renderConsoleDangerWarning,
  isDevtoolsHotkey,
  printConsoleDangerWarning,
  warnBrowserConsole
};
