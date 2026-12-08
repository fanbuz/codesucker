import { useEffect, useState } from 'react';
import { effectiveFoundedDate } from '@codesucker/core/project-config';
import {
  cleanOptions, createJobId, isCancellation, orderedIncluded, refreshRecent, runProcess, toast, useStore,
} from '../store';
import { settleExportState } from '../export-state';
import { thirdPartyStatusCounts } from '../third-party-risk-state';

export default function Step5Export() {
  const s = useStore();
  const p = s.processData;
  const [expanded, setExpanded] = useState<number | null>(null);

  useEffect(() => { runProcess(); }, [s.swName, s.owner, s.foundedDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const audit = p?.audit ?? [];
  const passN = audit.filter((a) => a.status === 'pass').length;
  const warnN = audit.filter((a) => a.status === 'warn').length;
  const failN = audit.filter((a) => a.status === 'fail').length;
  const hasRisk = failN > 0;
  const thirdPartyCounts = s.thirdPartyRiskReport
    ? thirdPartyStatusCounts(s.thirdPartyRiskReport, s.files, s.keptThirdPartyRiskFindingIds)
    : { excluded: 0, 'partially-excluded': 0, 'kept-by-user': 0, pending: 0 };
  const unresolvedThirdParty = thirdPartyCounts.pending + thirdPartyCounts['partially-excluded'];
  const thirdPartyAnalysisIncomplete = (s.thirdPartyRiskReport?.diagnostics.length ?? 0) > 0;
  const hasExportableContent = !!p && p.selection.pages.length > 0 && p.selection.pickedLines > 0;

  const doExport = async () => {
    if (s.exporting || !s.root || !s.scanSessionId) return;
    if (!hasExportableContent) { toast('没有可导出的代码内容，请调整文件选择或清洗规则'); return; }
    if (!s.swName.trim()) { toast('请先在「清洗与排版」填写软件全称+版本号'); s.set({ step: 3 }); return; }
    if (!s.fmtDocx && !s.fmtTxt) { toast('请至少选择一种输出格式'); return; }
    const jobId = createJobId('export');
    const scanSessionId = s.scanSessionId;
    // export 会在主进程重新处理一次；若进入本页时的校验仍未结束，
    // 新 job 会替代它，因此同步清理旧 processing 状态。
    s.set({ exporting: true, processing: false, activeJobId: jobId, jobProgress: null });
    try {
      const r = await window.cs.export({
        root: s.root,
        scanSessionId,
        orderedRelPaths: orderedIncluded(s).map((f) => f.relPath),
        title: s.swName,
        owner: s.owner || undefined,
        foundedDate: effectiveFoundedDate(s.foundedDate),
        clean: cleanOptions(s.clean),
        outDir: s.outDir || `${s.root}/软著申报`,
        formats: { docx: s.fmtDocx, txt: s.fmtTxt },
        ...(s.thirdPartyRiskReport ? {
          thirdPartyRisk: {
            rulesVersion: s.thirdPartyRiskReport.rulesVersion,
            keptFindingIds: s.keptThirdPartyRiskFindingIds,
          },
        } : {}),
      }, jobId);
      const result = r as NonNullable<typeof s.exportResult>;
      const current = useStore.getState();
      if (current.activeJobId !== jobId || result.scanSessionId !== scanSessionId) {
        current.set(settleExportState(current.activeJobId, jobId));
        return;
      }
      current.set({ exporting: false, exportResult: result, activeJobId: null, jobProgress: null });
      await refreshRecent();
    } catch (e) {
      const current = useStore.getState();
      current.set(settleExportState(current.activeJobId, jobId));
      if (!isCancellation(e)) toast('导出失败：' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const cancelExport = async () => {
    const jobId = s.activeJobId;
    if (!jobId) return;
    await window.cs.cancel(jobId);
    if (useStore.getState().activeJobId === jobId) {
      // TXT 写盘本身不可中断。保留 exporting/activeJobId，直到原 export Promise
      // 真正结束并进入 catch，避免这段窗口期内启动扫描使旧文件覆盖新会话结果。
      s.set({ jobProgress: null });
    }
  };

  const iconFor = (st: string): [string, string, string] =>
    st === 'pass' ? ['var(--green-soft)', 'var(--green)', '✓'] : st === 'warn' ? ['var(--orange-soft)', 'var(--orange)', '!'] : ['var(--red-soft)', 'var(--red)', '✕'];

  const revealFile = async (relPath: string) => {
    if (!s.root) { toast('项目目录不可用，请重新导入项目'); return; }
    try {
      await window.cs.revealProjectFile(s.root, relPath);
    } catch (error) {
      toast('无法定位文件：' + (error instanceof Error ? error.message : String(error)));
    }
  };

  const locationText = (location: { file: string; line?: number }) =>
    `${location.file}${location.line ? `:${location.line}` : ''}`;

  const r = s.exportResult;
  const exportProgress = s.jobProgress?.jobKind === 'export' ? s.jobProgress : null;
  const exportLabel = exportProgress?.stage === 'cleaning' && exportProgress.total > 0
    ? `正在清洗 ${exportProgress.completed}/${exportProgress.total}`
    : exportProgress?.stage === 'selecting'
      ? '正在分页'
      : exportProgress?.stage === 'auditing'
        ? '正在校验'
        : exportProgress?.stage === 'rendering'
          ? `正在生成 ${exportProgress.completed}/${exportProgress.total}`
          : '正在准备';

  return (
    <div style={{ flex: 1, display: 'flex', minHeight: 0, animation: 'cs-fade .18s ease-out' }}>
      <div style={{ flex: 1, minWidth: 0, overflow: 'auto', padding: '22px 26px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 16px', borderRadius: 11, background: hasRisk ? 'var(--red-soft)' : 'var(--green-soft)', border: `1px solid color-mix(in srgb, ${hasRisk ? 'var(--red)' : 'var(--green)'} 30%, transparent)`, marginBottom: 14 }}>
          <span style={{ fontSize: 17 }}>{hasRisk ? '⛔' : '✅'}</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13.5, fontWeight: 600 }}>{passN} 项通过 · {warnN} 项警告 · {failN} 项退回风险</div>
            <div style={{ fontSize: 11.5, color: 'var(--text2)', marginTop: 1 }}>
              {hasRisk
                ? '存在退回风险，导出前建议全部处理'
                : unresolvedThirdParty > 0 || thirdPartyAnalysisIncomplete
                  ? '软著格式校验未发现退回风险；仍有第三方代码线索建议核验'
                  : '软著格式校验未发现退回风险，可以生成申报文档'}
            </div>
          </div>
          {s.processing && <span style={{ fontSize: 11.5, color: 'var(--text3)' }}>正在重新校验…</span>}
        </div>
        {s.thirdPartyRiskReport && (
          <section className={`step5-third-party-summary${unresolvedThirdParty > 0 || thirdPartyAnalysisIncomplete ? ' has-unresolved' : ''}`}
            aria-label="第三方代码线索摘要">
            <div className="step5-third-party-summary__icon">{unresolvedThirdParty > 0 || thirdPartyAnalysisIncomplete ? '⚑' : '✓'}</div>
            <div className="step5-third-party-summary__copy">
              <strong>第三方代码线索</strong>
              <span>
                {thirdPartyCounts.excluded} 项已排除 · {thirdPartyCounts['kept-by-user']} 项已确认纳入 · {' '}
                {thirdPartyCounts['partially-excluded']} 项部分排除 · {thirdPartyCounts.pending} 项待处理
              </span>
              <small>此项独立于软著合规审计，仅作本地辅助判断，不会阻止导出。</small>
            </div>
            <button type="button" className="btn-ghost" onClick={() => s.set({ step: 2 })}>返回文件筛选</button>
          </section>
        )}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {audit.map((a, i) => {
            const [bg, fg, icon] = iconFor(a.status);
            const expandable = !!a.evidence?.length;
            return (
              <div className="step5-audit-card" key={i} style={{ animationDelay: `${i * 70}ms` }}>
                <div className="step5-audit-summary">
                  <div style={{ width: 24, height: 24, flex: 'none', borderRadius: '50%', background: bg, color: fg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>{icon}</div>
                  <div className="step5-audit-copy">
                    <div className="step5-audit-name">{a.name}</div>
                    <div className="step5-audit-detail">
                      {a.location && <><button className="step5-file-link" type="button"
                        title={`在文件管理器中定位 ${locationText(a.location)}`}
                        aria-label={`在文件管理器中定位 ${locationText(a.location)}`}
                        onClick={(event) => { event.stopPropagation(); void revealFile(a.location!.file); }}>
                        {locationText(a.location)}
                      </button><span> · </span></>}
                      <span>{a.detail}</span>
                    </div>
                  </div>
                  {expandable && (
                    <button type="button" className="step5-audit-toggle"
                      aria-expanded={expanded === i} aria-controls={`step5-evidence-${i}`}
                      onClick={() => setExpanded(expanded === i ? null : i)}>
                      {expanded === i ? '收起 ▲' : '展开定位 ▼'}
                    </button>
                  )}
                </div>
                {expanded === i && a.evidence && (
                  <div id={`step5-evidence-${i}`} className="step5-evidence-panel">
                    <div className="step5-evidence-list">
                      {a.evidence.map((evidence, j) => (
                        <div className="step5-evidence-row" key={`${evidence.location.file}:${evidence.location.line ?? ''}:${j}`}>
                          <button className="step5-file-link" type="button"
                            title={`在文件管理器中定位 ${locationText(evidence.location)}`}
                            aria-label={`在文件管理器中定位 ${locationText(evidence.location)}`}
                            onClick={() => { void revealFile(evidence.location.file); }}>
                            {locationText(evidence.location)}
                          </button>
                          <span> · {evidence.detail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 导出面板 */}
      <div style={{ width: 284, flex: 'none', borderLeft: '1px solid var(--border2)', background: 'var(--panel)', padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text2)' }}>导出</div>
        <div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginBottom: 7 }}>输出格式</div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', marginBottom: 6, background: 'var(--panel2)' }}>
            <input type="checkbox" checked={s.fmtDocx} onChange={() => s.set({ fmtDocx: !s.fmtDocx })} style={{ accentColor: 'var(--accent)', margin: 0 }} />
            <span style={{ fontSize: 12.5, fontWeight: 500 }}>Word 文档（.docx）</span>
            <span style={{ fontSize: 11, color: 'var(--accent)', background: 'var(--accent-soft)', padding: '1px 6px', borderRadius: 4, marginLeft: 'auto' }}>推荐</span>
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '9px 11px', border: '1px solid var(--border)', borderRadius: 8, cursor: 'pointer', background: 'var(--panel2)' }}>
            <input type="checkbox" checked={s.fmtTxt} onChange={() => s.set({ fmtTxt: !s.fmtTxt })} style={{ accentColor: 'var(--accent)', margin: 0 }} />
            <span style={{ fontSize: 12.5, fontWeight: 500 }}>纯文本（.txt）</span>
          </label>
        </div>
        <div>
          <div style={{ fontSize: 11.5, color: 'var(--text3)', marginBottom: 7 }}>输出路径</div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, height: 34, border: '1px solid var(--border)', borderRadius: 8, padding: '0 10px', background: 'var(--panel2)', fontFamily: 'var(--mono)', fontSize: 11, color: 'var(--text2)' }}>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.outDir || `${s.root ?? ''}/软著申报`}</span>
            <span style={{ color: 'var(--accent)', cursor: 'pointer', fontSize: 11, flex: 'none' }}
              onClick={async () => { const d = await window.cs.pickOutDir(); if (d) s.set({ outDir: d }); }}>更改</span>
          </div>
        </div>
        <div className="step5-third-party-output-note">
          <strong>随附线索摘要</strong>
          <span>每次导出都会生成“第三方代码风险摘要_软件名.json”，仅含相对路径与结构化证据。</span>
        </div>
        <div style={{ flex: 1 }} />
        {hasRisk && (
          <div style={{ display: 'flex', gap: 7, padding: '9px 11px', borderRadius: 8, background: 'var(--red-soft)', fontSize: 11.5, color: 'var(--red)', lineHeight: 1.5 }}>
            <span>⚠</span><span>存在 {failN} 项退回风险，建议先处理再导出</span>
          </div>
        )}
        <button className="btn-primary" onClick={s.exporting ? cancelExport : doExport}
          disabled={!s.exporting && !hasExportableContent}
          style={{ height: 44, borderRadius: 10, fontSize: 14, fontWeight: 600, boxShadow: '0 4px 14px color-mix(in srgb, var(--accent) 35%, transparent)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 9, opacity: s.exporting ? 0.85 : hasExportableContent ? 1 : 0.5, cursor: !s.exporting && !hasExportableContent ? 'not-allowed' : undefined }}>
          {s.exporting && <svg width="15" height="15" viewBox="0 0 30 30" style={{ animation: 'cs-spin .8s linear infinite' }}><circle cx="15" cy="15" r="12" fill="none" stroke="rgba(255,255,255,.3)" strokeWidth="4" /><path d="M15 3a12 12 0 0 1 12 12" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" /></svg>}
          {s.exporting ? `${exportLabel} · 点击取消` : '生成申报文档'}
        </button>
      </div>

      {/* 导出成功弹窗 */}
      {r && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(10,10,16,.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 50, backdropFilter: 'blur(2px)' }}>
          <div style={{ width: 400, background: 'var(--panel)', borderRadius: 16, boxShadow: '0 24px 64px rgba(0,0,0,.35)', padding: 28, textAlign: 'center', animation: 'cs-pop .18s ease-out' }}>
            <div style={{ width: 52, height: 52, borderRadius: '50%', background: 'var(--green-soft)', color: 'var(--green)', fontSize: 24, display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px', animation: 'cs-check .45s cubic-bezier(.34,1.56,.64,1) both .1s' }}>✓</div>
            <div style={{ fontSize: 16, fontWeight: 600 }}>已生成申报文档</div>
            <div style={{ fontSize: 12.5, color: 'var(--text2)', marginTop: 8, fontFamily: 'var(--mono)', wordBreak: 'break-all', lineHeight: 1.6, background: 'var(--panel2)', border: '1px solid var(--border2)', borderRadius: 8, padding: '9px 12px' }}>
              {(r.docx ?? r.txt ?? '').split('/').pop()}<br />
              <span style={{ color: 'var(--text3)' }}>{r.pages} 页 · {r.lines.toLocaleString()} 行{r.size > 0 && ` · ${Math.round(r.size / 1024)} KB`}</span>
              <br /><span style={{ color: 'var(--text3)', fontSize: 11 }}>CodeSucker {r.appVersion} · 规则 {r.rulesVersion}</span>
              {r.thirdPartyRiskSummary && <><br /><span style={{ color: 'var(--text3)', fontSize: 11 }}>
                附：{r.thirdPartyRiskSummary.split(/[\\/]/).pop()}
              </span></>}
              {r.errors.length > 0 && <><br /><span style={{ color: 'var(--orange)', fontSize: 11 }}>已跳过 {r.errors.length} 个处理失败文件</span></>}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 18 }}>
              <button className="btn-primary" style={{ flex: 1, height: 38, fontSize: 13 }}
                onClick={async () => {
                  try {
                    await window.cs.revealLatestExport();
                    s.set({ exportResult: null });
                  } catch (error) {
                    toast('无法定位导出文件：' + (error instanceof Error ? error.message : String(error)));
                  }
                }}>打开所在文件夹</button>
              <button className="btn-ghost" style={{ flex: 1, height: 38, fontSize: 13, borderRadius: 9, color: 'var(--text)' }}
                onClick={() => s.set({ exportResult: null })}>再次生成</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
