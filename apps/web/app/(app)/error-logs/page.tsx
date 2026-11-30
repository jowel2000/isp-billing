'use client';

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { PaginationBar, type PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import type { ApiErrorLog } from '@/lib/live-api';
import {
  formatDateTime,
  getErrorLogs,
  getErrorLogStats,
  resolveErrorLog,
} from '@/lib/live-api';

function buildMarkdown(log: ApiErrorLog) {
  return [
    '# ISP Billing Error Report',
    '',
    `- **ID:** ${log.id}`,
    `- **Source:** ${log.source}`,
    `- **Severity:** ${log.severity}`,
    `- **Title:** ${log.errorTitle}`,
    `- **Route/Endpoint:** ${log.httpMethod ?? ''} ${log.routeOrEndpoint ?? ''}`.trim(),
    `- **Created:** ${log.createdAt}`,
    `- **Resolved:** ${log.isResolved ? 'yes' : 'no'}`,
    '',
    '## Message',
    '```text',
    log.message,
    '```',
    '',
    '## User Context',
    '```json',
    log.userContext ?? 'null',
    '```',
    '',
    '## Request Payload (sanitized)',
    '```json',
    log.requestPayload ?? 'null',
    '```',
    '',
    '## Stack Trace',
    '```text',
    log.stackTrace ?? 'No stack trace',
    '```',
  ].join('\n');
}

export default function ErrorLogsPage() {
  const { user } = useLiveAuth();
  const isSuperAdmin = user?.role === 'super_admin';
  const [rows, setRows] = useState<ApiErrorLog[]>([]);
  const [stats, setStats] = useState({ total: 0, unresolved: 0, frontend: 0, backend: 0 });
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(50);
  const [source, setSource] = useState('');
  const [severity, setSeverity] = useState('');
  const [resolved, setResolved] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<ApiErrorLog | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebounced(search.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3000);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      if (limit === 'all') {
        const collected: ApiErrorLog[] = [];
        let current = 1;
        let pages = 1;
        do {
          const result = await getErrorLogs({
            source: source || undefined,
            severity: severity || undefined,
            resolved: resolved || undefined,
            search: debounced || undefined,
            page: current,
            limit: 500,
          });
          collected.push(...result.data);
          pages = Math.max(1, result.totalPages);
          if (current === 1) setTotal(result.total);
          current += 1;
        } while (current <= pages);
        setRows(collected);
        setTotalPages(1);
      } else {
        const result = await getErrorLogs({
          source: source || undefined,
          severity: severity || undefined,
          resolved: resolved || undefined,
          search: debounced || undefined,
          page,
          limit: Number(limit),
        });
        setRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      }
      getErrorLogStats().then(setStats).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error logs load failed');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin, source, severity, resolved, debounced, page, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleResolved(log: ApiErrorLog) {
    try {
      const updated = await resolveErrorLog(log.id, !log.isResolved);
      setDetail(updated);
      setRows((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setToast(updated.isResolved ? 'Resolved' : 'Reopened');
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Update failed');
    }
  }

  async function copyForAi(log: ApiErrorLog) {
    try {
      await navigator.clipboard.writeText(buildMarkdown(log));
      setToast('Copied for AI');
    } catch {
      setToast('Copy failed');
    }
  }

  if (!user || !isSuperAdmin) {
    return <div className="demo-note"><strong>Permission নেই:</strong> Error Logs শুধু Super Admin দেখতে পারবে।</div>;
  }

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>System Error Logs</h2>
          <p className="demo-page-sub">Frontend, backend ও background automation errors</p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={load}>
            <Icon name="trend-up" size={15} /> রিফ্রেশ
          </button>
        </div>
      </div>

      <section className="demo-stat-grid">
        {[
          ['Total', stats.total],
          ['Unresolved', stats.unresolved],
          ['Frontend', stats.frontend],
          ['Backend', stats.backend],
        ].map(([label, value]) => (
          <article className="demo-stat-card" key={String(label)}>
            <p className="demo-stat-label">{label}</p>
            <p className="demo-stat-value">{value}</p>
          </article>
        ))}
      </section>

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar">
            <div className="demo-search-input">
              <Icon name="search" size={15} />
              <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Message, route বা user search…" />
            </div>
            <select className="demo-select" value={source} onChange={(event) => { setSource(event.target.value); setPage(1); }}>
              <option value="">All source</option><option value="frontend">Frontend</option><option value="backend">Backend</option>
            </select>
            <select className="demo-select" value={severity} onChange={(event) => { setSeverity(event.target.value); setPage(1); }}>
              <option value="">All severity</option><option value="info">Info</option><option value="warning">Warning</option><option value="error">Error</option><option value="critical">Critical</option>
            </select>
            <select className="demo-select" value={resolved} onChange={(event) => { setResolved(event.target.value); setPage(1); }}>
              <option value="">All status</option><option value="false">Unresolved</option><option value="true">Resolved</option>
            </select>
          </div>
        </div>

        {loading ? <div className="live-loading"><div className="live-spinner" /> Loading…</div> :
          error ? <div className="live-error">{error}</div> :
          rows.length === 0 ? <div className="live-empty">কোনো error log নেই।</div> : (
            <>
              <div className="demo-table-wrap">
                <table className="demo-table">
                  <thead><tr><th>Time</th><th>Source</th><th>Severity</th><th>Error</th><th>Route</th><th>Status</th><th>Action</th></tr></thead>
                  <tbody>
                    {rows.map((log) => (
                      <tr key={log.id}>
                        <td>{formatDateTime(log.createdAt)}</td>
                        <td><span className="demo-badge gray">{log.source}</span></td>
                        <td><span className={`demo-badge ${log.severity === 'critical' || log.severity === 'error' ? 'red' : log.severity === 'warning' ? 'amber' : 'blue'}`}>{log.severity}</span></td>
                        <td><span className="demo-cell-main">{log.errorTitle}</span><span className="demo-cell-sub">{log.message.slice(0, 100)}</span></td>
                        <td className="mono">{log.httpMethod ?? ''} {log.routeOrEndpoint ?? '—'}</td>
                        <td><span className={`demo-badge ${log.isResolved ? 'green' : 'amber'}`}>{log.isResolved ? 'Resolved' : 'Open'}</span></td>
                        <td><button className="demo-btn sm" type="button" onClick={() => setDetail(log)}>Details</button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <PaginationBar page={page} totalPages={totalPages} total={total} limit={limit} onPageChange={setPage} onLimitChange={(value) => { setLimit(value); setPage(1); }} />
            </>
          )}
      </article>

      {detail ? (
        <div className="live-modal-backdrop" onMouseDown={() => setDetail(null)}>
          <div className="live-modal wide" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div><h3>{detail.errorTitle}</h3><p>{detail.source} · {detail.severity} · {formatDateTime(detail.createdAt)}</p></div>
              <button className="live-modal-close" type="button" onClick={() => setDetail(null)}><Icon name="close" size={17} /></button>
            </div>
            <div className="profile-section">
              <h4>Failure</h4>
              <p style={{ whiteSpace: 'pre-wrap', fontSize: '0.74rem' }}>{detail.message}</p>
              <div className="profile-row"><span className="profile-label">Route</span><span className="profile-value mono">{detail.httpMethod} {detail.routeOrEndpoint}</span></div>
              <div className="profile-row"><span className="profile-label">User</span><span className="profile-value mono">{detail.userContext ?? '—'}</span></div>
            </div>
            <div className="profile-section" style={{ marginTop: 12 }}>
              <h4>Request Payload</h4>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.68rem', margin: 0 }}>{detail.requestPayload ?? 'null'}</pre>
            </div>
            <div className="profile-section" style={{ marginTop: 12 }}>
              <h4>Stack Trace</h4>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.68rem', margin: 0 }}>{detail.stackTrace ?? 'No stack trace'}</pre>
            </div>
            <div className="live-form-actions">
              <button className="demo-btn ghost" type="button" onClick={() => void copyForAi(detail)}>Copy for AI</button>
              <button className={`demo-btn ${detail.isResolved ? 'ghost' : 'primary'}`} type="button" onClick={() => void toggleResolved(detail)}>{detail.isResolved ? 'Reopen' : 'Mark Resolved'}</button>
              <button className="demo-btn" type="button" onClick={() => setDetail(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? <div className="live-toast">{toast}</div> : null}
    </>
  );
}
