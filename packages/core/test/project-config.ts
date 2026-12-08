import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  applySavedProjectConfig, DEFAULT_PROJECT_CLEAN, effectiveFoundedDate, foundedDateIssue,
  isCalendarDate, localCalendarDate, restoreKeptFindingIds,
} from '../src/project-config.ts';

// 界面层与后续命令行入口都直接引用本模块，必须保持零运行时依赖
const source = fs.readFileSync(fileURLToPath(new URL('../src/project-config.ts', import.meta.url)), 'utf8');
const runtimeImports = source.split('\n').filter((line) => /^\s*import\s/.test(line) && !/^\s*import\s+type\s/.test(line));
assert.deepEqual(runtimeImports, [], 'project-config 只允许类型导入，不得引入 Node 或其他运行时依赖');

// 日历日期
assert.equal(isCalendarDate('2020-02-29'), true);
assert.equal(isCalendarDate('2021-02-29'), false, '非闰年 2 月 29 日不存在');
assert.equal(isCalendarDate('2020-02-30'), false);
assert.equal(isCalendarDate('2020-2-3'), false);
assert.equal(isCalendarDate(20200203), false);
assert.equal(localCalendarDate(new Date(2026, 0, 5, 23, 59)), '2026-01-05', '按本地时区取日期');

// 成立日期选填、真实且不晚于今天
const today = '2026-12-08';
assert.equal(foundedDateIssue('', today), null);
assert.equal(foundedDateIssue(undefined, today), null);
assert.equal(foundedDateIssue('2026-12-08', today), null, '当天成立合法');
assert.equal(foundedDateIssue('2026-12-09', today), '成立日期不能晚于今天');
assert.equal(foundedDateIssue('2026-02-30', today), '请填写有效的日期（YYYY-MM-DD）');
assert.equal(effectiveFoundedDate('2020-03-15', today), '2020-03-15');
assert.equal(effectiveFoundedDate('2030-01-01', today), undefined, '未来日期不参与校验');
assert.equal(effectiveFoundedDate('', today), undefined);

// 第三方线索恢复
const report = { rulesVersion: 'r2', findings: [{ id: 'a' }, { id: 'b' }] } as never;
assert.deepEqual(restoreKeptFindingIds(report, { rulesVersion: 'r2', keptFindingIds: ['b', 'gone', 'a', 'b'] }), ['a', 'b']);
assert.deepEqual(restoreKeptFindingIds(report, { rulesVersion: 'r1', keptFindingIds: ['a'] }), [], '规则版本变化后不恢复');
assert.deepEqual(restoreKeptFindingIds(report, null), []);

// 配置应用到新扫描结果
const scan = {
  files: [{ relPath: 'src/a.ts' }, { relPath: 'src/b.ts' }, { relPath: 'src/c.ts' }, { relPath: 'src/new.ts' }],
  entryOrder: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/new.ts'],
  mtimeOrder: ['src/new.ts', 'src/c.ts', 'src/b.ts', 'src/a.ts'],
  thirdPartyRisk: report,
};

const fresh = applySavedProjectConfig(scan, null);
assert.deepEqual(fresh.order, scan.entryOrder, '无配置时按入口优先');
assert.equal(fresh.files.every((file) => file.included), true);
assert.equal(fresh.sortMode, 'entry');
assert.deepEqual(fresh.clean, DEFAULT_PROJECT_CLEAN);
assert.notEqual(fresh.clean, DEFAULT_PROJECT_CLEAN, '返回副本，避免界面修改共享默认值');
assert.equal(fresh.fmtDocx, true);
assert.equal(fresh.fmtTxt, false);
assert.equal(fresh.foundedDate, '');

const applied = applySavedProjectConfig(scan, {
  title: '测试软件V1.0',
  owner: '测试公司',
  foundedDate: '2020-03-15',
  sortMode: 'mtime',
  order: ['src/c.ts', 'missing.ts', 'src/a.ts'],
  excludedRelPaths: ['src/b.ts', 'missing.ts'],
  clean: { removeComments: false, removeBlankLines: true, maskSensitive: false, wrapLongLines: true },
  fmtDocx: false,
  fmtTxt: true,
  outDir: '/tmp/out',
  thirdPartyRisk: { rulesVersion: 'r2', keptFindingIds: ['a'] },
});
assert.deepEqual(applied.order, ['src/c.ts', 'src/a.ts', 'src/new.ts', 'src/b.ts'], '配置顺序优先，新文件按 mtime 补齐，不存在的路径丢弃');
assert.deepEqual(applied.files.filter((file) => !file.included).map((file) => file.relPath), ['src/b.ts']);
assert.equal(applied.files.find((file) => file.relPath === 'src/new.ts')?.included, true, '新增文件默认纳入');
assert.equal(applied.title, '测试软件V1.0');
assert.equal(applied.owner, '测试公司');
assert.equal(applied.foundedDate, '2020-03-15');
assert.equal(applied.sortMode, 'mtime');
assert.equal(applied.clean.removeComments, false);
assert.equal(applied.fmtDocx, false);
assert.equal(applied.fmtTxt, true);
assert.equal(applied.outDir, '/tmp/out');
assert.deepEqual(applied.keptThirdPartyRiskFindingIds, ['a']);

assert.equal(applySavedProjectConfig(scan, { foundedDate: '2020-02-30', thirdPartyRisk: { rulesVersion: 'r2', keptFindingIds: [] } }).foundedDate, '', '不存在的日期不恢复');

console.log('✅ project-config 共享口径全部通过');
