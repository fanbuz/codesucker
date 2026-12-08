import type {
  AnnotatedLine, AttributionEvidence, AttributionKind, CleanOptions, CleanedFile, FileEntry,
} from './types.ts';
import { scanSource } from './language-syntax.ts';

const MASK_RULES: Array<{ re: RegExp; replace: (m: RegExpExecArray) => string }> = [
  {
    // key = "value" 形式的密钥/口令
    re: /((?:api[_-]?key|secret|token|passwd|password|access[_-]?key)\s*[:=]\s*["'])([^"']{4,})(["'])/gi,
    replace: (m) => m[1] + m[2].slice(0, 2) + '****' + m[3],
  },
  {
    // sk-/ghp_/AKIA 等平台密钥前缀
    re: /\b((?:sk|pk|ghp|gho|glpat|AKIA|ASIA)[-_][A-Za-z0-9_-]{8,})\b/g,
    replace: (m) => m[1].slice(0, 5) + '****',
  },
  {
    // 内网 IP
    re: /\b(?:10|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b/g,
    replace: () => '10.0.*.*',
  },
  {
    // 大陆手机号
    re: /\b1[3-9]\d{9}\b/g,
    replace: (m) => m[0].slice(0, 3) + '********',
  },
];

const ATTRIBUTION_PATTERNS: Array<{ kind: AttributionKind; re: RegExp }> = [
  { kind: 'author', re: /@author\b\s*[:：]?\s*([^*\r\n]+)/gi },
  {
    kind: 'copyright',
    re: /\bcopyright\b\s*(?:\(c\)|©)?\s*(?:\d{4}(?:\s*[-–—,]\s*\d{2,4})?\s*)?([^*\r\n]+)/gi,
  },
  {
    kind: 'copyright',
    re: /©\s*(?:\d{4}(?:\s*[-–—,]\s*\d{2,4})?\s*)?([^*\r\n]+)/g,
  },
];

function cleanAttributionSubject(value: string): string {
  return value
    .replace(/\s+@(?:since|version|see|param|return|throws?)\b.*$/i, '')
    .replace(/\ball\s+rights\s+reserved\.?\s*$/i, '')
    .replace(/(?:-->|#>|\*\/|\*\)|\*|#|\/\/)+\s*$/g, '')
    .replace(/^[\s:：,，;；-]+|[\s:：,，;；-]+$/g, '')
    .trim();
}

interface CommentFragment {
  line: number;
  text: string;
  rawLine: string;
}

/**
 * 只返回真正位于注释语法中的片段。署名关键字可能出现在字符串、HTML 文案或
 * 测试数据里；直接扫描整行会把这些普通内容误判为源码署名。
 */
function extractCommentFragments(rawText: string, ext: string): CommentFragment[] {
  return scanSource(rawText, ext).flatMap((line, lineIndex) => line.comments.map((text) => ({
    line: lineIndex + 1,
    text,
    rawLine: line.raw,
  })));
}

/**
 * 在任何清洗发生前提取署名证据。这里保留原始行与行号，
 * 后续审计再根据最终分页涉及的文件决定证据是否进入报告。
 */
export function extractAttributions(rawText: string, relPath: string, ext = relPath.split('.').pop() ?? ''): AttributionEvidence[] {
  const evidence: AttributionEvidence[] = [];
  const seen = new Set<string>();

  extractCommentFragments(rawText, ext).forEach((fragment) => {
    for (const pattern of ATTRIBUTION_PATTERNS) {
      pattern.re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.re.exec(fragment.text)) !== null) {
        const subject = cleanAttributionSubject(match[1] ?? '');
        if (subject && !/^\d{2,4}$/.test(subject)) {
          const key = `${pattern.kind}\0${fragment.line}\0${normalizeEvidenceSubject(subject)}`;
          if (!seen.has(key)) {
            seen.add(key);
            evidence.push({
              kind: pattern.kind,
              subject,
              file: relPath,
              line: fragment.line,
              text: fragment.rawLine,
            });
          }
        }
        if (match[0].length === 0) pattern.re.lastIndex++;
      }
    }
  });

  return evidence;
}

function normalizeEvidenceSubject(value: string): string {
  return value.normalize('NFKC').toLocaleLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function maskLine(line: string): { text: string; masked: boolean } {
  let out = line;
  let masked = false;
  for (const rule of MASK_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    let result = '';
    let last = 0;
    while ((m = rule.re.exec(out)) !== null) {
      masked = true;
      result += out.slice(last, m.index) + rule.replace(m);
      last = m.index + m[0].length;
    }
    if (masked && last > 0) out = result + out.slice(last);
  }
  return { text: out, masked };
}

const ZWJ = 0x200d;

/** 不占宽度：组合音标、零宽字符、方向控制符、变体选择符等 */
function isZeroWidth(cp: number): boolean {
  return (cp >= 0x0300 && cp <= 0x036f)
    || (cp >= 0x1ab0 && cp <= 0x1aff)
    || (cp >= 0x1dc0 && cp <= 0x1dff)
    || (cp >= 0x200b && cp <= 0x200f)
    || (cp >= 0x2028 && cp <= 0x202e)
    || (cp >= 0x2060 && cp <= 0x206f)
    || (cp >= 0x20d0 && cp <= 0x20ff)
    || (cp >= 0xfe00 && cp <= 0xfe0f)
    || (cp >= 0xfe20 && cp <= 0xfe2f)
    || cp === 0xfeff
    || (cp >= 0xe0100 && cp <= 0xe01ef);
}

/** 宋体中按全角显示的 Latin-1 符号（× ÷ · ° ± § ¨ ´ ¶） */
const FULL_WIDTH_LATIN1 = new Set([0xa7, 0xa8, 0xb0, 0xb1, 0xb4, 0xb6, 0xb7, 0xd7, 0xf7]);

/**
 * 按导出字体（宋体）估算单个码点的半角宽度。宁可高估：高估只会多折一行，
 * 低估会让 Word 自动回绕，导致单页超过 50 行。
 */
export function charWidth(cp: number): 0 | 1 | 2 {
  if (isZeroWidth(cp)) return 0;
  if (cp < 0x80) return 1;
  if (FULL_WIDTH_LATIN1.has(cp)) return 2;
  // 宋体（GB2312）中的希腊、西里尔字母为全角
  if ((cp >= 0x0391 && cp <= 0x03c9) || (cp >= 0x0401 && cp <= 0x0451)) return 2;
  // 谚文字母
  if (cp >= 0x1100 && cp <= 0x115f) return 2;
  // 通用标点、货币、字母式符号、数字形式、箭头、数学符号、制表符、几何图形、杂项符号（“”…—①→✅⚠ 等）
  if (cp >= 0x2000 && cp <= 0x2bff) return 2;
  // CJK 及之后的全角区、兼容区；代理对（Emoji 等）一律按全角
  if (cp >= 0x2e80) return 2;
  return 1;
}

export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) width += charWidth(ch.codePointAt(0)!);
  return width;
}

const BREAK_AFTER = new Set([' ', '\t', ',', ';', '(', '[', '{', '，', '；', '、', '。', '：', '（']);
const BINARY_OPERATORS = new Set(['+', '-', '*', '/', '%', '=', '&', '|', '<', '>', '?', ':', '^']);

/** 在 chars[at] 之前断开是否可读：前一字符后可断，或 chars[at] 是运算符的开头 */
function isReadableBreak(chars: readonly string[], at: number): boolean {
  const prev = chars[at - 1];
  if (BREAK_AFTER.has(prev)) return true;
  return BINARY_OPERATORS.has(chars[at]) && !BINARY_OPERATORS.has(prev);
}

/** 不在组合字符或 ZWJ 序列中间断开 */
function canBreakBefore(codePoints: readonly number[], at: number): boolean {
  return !isZeroWidth(codePoints[at]) && codePoints[at - 1] !== ZWJ;
}

/**
 * 半角宽度折行：每段估算宽度不超过 maxWidth，拼接后与原文完全一致。
 * 超宽时在接近上限的尾部窗口内优先选择空白、标点之后或二元运算符之前断开，窗口内没有可用断点再硬折断。
 */
export function wrapLine(line: string, maxWidth: number): string[] {
  // 每个 UTF-16 码元最多贡献宽度 2；纯可打印 ASCII 每字符宽度 1
  if (line.length * 2 <= maxWidth || (line.length <= maxWidth && /^[\x20-\x7e]*$/.test(line))) return [line];
  const chars = [...line];
  const codePoints = chars.map((ch) => ch.codePointAt(0)!);
  const widths = codePoints.map(charWidth);
  const window = Math.max(8, Math.floor(maxWidth / 4));
  const out: string[] = [];
  let start = 0;
  while (start < chars.length) {
    // 贪心找到宽度上限内的最远位置（零宽字符随前一字符留在本段）
    let end = start;
    let width = 0;
    while (end < chars.length && width + widths[end] <= maxWidth) width += widths[end++];
    if (end === chars.length) {
      out.push(chars.slice(start).join(''));
      break;
    }
    if (end === start) end = start + 1; // 单字符宽于上限时也要前进
    let hard = end;
    while (hard > start + 1 && !canBreakBefore(codePoints, hard)) hard--;
    let cut = hard;
    let tail = 0; // 在 at 处断开时需要挪到下一段的宽度
    for (let at = hard; at > start; at--) {
      if (at < hard) tail += widths[at];
      if (tail > window) break;
      if (canBreakBefore(codePoints, at) && isReadableBreak(chars, at)) { cut = at; break; }
    }
    out.push(chars.slice(start, cut).join(''));
    start = cut;
  }
  if (out.length === 0) out.push('');
  return out;
}

/**
 * 逐行清洗：带字符串状态机的注释剥离。
 * 关键点：字符串字面量内的注释符号（如 "https://..."）不会被误删。
 */
export function annotate(rawText: string, ext: string, opts: CleanOptions): AnnotatedLine[] {
  const result: AnnotatedLine[] = [];
  for (const scanned of scanSource(rawText, ext)) {
    const expandedRaw = scanned.raw.replace(/\t/g, ' '.repeat(opts.tabWidth));
    const expandedCode = scanned.code.replace(/\t/g, ' '.repeat(opts.tabWidth));

    if (!opts.removeComments && scanned.hadComment) {
      // 不删注释：原样保留
      const kept = expandedRaw.trimEnd();
      const { text, masked } = opts.maskSensitive ? maskLine(kept) : { text: kept, masked: false };
      const outLines = opts.wrapLongLines ? wrapLine(text, opts.maxLineWidth) : [text];
      result.push({ text: scanned.raw, kind: 'code', masked, out: outLines });
      continue;
    }

    const trimmed = expandedCode.trimEnd();
    if (trimmed.trim() === '' && !scanned.hadStringContent) {
      if (scanned.hadComment) {
        result.push({ text: scanned.raw, kind: 'comment', masked: false, out: [] });
      } else {
        result.push({
          text: scanned.raw, kind: 'blank', masked: false,
          out: opts.removeBlankLines ? [] : [''],
        });
      }
      continue;
    }
    const { text, masked } = opts.maskSensitive ? maskLine(trimmed) : { text: trimmed, masked: false };
    const outLines = opts.wrapLongLines ? wrapLine(text, opts.maxLineWidth) : [text];
    result.push({ text: scanned.raw, kind: 'code', masked, out: outLines });
  }
  return result;
}

export function cleanFile(entry: FileEntry, rawText: string, opts: CleanOptions): CleanedFile {
  const attributions = extractAttributions(rawText, entry.relPath, entry.ext);
  const annotated = annotate(rawText, entry.ext, opts);
  const lines: string[] = [];
  let removedComments = 0;
  let removedBlanks = 0;
  let maskedCount = 0;
  for (const a of annotated) {
    if (a.kind === 'comment') removedComments++;
    else if (a.kind === 'blank' && a.out.length === 0) removedBlanks++;
    if (a.masked) maskedCount++;
    lines.push(...a.out);
  }
  return { entry, lines, attributions, removedComments, removedBlanks, maskedCount };
}
