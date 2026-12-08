/**
 * `.codesucker.json` 项目偏好的共享口径。
 *
 * 本模块不依赖 Node 内置模块，桌面端界面、主进程与后续命令行入口都通过
 * `@codesucker/core/project-config` 使用同一套字段、日期校验与「配置 → 扫描结果」合并规则。
 */
import type { ThirdPartyRiskReport } from './third-party/types.ts';

export type ProjectSortMode = 'entry' | 'mtime' | 'manual';

export interface ProjectCleanToggles {
  removeComments: boolean;
  removeBlankLines: boolean;
  maskSensitive: boolean;
  wrapLongLines: boolean;
}

export interface StoredThirdPartyRiskPreference {
  rulesVersion?: string;
  keptFindingIds?: readonly string[];
}

/** 经校验后可恢复的项目偏好；不包含内部扫描报告。 */
export interface ProjectConfigValues {
  title?: string;
  owner?: string;
  /** 著作权人成立日期 YYYY-MM-DD */
  foundedDate?: string;
  sortMode?: ProjectSortMode;
  order?: string[];
  excludedRelPaths?: string[];
  clean?: ProjectCleanToggles;
  fmtDocx?: boolean;
  fmtTxt?: boolean;
  outDir?: string;
  thirdPartyRisk: { rulesVersion: string; keptFindingIds: string[] };
}

export const DEFAULT_PROJECT_CLEAN: Readonly<ProjectCleanToggles> = {
  removeComments: true,
  removeBlankLines: true,
  maskSensitive: true,
  wrapLongLines: true,
};

/** 只接受真实存在的 YYYY-MM-DD 日期，拒绝 2020-02-30 这类会被 Date 自动进位的值 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** 按本地时区返回 YYYY-MM-DD，用于和用户填写的日历日期比较 */
export function localCalendarDate(now: Date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 成立日期选填；填写时必须是真实日期且不晚于 today，返回问题说明，合法或未填返回 null */
export function foundedDateIssue(value: string | undefined, today: string = localCalendarDate()): string | null {
  if (!value) return null;
  if (!isCalendarDate(value)) return '请填写有效的日期（YYYY-MM-DD）';
  if (value > today) return '成立日期不能晚于今天';
  return null;
}

/** 只把合法的成立日期交给处理、导出与保存；不合法时视为未填写 */
export function effectiveFoundedDate(value: string | undefined, today?: string): string | undefined {
  return value && foundedDateIssue(value, today) === null ? value : undefined;
}

/** 规则版本一致时恢复仍然存在的「确认纳入」第三方线索 */
export function restoreKeptFindingIds(
  report: Pick<ThirdPartyRiskReport, 'rulesVersion' | 'findings'>,
  stored: StoredThirdPartyRiskPreference | null | undefined,
): string[] {
  if (stored?.rulesVersion !== report.rulesVersion || !Array.isArray(stored.keptFindingIds)) return [];
  const valid = new Set(report.findings.map((finding) => finding.id));
  return [...new Set(stored.keptFindingIds.filter((id) => valid.has(id)))].sort();
}

export interface ScannedProjectFiles<T extends { relPath: string }> {
  files: readonly T[];
  entryOrder: readonly string[];
  mtimeOrder: readonly string[];
  thirdPartyRisk: Pick<ThirdPartyRiskReport, 'rulesVersion' | 'findings'>;
}

export interface AppliedProjectConfig<T extends { relPath: string }> {
  files: Array<T & { included: boolean }>;
  order: string[];
  sortMode: ProjectSortMode;
  title: string;
  owner: string;
  foundedDate: string;
  clean: ProjectCleanToggles;
  fmtDocx: boolean;
  fmtTxt: boolean;
  outDir: string;
  keptThirdPartyRiskFindingIds: string[];
}

/**
 * 把已保存的项目配置应用到一次新扫描结果上：
 * 排除列表决定纳入状态，配置中的顺序优先、其余文件按排序模式补齐，
 * 第三方线索仅在规则版本一致时恢复「确认纳入」。
 */
export function applySavedProjectConfig<T extends { relPath: string }>(
  scan: ScannedProjectFiles<T>,
  config: ProjectConfigValues | null | undefined,
): AppliedProjectConfig<T> {
  const excluded = new Set(config?.excludedRelPaths ?? []);
  const files = scan.files.map((file) => ({ ...file, included: !excluded.has(file.relPath) }));
  const known = new Set(files.map((file) => file.relPath));
  const order = (config?.order ?? []).filter((relPath) => known.has(relPath));
  const placed = new Set(order);
  const fallback = config?.sortMode === 'mtime' ? scan.mtimeOrder : scan.entryOrder;
  for (const relPath of fallback) {
    if (placed.has(relPath)) continue;
    placed.add(relPath);
    order.push(relPath);
  }
  return {
    files,
    order,
    sortMode: config?.sortMode ?? 'entry',
    title: config?.title ?? '',
    owner: config?.owner ?? '',
    foundedDate: isCalendarDate(config?.foundedDate) ? config.foundedDate : '',
    clean: { ...(config?.clean ?? DEFAULT_PROJECT_CLEAN) },
    fmtDocx: config?.fmtDocx ?? true,
    fmtTxt: config?.fmtTxt ?? false,
    outDir: config?.outDir ?? '',
    keptThirdPartyRiskFindingIds: restoreKeptFindingIds(scan.thirdPartyRisk, config?.thirdPartyRisk),
  };
}
