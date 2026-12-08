import assert from 'node:assert/strict';
import {
  audit, cleanFile, defaultCleanOptions, select,
  type CleanedFile, type FileEntry, type ProjectConfig, type Selection,
} from '../src/index.ts';
import { splitTitle } from '../src/audit.ts';

function entry(relPath: string): FileEntry {
  const ext = relPath.split('.').pop() ?? '';
  return {
    path: `/virtual/${relPath}`,
    relPath,
    name: relPath.split('/').pop() ?? relPath,
    ext,
    lang: ext.toUpperCase(),
    sizeBytes: 1,
    rawLines: 1,
    mtimeMs: Date.now(),
    encoding: 'UTF-8',
    included: true,
    entryScore: 0,
  };
}

function config(title: string, maxPages = 60): ProjectConfig {
  return {
    root: '/virtual',
    title,
    extensions: [],
    excludes: [],
    sortMode: 'entry',
    clean: defaultCleanOptions(),
    linesPerPage: 50,
    maxPages,
  };
}

function file(relPath: string, lines: string[]): CleanedFile {
  return cleanFile(entry(relPath), lines.join('\n'), defaultCleanOptions());
}

function code(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => `const ${prefix}${i} = ${i};`);
}

function find(items: ReturnType<typeof audit>, name: string) {
  return items.find((item) => item.name === name);
}

// —— 页眉：只核对结构，不宣称与申请表一致 ——
assert.deepEqual(splitTitle('测试系统V1.0'), { name: '测试系统', version: 'V1.0' });
assert.deepEqual(splitTitle('codersucker0.4.0'), { name: 'codersucker', version: '0.4.0' });
assert.deepEqual(splitTitle('智慧园区管理平台Ｖ１．０'), { name: '智慧园区管理平台', version: 'V1.0' }, '全角版本号按 NFKC 识别');
assert.deepEqual(splitTitle('Win10助手 V2.1.3'), { name: 'Win10助手', version: 'V2.1.3' }, '取最后一个版本号');
for (const title of ['3D打印管理系统', 'IPv6管理系统', 'Dev2工具', 'Python3工具']) {
  assert.equal(splitTitle(title).version, null, `「${title}」中的数字不是版本号`);
}

const small = [file('src/main.ts', code('a', 10))];
const smallSelection = select(small, 50, 60);
const headerOf = (title: string) => audit(small, smallSelection, config(title))
  .find((item) => item.name.includes('页眉') || item.name.includes('软件全称'))!;

assert.equal(headerOf('').status, 'fail');
assert.equal(headerOf('V1.0').name, '页眉缺少软件名称');
assert.equal(headerOf('V1.0').status, 'fail');
assert.equal(headerOf('3D打印管理系统').name, '页眉未检测到版本号', '名称里的数字不能冒充版本号');
assert.equal(headerOf('3D打印管理系统').status, 'warn');
const headerPass = headerOf('测试系统V1.0');
assert.equal(headerPass.status, 'pass');
assert.equal(headerPass.name, '页眉包含软件名称与版本号');
assert.match(headerPass.detail, /无法读取申请表/, '通过时也要提示人工核对申请表');
const digitNamePass = headerOf('3D打印管理系统V1.0');
assert.equal(digitNamePass.status, 'pass', '名称含数字但结尾有版本号时应通过');
assert.match(digitNamePass.detail, /3D打印管理系统/);
assert.match(digitNamePass.detail, /无法读取申请表/);
assert.ok(!audit(small, smallSelection, config('测试系统V1.0')).some((item) => item.name.includes('一致') && item.status === 'pass'),
  '不能宣称页眉与申请表一致');

// —— 首末页边界：逐行核对 ——
const plain = [file('src/a.ts', code('a', 30)), file('src/b.ts', code('b', 30))];
const plainSelection = select(plain, 50, 60);
const plainAudit = audit(plain, plainSelection, config('测试系统V1.0'));
assert.equal(find(plainAudit, '首页起于文件开头、末页止于文件结尾')?.status, 'pass');
assert.ok(!plainAudit.some((item) => item.name.includes('模块开头')), '不再输出未经核对的模块边界结论');

const tamperedHead: Selection = {
  ...plainSelection,
  pages: plainSelection.pages.map((page, i) => i === 0 ? { ...page, lines: ['被篡改的首行', ...page.lines.slice(1)] } : page),
};
assert.equal(find(audit(plain, tamperedHead, config('测试系统V1.0')), '首页未起于文件开头')?.status, 'fail');

const lastPageNo = plainSelection.pages.length - 1;
const tamperedTail: Selection = {
  ...plainSelection,
  pages: plainSelection.pages.map((page, i) => i === lastPageNo ? { ...page, lines: [...page.lines.slice(0, -1), '被篡改的末行'] } : page),
};
assert.equal(find(audit(plain, tamperedTail, config('测试系统V1.0')), '末页未止于文件结尾')?.status, 'fail');

// —— 后段起点：截断时如实报告位置 ——
// 3 × 40 行，2 页上限：后段从全流第 70 行开始，即 middle.ts 清洗后第 31 行
const midFiles = [file('src/first.ts', code('f', 40)), file('src/middle.ts', code('m', 40)), file('src/last.ts', code('l', 40))];
const midSelection = select(midFiles, 50, 2);
const midAudit = audit(midFiles, midSelection, config('测试系统V1.0', 2));
const midItem = find(midAudit, '第 2 页从文件中间开始');
assert.equal(midItem?.status, 'warn');
assert.match(midItem!.detail, /src\/middle\.ts」清洗后第 31 行/);
assert.match(midItem!.detail, /const m30 = 30;/, '提示中展示后段首行');
assert.equal(midItem!.location?.file, 'src/middle.ts');
assert.equal(find(midAudit, '首页起于文件开头、末页止于文件结尾')?.status, 'pass');

const fragmentLines = code('m', 40);
fragmentLines[30] = '}';
const fragmentFiles = [file('src/first.ts', code('f', 40)), file('src/middle.ts', fragmentLines), file('src/last.ts', code('l', 40))];
const fragmentAudit = audit(fragmentFiles, select(fragmentFiles, 50, 2), config('测试系统V1.0', 2));
assert.equal(find(fragmentAudit, '第 2 页首行疑似语句残片')?.status, 'warn', '页首为闭合括号时提示残片');

fragmentLines[30] = '    </div>';
const tagFiles = [file('src/first.ts', code('f', 40)), file('src/middle.tsx', fragmentLines), file('src/last.ts', code('l', 40))];
assert.equal(find(audit(tagFiles, select(tagFiles, 50, 2), config('测试系统V1.0', 2)), '第 2 页首行疑似语句残片')?.status, 'warn',
  '页首为闭合标签时提示残片');

// 50 + 10 + 50 行：后段恰好从 last.ts 第 1 行开始
const alignedFiles = [file('src/first.ts', code('f', 50)), file('src/middle.ts', code('m', 10)), file('src/last.ts', code('l', 50))];
const alignedAudit = audit(alignedFiles, select(alignedFiles, 50, 2), config('测试系统V1.0', 2));
assert.equal(find(alignedAudit, '第 2 页起于文件开头')?.status, 'pass');

const tamperedBack: Selection = {
  ...midSelection,
  pages: midSelection.pages.map((page, i) => i === 1 ? { ...page, lines: ['对不上的行', ...page.lines.slice(1)] } : page),
};
assert.equal(find(audit(midFiles, tamperedBack, config('测试系统V1.0', 2)), '后段起点与清洗结果不一致')?.status, 'fail');

// —— 成立日期：修改时间只作线索，通过和警告都要如实说明 ——
const foundedOf = (foundedDate: string | undefined) => audit(small, smallSelection, { ...config('测试系统V1.0'), foundedDate })
  .find((item) => item.name.includes('成立日期'));
assert.equal(foundedOf(undefined), undefined, '未填写成立日期时不输出该项');
assert.equal(foundedOf('2000-01-01')?.status, 'pass');
assert.match(foundedOf('2000-01-01')!.detail, /不能单独证明开发时间/);
assert.equal(foundedOf('2999-01-01')?.status, 'warn');
assert.equal(foundedOf('not-a-date'), undefined, '无效日期不参与判断');

console.log('✅ audit-checks 全部通过');
