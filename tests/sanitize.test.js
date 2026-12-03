const test = require('node:test');
const assert = require('node:assert');
const { sanitize, summarize } = require('../src/memory/sanitize');

test('手机号换成占位符', () => {
  const r = sanitize('我号码是 17328389070，打给我');
  assert.equal(r.text, '我号码是 [手机号]，打给我');
  assert.deepEqual(summarize(r.hits), { phone: 1 });
});

test('身份证和银行卡不会被手机号规则切碎', () => {
  const r = sanitize('身份证 110101199003071234，卡号 6222021234567890123');
  assert.ok(r.text.includes('[身份证号]'));
  assert.ok(r.text.includes('[银行卡号]'));
});

test('地址只留到街道', () => {
  const r = sanitize('我家在雨花区韶山南路12号3栋2单元501');
  assert.equal(r.text, '我家在雨花区韶山南路');
  assert.deepEqual(summarize(r.hits), { address: 1 });
});

test('医疗与用药细节原样保留', () => {
  const s = '碳酸锂每天两片，血锂 0.48';
  const r = sanitize(s);
  assert.equal(r.text, s);
  assert.equal(r.hits.length, 0);
});

test('给了名单才脱姓名', () => {
  const r = sanitize('麦麦今天来找我', { names: ['麦麦'] });
  assert.equal(r.text, '[姓名]今天来找我');
  assert.deepEqual(summarize(r.hits), { name: 1 });
});

test('空输入不炸', () => {
  assert.deepEqual(sanitize(''), { text: '', hits: [] });
  assert.deepEqual(sanitize(null), { text: '', hits: [] });
});
