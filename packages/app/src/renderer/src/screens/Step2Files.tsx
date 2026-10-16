import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import { completeFileOrder, moveOrderItem, orderedIncluded, reorderIncludedPaths, toast, useStore, type FileRow } from '../store';
import { unlockStep } from '../wizard-progress';
import {
  aggregateStats, compositionCells, includeOnlyExtension, rankExtensionStats,
  scopeTotals, setExtensionIncluded, statValue, summarizeFileTypes,
  type ExtensionStat, type StatMetric, type StatScope,
} from '../file-type-stats';
import {
  buildFileTree, filterFileTree, invertAllIncluded, normalizeFileTreeSearchQuery,
  setAllIncluded, setDirectoryIncluded,
  type FileTreeDirectoryNode, type FileTreeFileNode, type SelectionState,
} from '../file-selection';
import { ScanIssueReport } from '../components/ScanIssueReport';
import { ThirdPartyClueSummaryButton, ThirdPartyRiskDialog } from '../components/ThirdPartyRiskPanel';
import { excludeThirdPartyFinding, keepThirdPartyFinding } from '../third-party-risk-state';
import type { ThirdPartyRiskFinding } from '@codesucker/core';

const FILE_TREE_SEARCH_DEBOUNCE_MS = 180;
/** 拖拽到列表上下边缘这一距离内时自动滚动 */
const ORDER_AUTOSCROLL_EDGE_PX = 56;
const ORDER_AUTOSCROLL_MAX_SPEED = 18;

const LANG_COLORS: Record<string, [string, string]> = {
  KT: ['#7c5cff', 'rgba(124,92,255,.12)'], JAVA: ['#e76f51', 'rgba(231,111,81,.12)'],
  PY: ['#2a9d8f', 'rgba(42,157,143,.12)'], TS: ['#2563eb', 'rgba(37,99,235,.12)'],
  TSX: ['#2563eb', 'rgba(37,99,235,.12)'], JS: ['#b8860b', 'rgba(184,134,11,.14)'],
  GO: ['#0891b2', 'rgba(8,145,178,.12)'], XML: ['#d97706', 'rgba(217,119,6,.12)'],
  HTML: ['#dc2626', 'rgba(220,38,38,.10)'], CSS: ['#7c3aed', 'rgba(124,58,237,.10)'],
  SCSS: ['#c026d3', 'rgba(192,38,211,.10)'], LESS: ['#1d4ed8', 'rgba(29,78,216,.10)'],
  CPP: ['#2563eb', 'rgba(37,99,235,.12)'], C: ['#64748b', 'rgba(100,116,139,.12)'],
  CS: ['#16a34a', 'rgba(22,163,74,.12)'], RS: ['#b45309', 'rgba(180,83,9,.12)'],
  SWIFT: ['#ea580c', 'rgba(234,88,12,.12)'], VUE: ['#059669', 'rgba(5,150,105,.12)'],
  PASCAL: ['#9a7b00', 'rgba(154,123,0,.12)'], POWERSHELL: ['#2563eb', 'rgba(37,99,235,.12)'],
  VB: ['#7e22ce', 'rgba(126,34,206,.12)'], R: ['#2774a8', 'rgba(39,116,168,.12)'],
  HCL: ['#844fba', 'rgba(132,79,186,.12)'], GROOVY: ['#0e7490', 'rgba(14,116,144,.12)'],
  BATCH: ['#4d7c0f', 'rgba(77,124,15,.12)'],
};
const langStyle = (lang: string) => LANG_COLORS[lang] ?? ['#6f6f78', 'rgba(110,110,120,.12)'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function SelectionCheckbox({ state, label, onChange }: {
  state: SelectionState;
  label: string;
  onChange: () => void;
}) {
  return (
    <button type="button" className={`file-tree-checkbox is-${state}`} role="checkbox"
      aria-checked={state === 'mixed' ? 'mixed' : state === 'checked'} aria-label={label} onClick={onChange}>
      <span aria-hidden="true">{state === 'checked' ? '✓' : state === 'mixed' ? '−' : ''}</span>
    </button>
  );
}

function FileTreeNode({ node, depth, expandedDirectories, onToggleExpanded, onToggleDirectory, onToggleFile }: {
  node: FileTreeDirectoryNode<FileRow> | FileTreeFileNode<FileRow>;
  depth: number;
  expandedDirectories: ReadonlySet<string>;
  onToggleExpanded: (relPath: string) => void;
  onToggleDirectory: (node: FileTreeDirectoryNode<FileRow>) => void;
  onToggleFile: (relPath: string) => void;
}) {
  const paddingLeft = 6 + depth * 14;
  if (node.kind === 'file') {
    const [fg, bg] = langStyle(node.file.lang);
    return (
      <div className="file-tree-row file-tree-row--file row-hover" style={{ paddingLeft }}>
        <span className="file-tree-row__spacer" aria-hidden="true" />
        <SelectionCheckbox state={node.file.included ? 'checked' : 'unchecked'}
          label={`${node.file.included ? '取消' : '选择'}文件 ${node.relPath}`} onChange={() => onToggleFile(node.file.relPath)} />
        <span className="file-tree-row__language" style={{ color: fg, background: bg }}>{node.file.lang}</span>
        <span className="file-tree-row__name" title={node.relPath}>{node.file.name}</span>
        <span className="file-tree-row__meta" title={`编码：${node.file.encoding}`}>
          {node.file.encoding === 'UTF-8' ? '' : `${node.file.encoding} · `}{node.file.rawLines} 行
        </span>
      </div>
    );
  }

  const expanded = expandedDirectories.has(node.relPath);
  return (
    <div className="file-tree-branch">
      <div className="file-tree-row file-tree-row--directory" style={{ paddingLeft }}>
        <button type="button" className={`file-tree-disclosure${expanded ? ' is-expanded' : ''}`}
          aria-label={`${expanded ? '折叠' : '展开'}目录 ${node.relPath}`} aria-expanded={expanded}
          onClick={() => onToggleExpanded(node.relPath)}>
          <span aria-hidden="true">›</span>
        </button>
        <SelectionCheckbox state={node.selectionState}
          label={`${node.selectionState === 'checked' ? '取消' : '选择'}目录 ${node.relPath}`}
          onChange={() => onToggleDirectory(node)} />
        <button type="button" className="file-tree-row__directory-name" title={node.relPath}
          onClick={() => onToggleExpanded(node.relPath)}>{node.name}</button>
        <span className="file-tree-row__meta" title={`已纳入 ${node.includedFiles}，共 ${node.totalFiles} 个文件`}>
          {node.includedFiles} / {node.totalFiles}
        </span>
      </div>
      {expanded && node.children.map((child) => (
        <FileTreeNode key={child.key} node={child} depth={depth + 1}
          expandedDirectories={expandedDirectories} onToggleExpanded={onToggleExpanded}
          onToggleDirectory={onToggleDirectory} onToggleFile={onToggleFile} />
      ))}
    </div>
  );
}

export default function Step2Files() {
  const s = useStore();
  // 拖拽期间只在本地预览顺序，松手落在列表内才写入 store；Esc 或拖出列表即取消
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const [dragPath, setDragPath] = useState<string | null>(null);
  const droppedRef = useRef(false);
  const orderListRef = useRef<HTMLDivElement>(null);
  const autoScrollRef = useRef({ speed: 0, frame: 0 });
  const [statScope, setStatScope] = useState<StatScope>('included');
  const [statMetric, setStatMetric] = useState<StatMetric>('rawLines');
  const [showAllTypes, setShowAllTypes] = useState(false);
  const [thirdPartyDialogOpen, setThirdPartyDialogOpen] = useState(false);
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(() => new Set());
  const [fileTreeSearchInput, setFileTreeSearchInput] = useState('');
  const [fileTreeSearchQuery, setFileTreeSearchQuery] = useState('');
  const [searchExpansionOverrides, setSearchExpansionOverrides] = useState<{
    query: string;
    values: ReadonlyMap<string, boolean>;
  }>(() => ({ query: '', values: new Map() }));
  const [isFilteringFileTree, startFileTreeTransition] = useTransition();

  const byRel = useMemo(() => new Map(s.files.map((f) => [f.relPath, f])), [s.files]);
  const included = orderedIncluded(s);

  const tree = useMemo(() => buildFileTree(s.files, s.pathSeparator), [s.files, s.pathSeparator]);
  const treeSearchResult = useMemo(
    () => filterFileTree(tree, fileTreeSearchQuery, s.pathSeparator),
    [tree, fileTreeSearchQuery, s.pathSeparator],
  );
  const normalizedSearchInput = normalizeFileTreeSearchQuery(fileTreeSearchInput, s.pathSeparator);
  const isFileTreeSearchActive = fileTreeSearchQuery.length > 0;
  const isFileTreeSearchWaiting = normalizedSearchInput !== fileTreeSearchQuery;
  const visibleExpandedDirectories = useMemo(() => {
    if (!isFileTreeSearchActive) return expandedDirectories;
    const next = new Set(expandedDirectories);
    for (const relPath of treeSearchResult.expandedDirectories) next.add(relPath);
    if (searchExpansionOverrides.query === fileTreeSearchQuery) {
      for (const [relPath, expanded] of searchExpansionOverrides.values) {
        if (expanded) next.add(relPath);
        else next.delete(relPath);
      }
    }
    return next;
  }, [
    expandedDirectories,
    fileTreeSearchQuery,
    isFileTreeSearchActive,
    searchExpansionOverrides,
    treeSearchResult.expandedDirectories,
  ]);

  useEffect(() => {
    if (!normalizedSearchInput) {
      startFileTreeTransition(() => setFileTreeSearchQuery(''));
      return;
    }
    const timer = window.setTimeout(() => {
      startFileTreeTransition(() => setFileTreeSearchQuery(normalizedSearchInput));
    }, FILE_TREE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [normalizedSearchInput]);

  const fileTypes = useMemo(() => summarizeFileTypes(s.files), [s.files]);
  const rankedTypes = useMemo(
    () => rankExtensionStats(fileTypes.extensions, statScope, statMetric),
    [fileTypes.extensions, statScope, statMetric],
  );
  const visibleTypeLimit = 6;
  const visibleTypes = showAllTypes ? rankedTypes : rankedTypes.slice(0, visibleTypeLimit);
  const hiddenTypes = showAllTypes ? [] : rankedTypes.slice(visibleTypeLimit);
  const hiddenTotals = aggregateStats(hiddenTypes);
  const hiddenValues = scopeTotals(hiddenTotals, statScope);
  const statTotal = statScope === 'included'
    ? (statMetric === 'files' ? fileTypes.includedFiles : fileTypes.includedRawLines)
    : (statMetric === 'files' ? fileTypes.files : fileTypes.rawLines);
  const cells = compositionCells(fileTypes.extensions, statScope, statMetric);

  const totalRawLines = fileTypes.includedRawLines;
  const estPages = Math.min(60, Math.ceil(totalRawLines * 0.82 / 50)); // 清洗后行数按 82% 粗估
  const updateFiles = (files: FileRow[], keptThirdPartyRiskFindingIds = s.keptThirdPartyRiskFindingIds) => {
    const knownPaths = new Set(files.map((file) => file.relPath));
    const preferred = s.sortMode === 'mtime' ? s.mtimeOrder : s.entryOrder;
    const order = completeFileOrder(s.sortMode === 'manual' ? s.order : preferred, preferred, knownPaths);
    s.set({ files, order, keptThirdPartyRiskFindingIds, processData: null });
  };

  const excludeRisk = (finding: ThirdPartyRiskFinding) => {
    const affected = new Set(finding.affected.relPaths);
    const changed = s.files.filter((file) => file.included && affected.has(file.relPath)).length;
    const next = excludeThirdPartyFinding(s.files, s.keptThirdPartyRiskFindingIds, finding);
    updateFiles(next.files, next.keptFindingIds);
    toast(`已按建议取消勾选 ${changed} 个相关文件`);
  };

  const keepRisk = (finding: ThirdPartyRiskFinding) => {
    const next = keepThirdPartyFinding(s.files, s.keptThirdPartyRiskFindingIds, finding);
    updateFiles(next.files, next.keptFindingIds);
    toast(`已确认纳入 ${finding.affected.fileCount} 个相关文件`);
  };

  const revealRisk = async (finding: ThirdPartyRiskFinding) => {
    if (!s.root) { toast('项目目录不可用，请重新导入项目'); return; }
    const relPath = finding.evidence[0]?.location.file
      ?? finding.affected.commonRoot
      ?? finding.affected.relPaths[0];
    if (!relPath) { toast('该提示没有可定位的证据'); return; }
    try {
      await window.cs.revealRiskEvidence(s.root, relPath);
    } catch (error) {
      toast('无法定位证据：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const toggleFile = (rel: string) => {
    const files = s.files.map((f) => (f.relPath === rel ? { ...f, included: !f.included } : f));
    updateFiles(files);
  };

  const toggleDirectory = (node: FileTreeDirectoryNode<FileRow>) => {
    updateFiles(setDirectoryIncluded(
      s.files,
      node.relPath,
      node.selectionState !== 'checked',
      s.pathSeparator,
    ));
  };

  const toggleExpanded = (relPath: string) => {
    if (isFileTreeSearchActive) {
      setSearchExpansionOverrides((current) => {
        const values = current.query === fileTreeSearchQuery
          ? new Map(current.values)
          : new Map<string, boolean>();
        values.set(relPath, !visibleExpandedDirectories.has(relPath));
        return { query: fileTreeSearchQuery, values };
      });
      return;
    }
    setExpandedDirectories((current) => {
      const next = new Set(current);
      if (next.has(relPath)) next.delete(relPath);
      else next.add(relPath);
      return next;
    });
  };

  const clearFileTreeSearch = () => {
    setFileTreeSearchInput('');
    setSearchExpansionOverrides({ query: '', values: new Map() });
    startFileTreeTransition(() => setFileTreeSearchQuery(''));
  };

  const setEveryFile = (includedState: boolean) => updateFiles(setAllIncluded(s.files, includedState));
  const invertEveryFile = () => updateFiles(invertAllIncluded(s.files));

  const toggleExtension = (stat: ExtensionStat) => {
    updateFiles(setExtensionIncluded(s.files, stat.extension, !stat.fullyIncluded));
  };

  const keepOnlyExtension = (stat: ExtensionStat) => {
    updateFiles(includeOnlyExtension(s.files, stat.extension));
  };

  const setSortMode = (mode: 'entry' | 'mtime' | 'manual') => {
    if (mode === 'manual') { s.set({ sortMode: mode }); return; }
    const base = mode === 'entry' ? s.entryOrder : s.mtimeOrder;
    s.set({ sortMode: mode, order: base.filter((r) => byRel.has(r)), processData: null });
  };

  const orderRows = dragOrder
    ? dragOrder.map((relPath) => byRel.get(relPath)).filter((f): f is FileRow => !!f)
    : included;

  const commitIncludedOrder = (paths: string[]) => {
    if (paths.every((relPath, i) => relPath === included[i]?.relPath)) return;
    s.set({ order: reorderIncludedPaths(s.order, paths), sortMode: 'manual', processData: null });
  };

  const moveIncluded = (from: number, to: number) => {
    commitIncludedOrder(moveOrderItem(included.map((f) => f.relPath), from, to));
  };

  const stopAutoScroll = () => {
    cancelAnimationFrame(autoScrollRef.current.frame);
    autoScrollRef.current = { speed: 0, frame: 0 };
  };

  useEffect(() => stopAutoScroll, []);

  const runAutoScroll = () => {
    const list = orderListRef.current;
    const { speed } = autoScrollRef.current;
    if (!list || speed === 0) { autoScrollRef.current.frame = 0; return; }
    list.scrollTop += speed;
    autoScrollRef.current.frame = requestAnimationFrame(runAutoScroll);
  };

  const onRowDragStart = (relPath: string) => (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', relPath);
    droppedRef.current = false;
    setDragOrder(included.map((f) => f.relPath));
    setDragPath(relPath);
  };

  const onRowDragOver = (i: number) => (e: React.DragEvent) => {
    if (!dragOrder || !dragPath) return;
    const from = dragOrder.indexOf(dragPath);
    if (from !== i) setDragOrder(moveOrderItem(dragOrder, from, i));
  };

  const onListDragOver = (e: React.DragEvent) => {
    const list = orderListRef.current;
    if (!dragPath || !list) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const rect = list.getBoundingClientRect();
    const intoTop = rect.top + ORDER_AUTOSCROLL_EDGE_PX - e.clientY;
    const intoBottom = e.clientY - (rect.bottom - ORDER_AUTOSCROLL_EDGE_PX);
    const depth = intoTop > 0 ? -intoTop : intoBottom > 0 ? intoBottom : 0;
    autoScrollRef.current.speed = Math.round((depth / ORDER_AUTOSCROLL_EDGE_PX) * ORDER_AUTOSCROLL_MAX_SPEED);
    if (autoScrollRef.current.speed !== 0 && autoScrollRef.current.frame === 0) {
      autoScrollRef.current.frame = requestAnimationFrame(runAutoScroll);
    }
  };

  const onListDragLeave = (e: React.DragEvent) => {
    if (!orderListRef.current?.contains(e.relatedTarget as Node | null)) autoScrollRef.current.speed = 0;
  };

  const onListDrop = (e: React.DragEvent) => {
    if (!dragPath) return;
    e.preventDefault();
    droppedRef.current = true;
  };

  const onRowDragEnd = () => {
    stopAutoScroll();
    if (droppedRef.current && dragOrder) commitIncludedOrder(dragOrder);
    droppedRef.current = false;
    setDragOrder(null);
    setDragPath(null);
  };

  const ring = 2 * Math.PI * 26;
  const pageOk = estPages >= 55;

  return (
    <div className="step2-files">
      {/* 文件树 */}
      <aside className="file-tree-panel">
        <div className="file-tree-toolbar">
          <div className="file-tree-toolbar__heading">
            <strong>项目文件</strong>
            <span title={`已纳入 ${included.length}，共 ${s.files.length} 个文件`}>{included.length} / {s.files.length}</span>
          </div>
          <div className="file-tree-toolbar__actions" aria-label="全局文件选择">
            <button type="button" onClick={() => setEveryFile(true)}>全选</button>
            <button type="button" onClick={() => setEveryFile(false)}>清空</button>
            <button type="button" onClick={invertEveryFile} title="反选当前项目的全部扫描文件">反选</button>
          </div>
          <div className="file-tree-search">
            <span className="file-tree-search__icon" aria-hidden="true">⌕</span>
            <input type="search" value={fileTreeSearchInput} placeholder="搜索目录、文件或相对路径"
              aria-label="搜索项目文件" autoComplete="off" spellCheck={false}
              onChange={(event) => setFileTreeSearchInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !fileTreeSearchInput) return;
                event.preventDefault();
                clearFileTreeSearch();
              }} />
            {fileTreeSearchInput && (
              <button type="button" aria-label="清空项目文件搜索" title="清空搜索（Esc）"
                onClick={clearFileTreeSearch}>×</button>
            )}
          </div>
          <div className="file-tree-search__status" role="status" aria-live="polite">
            {isFileTreeSearchWaiting || isFilteringFileTree
              ? '正在筛选…'
              : isFileTreeSearchActive
                ? `匹配 ${treeSearchResult.matchedNodes} 项 · 显示 ${treeSearchResult.visibleFiles} 个文件`
                : '支持目录、文件名和相对路径'}
          </div>
        </div>
        <div className="file-tree-scroll" aria-label="项目文件树">
          {isFileTreeSearchActive && treeSearchResult.tree.children.length === 0 ? (
            <div className="file-tree-empty">
              <strong>无匹配结果</strong>
              <span>换个关键词，或按 Esc 清空搜索</span>
            </div>
          ) : treeSearchResult.tree.children.map((node) => (
            <FileTreeNode key={node.key} node={node} depth={0}
              expandedDirectories={visibleExpandedDirectories} onToggleExpanded={toggleExpanded}
              onToggleDirectory={toggleDirectory} onToggleFile={toggleFile} />
          ))}
        </div>
      </aside>

      {/* 有序列表 */}
      <div className="step2-order-panel">
        <div className="step2-order-header">
          <div className="step2-order-header__title" title="已纳入文件顺序 · 拖拽调整，或悬停某行后移到首位/末位">
            已纳入文件顺序 <span>· 拖拽或悬停置顶</span>
          </div>
          <div className="step2-segmented" aria-label="文件排序方式">
            {([['entry', '入口优先', '入口优先（推荐）'], ['mtime', '修改时间', '按修改时间排序'], ['manual', '手动', '手动排序']] as const).map(([id, label, title]) => {
              const on = s.sortMode === id;
              return (
                <button key={id} onClick={() => setSortMode(id)} title={title} className={on ? 'is-active' : undefined}>{label}</button>
              );
            })}
          </div>
        </div>
        <div className="step2-order-list" ref={orderListRef}
          onDragOver={onListDragOver} onDragLeave={onListDragLeave} onDrop={onListDrop}>
          {orderRows.map((f, i) => {
            const dragging = dragPath === f.relPath;
            const dir = f.relPath.slice(0, f.relPath.length - f.name.length).replace(/[\\/]$/, '');
            return (
              <div key={f.relPath} draggable className="step2-order-row" title={f.relPath}
                onDragStart={onRowDragStart(f.relPath)} onDragOver={onRowDragOver(i)} onDragEnd={onRowDragEnd}
                style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', background: 'var(--panel)', border: `1px solid ${dragging ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 9, cursor: 'grab', boxShadow: 'var(--shadow)', opacity: dragging ? 0.55 : 1 }}>
                <svg width="10" height="14" viewBox="0 0 10 14" style={{ flex: 'none', color: 'var(--text3)' }}>{[3, 7, 11].map((y) => [3, 7].map((x) => <circle key={`${x}${y}`} cx={x} cy={y} r="1.2" fill="currentColor" />))}</svg>
                <span style={{ width: 20, fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)', textAlign: 'right' }}>{i + 1}</span>
                <span className="step2-order-row__path">
                  <span className="step2-order-row__name">{f.name}</span>
                  {dir && <span className="step2-order-row__dir">{dir}</span>}
                </span>
                {i === 0 && <span className="step2-order-row__badge" style={{ fontSize: 11, color: 'var(--accent)', background: 'var(--accent-soft)', border: '1px solid var(--accent-line)', padding: '1px 7px', borderRadius: 5, fontWeight: 500 }}>📌 首页起点</span>}
                {i === orderRows.length - 1 && <span className="step2-order-row__badge" style={{ fontSize: 11, color: 'var(--green)', background: 'var(--green-soft)', padding: '1px 7px', borderRadius: 5, fontWeight: 500 }}>🏁 末页终点</span>}
                {!dragOrder && orderRows.length > 1 && (
                  <span className="step2-order-row__actions">
                    <button type="button" className="step2-order-row__action" disabled={i === 0}
                      title="移到首位（首页起点）" aria-label={`把 ${f.relPath} 移到首位`} onClick={() => moveIncluded(i, 0)}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1.5h8M6 10.5V4M3.2 6.8 6 4l2.8 2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                    <button type="button" className="step2-order-row__action" disabled={i === orderRows.length - 1}
                      title="移到末位（末页终点）" aria-label={`把 ${f.relPath} 移到末位`} onClick={() => moveIncluded(i, orderRows.length - 1)}>
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 10.5h8M6 1.5V8M3.2 5.2 6 8l2.8-2.8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                    </button>
                  </span>
                )}
                <span className="step2-order-row__lines" style={{ fontSize: 11, color: 'var(--text3)', fontFamily: 'var(--mono)' }}>{f.rawLines} 行</span>
              </div>
            );
          })}
        </div>
      </div>

      {/* 统计 */}
      <aside className="step2-stats-panel">
        <div className="step2-stats-scroll">
          <div className="step2-stats-panel__title">统计</div>
          <ScanIssueReport issues={s.scanIssues} summary={s.scanSummary} appliedRules={s.appliedScanExcludeRules} />
          {s.thirdPartyRiskReport && (
            <ThirdPartyClueSummaryButton report={s.thirdPartyRiskReport} files={s.files}
              keptFindingIds={s.keptThirdPartyRiskFindingIds} onClick={() => setThirdPartyDialogOpen(true)} />
          )}
          <div className="step2-stat-grid">
            <StatCard label="总文件" value={String(s.files.length)} />
            <StatCard label="已纳入" value={String(included.length)} accent />
          </div>
          <StatCard label="已纳入原始行数" value={totalRawLines.toLocaleString()} wide />
          <div className="step2-page-estimate">
          <svg width="62" height="62" viewBox="0 0 62 62">
            <circle cx="31" cy="31" r="26" fill="none" stroke="var(--border)" strokeWidth="6" />
            <circle cx="31" cy="31" r="26" fill="none" stroke={pageOk ? 'var(--green)' : 'var(--orange)'} strokeWidth="6" strokeLinecap="round"
              strokeDasharray={`${ring * Math.min(1, estPages / 60)} ${ring}`} transform="rotate(-90 31 31)" />
            <text x="31" y="29" textAnchor="middle" fontSize="14" fontWeight="600" fill="var(--text)" fontFamily="var(--mono)">{estPages}</text>
            <text x="31" y="42" textAnchor="middle" fontSize="11" fill="var(--text3)">页</text>
          </svg>
          <div className="step2-page-estimate__copy">
            <div style={{ fontSize: 11, color: 'var(--text3)' }}>预估页数</div>
            <div style={{ fontSize: 12, fontWeight: 600, color: pageOk ? 'var(--green)' : 'var(--orange)', marginTop: 2 }}>
              {estPages >= 60 ? '满足 60 页 ✓' : `不足 60 页，将全量提交`}
            </div>
          </div>
          </div>
          <div className="step2-type-card">
          <div className="step2-type-card__heading">
            <div className="step2-type-card__heading-copy">
              <div style={{ fontSize: 11.5, fontWeight: 600 }}>文件类型构成</div>
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>勾选参与清洗与导出的后缀</div>
            </div>
            <div className="step2-scope-switch" aria-label="文件类型统计范围">
              {([['all', '全部'], ['included', '已纳入']] as const).map(([value, label]) => (
                <button key={value} onClick={() => setStatScope(value)}
                  className={statScope === value ? 'is-active' : undefined}>{label}</button>
              ))}
            </div>
          </div>

          <div className="step2-type-toolbar">
            <div className="step2-metric-switch">
              {([['rawLines', '代码行'], ['files', '文件数']] as const).map(([value, label]) => (
                <button key={value} onClick={() => setStatMetric(value)}
                  className={statMetric === value ? 'is-active' : undefined}>{label}</button>
              ))}
            </div>
            <span className="step2-type-toolbar__total" title={`${statTotal.toLocaleString()}${statMetric === 'rawLines' ? ' 行' : ' 个'}`}>
              {statTotal.toLocaleString()}{statMetric === 'rawLines' ? ' 行' : ' 个'}
            </span>
          </div>

          <div aria-label="文件类型占比" style={{ display: 'flex', gap: 2, padding: 3, height: 24, marginTop: 8, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--panel)' }}>
            {cells.length === 0
              ? <div style={{ flex: 1, borderRadius: 3, background: 'var(--border2)' }} />
              : cells.map((key, index) => {
                  const stat = fileTypes.extensions.find((item) => item.key === key);
                  const [color] = langStyle(stat?.language ?? 'OTHER');
                  return <span key={`${key}-${index}`} title={stat?.label} style={{ flex: 1, minWidth: 2, borderRadius: 2, background: color }} />;
                })}
          </div>

          <div className="step2-type-list">
            {visibleTypes.map((stat) => {
              const [color, soft] = langStyle(stat.language);
              const values = scopeTotals(stat, statScope);
              const percentage = statTotal > 0 ? statValue(stat, statScope, statMetric) / statTotal : 0;
              return (
                <div key={stat.key} className="file-type-row" style={{ opacity: statScope === 'included' && stat.includedFiles === 0 ? 0.5 : 1 }}>
                  <button onClick={() => toggleExtension(stat)} aria-label={`${stat.fullyIncluded ? '取消' : '选择'} ${stat.label}`} aria-pressed={stat.fullyIncluded}
                    style={{ width: 15, height: 15, flex: 'none', padding: 0, border: `1.5px solid ${stat.includedFiles > 0 ? color : 'var(--border)'}`, borderRadius: 4, background: stat.includedFiles > 0 ? color : 'var(--panel)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                    {stat.fullyIncluded ? '✓' : stat.partiallyIncluded ? '−' : ''}
                  </button>
                  <button onClick={() => toggleExtension(stat)} className="file-type-row__main" title={`${stat.label} · ${values.files} 文件 · ${values.rawLines.toLocaleString()} 行 · ${formatBytes(values.bytes)}`}>
                    <span className="file-type-row__identity">
                      <span className="file-type-row__label">{stat.label}</span>
                      <span className="file-type-row__language" style={{ color, background: soft }}>{stat.language}</span>
                    </span>
                    <span className="file-type-row__details">
                      {values.files} 文件 · {values.rawLines.toLocaleString()} 行 · {formatBytes(values.bytes)}
                    </span>
                  </button>
                  <div className="file-type-row__aside">
                    <div style={{ fontSize: 11, fontFamily: 'var(--mono)', fontWeight: 600, color }}>{(percentage * 100).toFixed(percentage > 0 && percentage < 0.01 ? 1 : 0)}%</div>
                    <button onClick={() => keepOnlyExtension(stat)} title={`只导出 ${stat.label} 文件`}
                      style={{ border: 0, padding: 0, marginTop: 2, background: 'transparent', color: 'var(--text3)', fontSize: 11, cursor: 'pointer' }}>仅此类</button>
                  </div>
                </div>
              );
            })}
            {hiddenTypes.length > 0 && (
              <button onClick={() => setShowAllTypes(true)} className="step2-type-list__more"
                title={`其余 ${hiddenTypes.length} 类 · ${hiddenValues.files} 文件 · ${hiddenValues.rawLines.toLocaleString()} 行`}>
                <span>其余 {hiddenTypes.length} 类 · {hiddenValues.files} 文件 · {hiddenValues.rawLines.toLocaleString()} 行</span>
                <strong>展开</strong>
              </button>
            )}
            {showAllTypes && rankedTypes.length > visibleTypeLimit && (
              <button onClick={() => setShowAllTypes(false)} className="step2-type-list__collapse">收起到 Top {visibleTypeLimit}</button>
            )}
          </div>

          </div>
        </div>
        <div className="step2-stats-footer">
          <button className="btn-primary" disabled={included.length === 0}
            onClick={() => s.set({ step: 3, maxUnlockedStep: unlockStep(s.maxUnlockedStep, 3) })}>下一步：清洗与排版</button>
          {included.length === 0 && <div className="step2-stats-footer__hint">至少选择一个文件</div>}
        </div>
      </aside>
      {s.thirdPartyRiskReport && (
        <ThirdPartyRiskDialog open={thirdPartyDialogOpen} onClose={() => setThirdPartyDialogOpen(false)}
          report={s.thirdPartyRiskReport} files={s.files} keptFindingIds={s.keptThirdPartyRiskFindingIds}
          onExclude={excludeRisk} onKeep={keepRisk} onReveal={(finding) => { void revealRisk(finding); }} />
      )}
    </div>
  );
}

function StatCard({ label, value, accent, wide }: { label: string; value: string; accent?: boolean; wide?: boolean }) {
  return (
    <div className="step2-stat-card" style={{ gridColumn: wide ? '1 / -1' : undefined }}>
      <div style={{ fontSize: 11, color: 'var(--text3)' }}>{label}</div>
      <div title={value} style={{ fontSize: 19, fontWeight: 600, fontFamily: 'var(--mono)', marginTop: 2, color: accent ? 'var(--accent)' : 'var(--text)' }}>{value}</div>
    </div>
  );
}
