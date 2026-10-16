/** 经主进程校验后可恢复到界面的项目偏好；不包含内部扫描报告。 */
export interface ProjectConfigValues {
  title?: string;
  owner?: string;
  /** 著作权人成立日期 YYYY-MM-DD */
  foundedDate?: string;
  sortMode?: 'entry' | 'mtime' | 'manual';
  order?: string[];
  excludedRelPaths?: string[];
  clean?: ProjectCleanToggles;
  fmtDocx?: boolean;
  fmtTxt?: boolean;
  outDir?: string;
  thirdPartyRisk: { rulesVersion: string; keptFindingIds: string[] };
}

export interface ProjectCleanToggles {
  removeComments: boolean;
  removeBlankLines: boolean;
  maskSensitive: boolean;
  wrapLongLines: boolean;
}

/** 只接受真实存在的 YYYY-MM-DD 日期，拒绝 2020-02-30 这类会被 Date 自动进位的值 */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export const DEFAULT_PROJECT_CLEAN: Readonly<ProjectCleanToggles> = {
  removeComments: true,
  removeBlankLines: true,
  maskSensitive: true,
  wrapLongLines: true,
};
