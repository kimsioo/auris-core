// 脱敏：写进长期记忆之前过一遍
//
// docs/privacy.md 里那张表在这里落地：
//   手机号 / 身份证号 / 银行卡号 → 占位符
//   具体住址 → 只留到街道级
//   第三方姓名 → 换成占位符（需要调用方给名单）
//   医疗与用药细节 → 原样保留，随访场景需要
//
// 纯函数：不碰网络、不碰磁盘，方便单测。

const PLACEHOLDERS = {
  phone: '[手机号]',
  idCard: '[身份证号]',
  bankCard: '[银行卡号]',
  address: '[地址]',
  name: '[姓名]'
};

// 顺序有讲究：身份证 18 位、银行卡 16-19 位、手机 11 位，长的先匹配，
// 免得被短的规则切碎。
const DIGIT_RULES = [
  { type: 'idCard', re: /(?<!\d)\d{17}[\dXx](?!\d)|(?<!\d)\d{15}(?!\d)/g },
  { type: 'bankCard', re: /(?<!\d)\d{16,19}(?!\d)/g },
  { type: 'phone', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g }
];

// 「XX路12号3栋2单元501」→ 只留「XX路」
const ADDRESS_DETAIL = /([\u4e00-\u9fa5]{2,}?(?:路|街|道|巷|大道))(\d+号[^\s，。；！？,;]{0,24})/g;

function sanitize(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) {
    return { text: '', hits: [] };
  }

  const names = Array.isArray(options.names)
    ? options.names.filter((n) => typeof n === 'string' && n.length > 0)
    : [];

  const hits = [];
  let out = text;

  for (const rule of DIGIT_RULES) {
    out = out.replace(rule.re, () => {
      hits.push(rule.type);
      return PLACEHOLDERS[rule.type];
    });
  }

  out = out.replace(ADDRESS_DETAIL, (_m, street) => {
    hits.push('address');
    return street;
  });

  for (const name of names) {
    if (!out.includes(name)) continue;
    out = out.split(name).join(PLACEHOLDERS.name);
    hits.push('name');
  }

  return { text: out, hits };
}

function summarize(hits) {
  const counts = {};
  for (const h of hits) counts[h] = (counts[h] || 0) + 1;
  return counts;
}

module.exports = { sanitize, summarize, PLACEHOLDERS };
