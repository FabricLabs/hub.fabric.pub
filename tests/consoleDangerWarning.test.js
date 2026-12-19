'use strict';

const assert = require('assert');
const {
  CONSOLE_DANGER_EXPLANATION,
  LETTERS,
  consoleDangerRows,
  renderConsoleDangerWarning,
  isDevtoolsHotkey,
  printConsoleDangerWarning,
  warnBrowserConsole
} = require('../functions/consoleDangerWarning');

describe('consoleDangerWarning', function () {
  it('draws a stop sign with STOP, smaller ACHTUNG!, and DANGER! on the right', function () {
    const rows = consoleDangerRows();
    const stop = rows.find((row) => row.body.includes('STOP'));
    const achtung = rows.find((row) => row.body.includes('ACHTUNG!'));
    const stopAt = rows.indexOf(stop);
    const achtungAt = rows.indexOf(achtung);

    assert.ok(stop, 'STOP legend');
    assert.ok(achtung, 'ACHTUNG! legend');
    assert.ok(achtungAt > stopAt, 'ACHTUNG! sits below STOP');
    assert.ok(rows[0].body.startsWith('#'), 'octagon top');
    assert.ok(rows[rows.length - 1].body.startsWith('#'), 'octagon bottom');
    assert.ok(stop.body.startsWith('##'));
    assert.ok(stop.body.endsWith('##'));
    assert.ok(stop.pad >= 0);
    assert.ok(stop.danger.trim().startsWith('#'), 'DANGER! is to the right of STOP');

    Object.keys(LETTERS).forEach((letter) => {
      LETTERS[letter].forEach((line) => {
        assert.strictEqual(line.length, 7, letter);
      });
    });

    const rendered = renderConsoleDangerWarning();
    const chunks = rendered.format.split('%c').slice(1);
    assert.strictEqual(chunks.length, rendered.styles.length);

    const stopStyle = rendered.styles[chunks.findIndex((chunk) => chunk.includes('STOP'))];
    const achtungStyle = rendered.styles[chunks.findIndex((chunk) => chunk.includes('ACHTUNG!'))];
    assert.ok(stopStyle.includes('font-weight:normal'));
    assert.ok(stopStyle.includes('font-size:16px'));
    assert.ok(stopStyle.includes('color:#d40000'));
    assert.ok(achtungStyle.includes('font-size:11px'));
    assert.ok(achtungStyle.includes('font-weight:normal'));
    assert.ok(achtungStyle.includes('letter-spacing:'));
    const stopSize = Number(stopStyle.match(/font-size:(\d+)px/)[1]);
    const achtungSize = Number(achtungStyle.match(/font-size:(\d+)px/)[1]);
    assert.ok(achtungSize < stopSize);

    const dangerStyle = rendered.styles[chunks.findIndex((chunk) => chunk.includes('##   ##'))];
    assert.ok(dangerStyle.includes('color:#d40000'));
    assert.ok(dangerStyle.includes('font-weight:bold'));
  });

  it('explains that pasted commands can lose funds', function () {
    assert.strictEqual(
      CONSOLE_DANGER_EXPLANATION,
      'Pasting commands here can cause you to lose your funds. Only proceed if you know exactly what you are doing.'
    );
    const rendered = renderConsoleDangerWarning();
    assert.strictEqual(rendered.explanation, CONSOLE_DANGER_EXPLANATION);
  });

  it('prints in the console when DevTools opens, and stays quiet in node', function () {
    assert.strictEqual(warnBrowserConsole(), false);
    assert.strictEqual(isDevtoolsHotkey({ key: 'F12' }), true);
    assert.strictEqual(isDevtoolsHotkey({ key: 'I', ctrlKey: true, shiftKey: true }), true);
    assert.strictEqual(isDevtoolsHotkey({ key: 'i', metaKey: true, altKey: true }), true);
    assert.strictEqual(isDevtoolsHotkey({ key: 'i', ctrlKey: true }), false);

    const logs = [];
    const previous = console.log;
    const previousWindow = global.window;
    let onKey = null;
    console.log = (...args) => logs.push(args);
    global.window = {
      addEventListener (type, fn) {
        if (type === 'keydown') onKey = fn;
      }
    };
    try {
      assert.strictEqual(warnBrowserConsole(), true);
      assert.strictEqual(warnBrowserConsole(), false);
      assert.strictEqual(logs.length, 1, 'page load only arms a probe');
      assert.ok(!String(logs[0][0]).includes('STOP'));

      onKey({ key: 'F12' });
      assert.ok(String(logs[1][0]).includes('STOP'));
      assert.ok(String(logs[1][0]).includes('ACHTUNG!'));
      assert.strictEqual(logs[2][1], renderConsoleDangerWarning().explanationStyle);
      assert.ok(String(logs[2][0]).includes('lose your funds'));

      onKey({ key: 'F12' });
      assert.strictEqual(logs.length, 3);
    } finally {
      console.log = previous;
      if (previousWindow === undefined) delete global.window;
      else global.window = previousWindow;
    }
  });

  it('prints when the console renders the open-devtools probe', function () {
    const logs = [];
    const previous = console.log;
    const previousWindow = global.window;
    console.log = (...args) => logs.push(args);
    global.window = { addEventListener () {} };
    try {
      warnBrowserConsole();
      const probe = logs[0][0];
      void probe.id;
      assert.strictEqual(printConsoleDangerWarning(), false);
      assert.ok(String(logs[1][0]).includes('STOP'));
    } finally {
      console.log = previous;
      if (previousWindow === undefined) delete global.window;
      else global.window = previousWindow;
    }
  });
});
