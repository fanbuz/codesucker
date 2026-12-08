import assert from 'node:assert/strict';
import { charWidth, displayWidth, wrapLine } from '../src/index.ts';

const cp = (ch: string) => ch.codePointAt(0)!;

// —— 码点宽度 ——
for (const ch of ['“', '”', '‘', '’', '…', '—', '①', '→', '×', '✅', '⚠', '·', '中', '，', 'Ａ', '😀', 'α', 'Д', '─']) {
  assert.equal(charWidth(cp(ch)), 2, `「${ch}」应按全角估算`);
}
for (const code of [0x200d, 0xfe0f, 0xfe0e, 0x0301, 0x200b, 0xfeff]) {
  assert.equal(charWidth(code), 0, `U+${code.toString(16).toUpperCase()} 应按零宽估算`);
}
for (const ch of ['a', 'Z', '0', ' ', '{', '~']) assert.equal(charWidth(cp(ch)), 1);
assert.equal(displayWidth('⚠️'), 2, '变体选择符不额外占宽');
assert.equal(displayWidth('é'), 1, '组合音标不额外占宽');

function assertWrapped(line: string, maxWidth: number, label: string): string[] {
  const parts = wrapLine(line, maxWidth);
  assert.equal(parts.join(''), line, `${label}：拼接后应与原文完全一致`);
  for (const part of parts) {
    assert.ok(displayWidth(part) <= maxWidth || [...part].length === 1, `${label}：段宽 ${displayWidth(part)} 超过 ${maxWidth}：${part}`);
    assert.notEqual(part, '', `${label}：不应产生空段`);
  }
  return parts;
}

// —— 兼容：纯 ASCII 无断点时硬折断 ——
assert.deepEqual(wrapLine('a'.repeat(100), 78), ['a'.repeat(78), 'a'.repeat(22)]);
assert.deepEqual(wrapLine('', 78), ['']);
assert.deepEqual(wrapLine('short', 78), ['short']);

// —— 中英混排标点：旧算法把“”…—按半角计，会低估宽度 ——
const mixed = '    log.info("用户“张三”已登录……当前状态——正常①，耗时×3→完成✅；请注意⚠️", userId, sessionId, requestId);';
const mixedParts = assertWrapped(mixed, 78, '中英混排');
assert.ok(mixedParts.length >= 2);
assert.match(mixedParts[0], /[ ,;，；(]$/, `应优先在空白或标点后断开：${mixedParts[0]}`);

// —— 大量中文引号与全角符号 ——
const quotes = '“你好”'.repeat(30);
assertWrapped(quotes, 78, '中文引号');

// —— Emoji ZWJ 序列不被拆开 ——
const family = '👨‍👩‍👧‍👦';
const emojiLine = `const s = "${family.repeat(12)}";`;
const emojiParts = assertWrapped(emojiLine, 78, 'Emoji ZWJ');
for (const part of emojiParts.slice(1)) {
  assert.notEqual(part.codePointAt(0), 0x200d, '续行不应以 ZWJ 开头');
}
for (const part of emojiParts.slice(0, -1)) {
  assert.ok(!part.endsWith('‍'), '段尾不应停在 ZWJ 上');
}

// —— 长 URL：在 / 处断开，不丢字符 ——
const url = `    private static final String API = "https://api.example.com/v1/projects/${'a'.repeat(20)}/files/${'b'.repeat(20)}/content?format=docx&lang=zh";`;
const urlParts = assertWrapped(url, 78, '长 URL');
assert.ok(urlParts.length >= 2);

// —— 超长标识符：无断点时硬折断 ——
const ident = 'x'.repeat(200);
assert.deepEqual(wrapLine(ident, 78).map((part) => part.length), [78, 78, 44]);

// —— 运算符：在二元运算符之前断开，不拆开 && / => ——
const expr = `${'const total = alpha + beta '.padEnd(60, ' ')}&& gamma.isReady() && delta.check() => result`;
const exprParts = assertWrapped(expr, 78, '运算符');
for (const part of exprParts.slice(1)) {
  assert.ok(!part.startsWith('&') || part.startsWith('&&'), `不应拆开 &&：${part}`);
  assert.ok(!part.startsWith('>'), `不应拆开 =>：${part}`);
}

// —— 单个全角字符宽于上限时仍然前进 ——
assert.deepEqual(wrapLine('中文', 1), ['中', '文']);

console.log('✅ wrap width 全部通过');
