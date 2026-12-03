const test = require('node:test');
const assert = require('node:assert');
const { explain } = require('../src/brain/why');

const calm = {
  f0Mean: 200, energyMean: 0.1, zcrMean: 0.08,
  f0Std: 20, energyStd: 0.03, pauseCount: 4, pauseMax: 0.4
};

test('语速快加几乎没停，配上很短的回复', () => {
  const features = { ...calm, zcrMean: 0.12, pauseCount: 0 };
  const vector = { deviation: { f0: 0, energy: 0, rate: 0.3 }, scores: { anxiety: 0.7, tension: 0.6 } };
  const r = explain({ features, vector, reply: '嗯' });
  assert.ok(r.why.includes('语速比平时快'));
  assert.ok(r.why.includes('只回了一声'));
  assert.equal(r.replyLength, '很短');
  assert.ok(r.top.length > 0);
});

test('没有音频也能解释', () => {
  const r = explain({ features: null, vector: null, reply: '好' });
  assert.ok(r.why.includes('没有声音'));
  assert.equal(r.signals.length, 0);
});

test('平缓的声音不给假信号', () => {
  const vector = { deviation: { f0: 0, energy: 0, rate: 0 }, scores: { steadiness: 0.6, tenderness: 0.4 } };
  const r = explain({ features: calm, vector, reply: '今天过得怎么样呀' });
  assert.equal(r.signals.length, 0);
  assert.ok(r.why.includes('没听出明显偏离'));
});

test('信号最多三条', () => {
  const features = { ...calm, zcrMean: 0.2, pauseCount: 0, f0Std: 60, energyStd: 0.01 };
  const vector = { deviation: { f0: 0.5, energy: 0.4, rate: 0.5 }, scores: {} };
  const r = explain({ features, vector, reply: '好' });
  assert.equal(r.signals.length, 3);
});
