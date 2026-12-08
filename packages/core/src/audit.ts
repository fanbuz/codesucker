import type { AuditItem, CleanedFile, ProjectConfig, Selection } from './types.ts';

function normalizeParty(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/<[^>]+>/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

function isSameParty(owner: string, subject: string): boolean {
  const ownerKey = normalizeParty(owner);
  const subjectKey = normalizeParty(subject);
  return !!ownerKey && !!subjectKey && (ownerKey.includes(subjectKey) || subjectKey.includes(ownerKey));
}

/** 版本号：V/v 加数字（前面不是字母，避免 IPv6、Dev2），或带点的纯数字（1.0、0.4.0） */
const VERSION_PATTERN = /(?<![A-Za-z])[Vv]\s?\d+(?:\.\d+)*(?!\.?\d)|(?<![\d.])\d+(?:\.\d+)+(?!\.?\d)/g;

/** 拆出页眉中的软件名称与最后一个版本号；全角字符先按 NFKC 归一 */
export function splitTitle(title: string): { name: string; version: string | null } {
  const normalized = title.normalize('NFKC').trim();
  const last = [...normalized.matchAll(VERSION_PATTERN)].at(-1);
  if (!last || last.index === undefined) return { name: normalized, version: null };
  const name = (normalized.slice(0, last.index) + normalized.slice(last.index + last[0].length)).trim();
  return { name, version: last[0] };
}

function startsWithLines(pageLines: string[], fileLines: string[]): boolean {
  const n = Math.min(pageLines.length, fileLines.length);
  for (let i = 0; i < n; i++) if (pageLines[i] !== fileLines[i]) return false;
  return true;
}

function endsWithLines(pageLines: string[], fileLines: string[]): boolean {
  const n = Math.min(pageLines.length, fileLines.length);
  for (let i = 1; i <= n; i++) if (pageLines[pageLines.length - i] !== fileLines[fileLines.length - i]) return false;
  return true;
}

/** 以闭合括号/标签、分隔符或续接运算符开头的行，单独出现在页首时难以阅读 */
const FRAGMENT_START = /^\s*(?:[)\]},;:.?]|<\/|&&|\|\||$)/;

function boundaryItems(files: CleanedFile[], selection: Selection): AuditItem[] {
  const { pages } = selection;
  const nonEmpty = files.filter((file) => file.lines.length > 0);
  const firstFile = nonEmpty[0];
  const lastFile = nonEmpty[nonEmpty.length - 1];
  const firstPage = pages[0];
  const lastPage = pages[pages.length - 1];
  const items: AuditItem[] = [];

  const headOk = firstPage.startFile === firstFile.entry.name && startsWithLines(firstPage.lines, firstFile.lines);
  const tailOk = lastPage.endFile === lastFile.entry.name && endsWithLines(lastPage.lines, lastFile.lines);
  if (headOk && tailOk) {
    items.push({
      status: 'pass', name: '首页起于文件开头、末页止于文件结尾',
      detail: `第 1 页从「${firstFile.entry.relPath}」第 1 行开始，第 ${lastPage.no} 页止于「${lastFile.entry.relPath}」最后一行`,
    });
  } else {
    const broken = headOk ? lastFile : firstFile;
    items.push({
      status: 'fail', name: headOk ? '末页未止于文件结尾' : '首页未起于文件开头',
      detail: headOk
        ? `第 ${lastPage.no} 页的末行与「${lastFile.entry.relPath}」的最后一行不一致，请重新处理后再校验`
        : `第 1 页的首行与「${firstFile.entry.relPath}」的第 1 行不一致，请重新处理后再校验`,
      location: { file: broken.entry.relPath },
    });
  }

  if (!selection.truncated || selection.splitAfterPage === null) return items;

  // 后段起点：由分页结果反推清洗后的流位置，再与源文件逐行对照
  const backPages = pages.slice(selection.splitAfterPage);
  const backLines = backPages.reduce((sum, page) => sum + page.lines.length, 0);
  let offset = selection.totalLines - backLines;
  let backFile: CleanedFile | undefined;
  for (const file of files) {
    if (offset < file.lines.length) { backFile = file; break; }
    offset -= file.lines.length;
  }
  const backPage = backPages[0];
  const firstLine = backPage?.lines[0];
  if (!backPage || !backFile || backFile.lines[offset] !== firstLine) {
    items.push({
      status: 'fail', name: '后段起点与清洗结果不一致',
      detail: `第 ${selection.splitAfterPage + 1} 页的首行无法在清洗结果中定位，请重新处理后再校验`,
    });
  } else if (offset === 0) {
    items.push({
      status: 'pass', name: `第 ${backPage.no} 页起于文件开头`,
      detail: `后段从「${backFile.entry.relPath}」第 1 行开始；第 ${selection.splitAfterPage}/${backPage.no} 页间为前后段分界（规范允许不连续）`,
    });
  } else {
    const preview = firstLine!.trim() === '' ? '（空行）' : `「${firstLine!.trim().slice(0, 40)}」`;
    items.push({
      status: 'warn',
      name: FRAGMENT_START.test(firstLine!) ? `第 ${backPage.no} 页首行疑似语句残片` : `第 ${backPage.no} 页从文件中间开始`,
      detail: `后段从「${backFile.entry.relPath}」清洗后第 ${offset + 1} 行开始，首行为${preview}。` +
        '规范允许前后段不连续，请在预览中确认该页起始行完整易读',
      location: { file: backFile.entry.relPath },
    });
  }
  return items;
}

export function audit(
  files: CleanedFile[],
  selection: Selection,
  config: ProjectConfig,
): AuditItem[] {
  const items: AuditItem[] = [];
  const { pages } = selection;
  const lpp = config.linesPerPage;

  // 1. 页眉（软件全称+版本号）：只核对结构，无法读取申请表，不宣称一致
  const header = splitTitle(config.title);
  if (!config.title.trim()) {
    items.push({ status: 'fail', name: '缺少软件全称+版本号', detail: '页眉为空会被直接退回，请在「清洗与排版」中填写，须与申请表完全一致' });
  } else if (!/\p{L}/u.test(header.name)) {
    items.push({ status: 'fail', name: '页眉缺少软件名称', detail: `「${config.title}」中只有版本号，页眉须为软件全称+版本号，并与申请表完全一致` });
  } else if (!header.version) {
    items.push({ status: 'warn', name: '页眉未检测到版本号', detail: `「${config.title}」中未检测到 V1.0、1.0.0 这类版本号；页眉须为软件全称+版本号，并与申请表完全一致` });
  } else {
    items.push({
      status: 'pass', name: '页眉包含软件名称与版本号',
      detail: `识别到名称「${header.name}」、版本号「${header.version}」。本工具无法读取申请表，请逐字核对页眉与申请表一致`,
    });
  }

  const hasCodeContent = files.some((file) => file.lines.length > 0)
    && selection.totalLines > 0
    && selection.pickedLines > 0
    && pages.length > 0;

  if (!hasCodeContent) {
    items.push({
      status: 'fail',
      name: '没有可用于申报的代码内容',
      detail: '所选文件在清洗后为 0 行、0 页，请调整文件选择或关闭部分清洗规则后重新校验',
    });
  } else {
    // 2. 每页行数
    const shortPages = pages.filter((p, i) => i < pages.length - 1 && p.lines.length < lpp);
    if (shortPages.length > 0) {
      items.push({ status: 'fail', name: `${shortPages.length} 页行数不足 ${lpp} 行`, detail: `第 ${shortPages.map((p) => p.no).join('、')} 页行数不足（仅末页允许不满）` });
    } else {
      items.push({ status: 'pass', name: `每页行数均 ≥ ${lpp} 行`, detail: `共 ${pages.length} 页，${selection.truncated ? '每页恰好' : '除末页外每页'} ${lpp} 行` });
    }

    // 3. 末页 2/3
    const last = pages[pages.length - 1];
    if (last.lines.length < Math.ceil((lpp * 2) / 3)) {
      items.push({ status: 'warn', name: `末页仅 ${last.lines.length} 行，不足页面 2/3`, detail: '建议补充或调整截取点，避免末页过短被认定为凑页' });
    } else {
      items.push({ status: 'pass', name: '末页行数满足 2/3 要求', detail: `末页 ${last.lines.length} 行` });
    }

    // 4. 首末页与后段起点：按清洗结果逐行核对文件边界，不做语法层面的模块判断
    items.push(...boundaryItems(files, selection));
  }

  // 5. 空行残留
  if (config.clean.removeBlankLines) {
    let blankCount = 0;
    for (const p of pages) for (const l of p.lines) if (l.trim() === '') blankCount++;
    if (blankCount > 0) {
      items.push({ status: 'warn', name: `检测到 ${blankCount} 个残留空行`, detail: '空行会摊薄有效代码行数，建议开启「删除空行」后重新生成' });
    }
  }

  // 6. 署名/版权冲突扫描：证据在清洗前提取，只检查最终分页涉及的文件。
  if (config.owner) {
    const selected = new Set(selection.selectedRelPaths);
    const hits = files
      .filter((file) => selected.has(file.entry.relPath))
      .flatMap((file) => file.attributions)
      .filter((evidence) => !isSameParty(config.owner!, evidence.subject));
    if (hits.length > 0) {
      const h = hits[0];
      items.push({
        status: 'fail', name: '检测到疑似他人署名',
        detail: `检测到署名主体「${h.subject}」，与著作权人「${config.owner}」不一致，共 ${hits.length} 处`,
        location: { file: h.file, line: h.line },
        evidence: hits.slice(0, 5).map((item) => ({
          location: { file: item.file, line: item.line },
          detail: item.text.trim(),
        })),
      });
    } else {
      items.push({ status: 'pass', name: '未检测到他人署名', detail: `入选代码中没有与著作权人「${config.owner}」冲突的 @author / Copyright 声明` });
    }
  }

  // 7. 文件时间早于成立日期：修改时间会因复制、git 检出而变化，只作线索
  const founded = config.foundedDate ? new Date(config.foundedDate).getTime() : Number.NaN;
  if (!Number.isNaN(founded)) {
    const early = files.filter((f) => f.entry.included && f.entry.mtimeMs < founded);
    if (early.length === 0) {
      items.push({
        status: 'pass', name: '未发现修改时间早于成立日期的文件',
        detail: `已纳入文件的修改时间均不早于 ${config.foundedDate}；修改时间会因复制、git 检出而改变，不能单独证明开发时间`,
      });
    } else {
      items.push({
        status: 'warn', name: `${early.length} 个文件修改时间早于成立日期`,
        detail: `${early.slice(0, 3).map((f) => f.entry.name).join('、')} 等文件早于 ${config.foundedDate}，如存在前期开发行为需提交《前期开发说明》`,
        location: { file: early[0].entry.relPath },
        evidence: early.slice(0, 5).map((file) => ({
          location: { file: file.entry.relPath },
          detail: `修改时间 ${new Date(file.entry.mtimeMs).toISOString().slice(0, 10)}，早于成立日期 ${config.foundedDate}`,
        })),
      });
    }
  }

  const rank = { fail: 0, warn: 1, pass: 2 } as const;
  items.sort((a, b) => rank[a.status] - rank[b.status]);
  return items;
}
