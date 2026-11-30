'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClientSearchSelect } from '@/components/client-search-select';
import { Icon } from '@/components/icon';
import { PackageChangeModal } from '@/components/package-change-modal';
import { PaginationBar, type PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import type { ApiClient, PackageChangeRequestRecord } from '@/lib/live-api';
import {
  approvePackageChange,
  formatDateTime,
  getPackageChange,
  getPackageChanges,
  rejectPackageChange,
} from '@/lib/live-api';

const STATUSES = ['', 'pending', 'received', 'working', 'completed', 'rejected', 'cancelled'];

export default function PackageChangesPage() {
  const { user } = useLiveAuth();
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin';
  const canApprove = isAdmin && Boolean(user?.permissions.includes('package_change.approve'));

  const [rows, setRows] = useState<PackageChangeRequestRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(50);
  const [status, setStatus] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestClient, setRequestClient] = useState<ApiClient | null>(null);
  const [actionId, setActionId] = useState<string | null>(null);
  const [history, setHistory] = useState<PackageChangeRequestRecord | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (limit === 'all') {
        const collected: PackageChangeRequestRecord[] = [];
        let current = 1;
        let pages = 1;
        do {
          const result = await getPackageChanges({
            status: status || undefined,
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
        const result = await getPackageChanges({
          status: status || undefined,
          page,
          limit: Number(limit),
        });
        setRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Package changes load failed');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [status, page, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  async function approve(item: PackageChangeRequestRecord) {
    setActionId(item.id);
    try {
      await approvePackageChange(item.id);
      setToast({ message: `${item.client?.name ?? 'Client'} — request received` });
      await load();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Approve failed', error: true });
    } finally {
      setActionId(null);
    }
  }

  async function reject(item: PackageChangeRequestRecord) {
    if (!window.confirm(`${item.client?.name ?? 'Client'}-এর package request reject করবেন?`)) return;
    setActionId(item.id);
    try {
      await rejectPackageChange(item.id);
      setToast({ message: 'Package request rejected' });
      await load();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Reject failed', error: true });
    } finally {
      setActionId(null);
    }
  }

  async function openHistory(item: PackageChangeRequestRecord) {
    try {
      setHistory(await getPackageChange(item.id));
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'History load failed', error: true });
    }
  }

  if (!user) return null;

  return (
    <>
      {toast ? <div className={`live-toast ${toast.error ? 'error' : ''}`}>{toast.message}</div> : null}

      <div className="demo-page-head">
        <div>
          <h2>Package Changes</h2>
          <p className="demo-page-sub">
            {isAdmin
              ? 'Client/Staff requests approve করুন; upstream change manually করুন'
              : 'আপনার request-এর status'}
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={load}>
            <Icon name="trend-up" size={15} /> রিফ্রেশ
          </button>
          <button className="demo-btn primary" type="button" onClick={() => setRequestOpen(true)}>
            <Icon name="plus" size={15} /> New Request
          </button>
        </div>
      </div>

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar">
            <select className="demo-select" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
              {STATUSES.map((item) => <option key={item || 'all'} value={item}>{item || 'All status'}</option>)}
            </select>
          </div>
          <span className="demo-badge blue">{total}</span>
        </div>

        {loading ? (
          <div className="live-loading"><div className="live-spinner" /> Loading…</div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : rows.length === 0 ? (
          <div className="live-empty">কোনো package change request নেই।</div>
        ) : (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table">
                <thead>
                  <tr>
                    <th>Client</th>
                    <th>From</th>
                    <th>To</th>
                    <th>Requested By</th>
                    <th>Status</th>
                    <th>Requested</th>
                    <th>Approved</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <span className="demo-cell-main">{item.client?.name ?? '—'}</span>
                        <span className="demo-cell-sub">{item.client?.paymentCode ?? item.client?.publicId ?? '—'}</span>
                      </td>
                      <td>{item.currentPackageName ?? '—'}</td>
                      <td>{item.targetPackageName}</td>
                      <td>
                        <span className="demo-cell-main">{item.requestedBy?.name ?? '—'}</span>
                        <span className="demo-cell-sub">{item.requestedBy?.role?.name ?? '—'}</span>
                      </td>
                      <td>
                        <span className={`demo-badge ${item.status === 'completed' ? 'green' : item.status === 'rejected' ? 'red' : item.status === 'received' ? 'blue' : 'amber'}`}>
                          {item.status}
                        </span>
                      </td>
                      <td>{formatDateTime(item.createdAt)}</td>
                      <td>{formatDateTime(item.approvedAt)}</td>
                      <td>
                        <div className="live-actions">
                          {canApprove && item.status === 'pending' ? (
                            <>
                              <button className="demo-btn primary sm" type="button" disabled={actionId === item.id} onClick={() => void approve(item)}>
                                {actionId === item.id ? '…' : 'Approve'}
                              </button>
                              <button className="demo-btn danger sm" type="button" disabled={actionId === item.id} onClick={() => void reject(item)}>
                                Reject
                              </button>
                            </>
                          ) : null}
                          <button className="demo-btn sm" type="button" onClick={() => void openHistory(item)}>
                            History
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <PaginationBar
              page={page}
              totalPages={totalPages}
              total={total}
              limit={limit}
              onPageChange={setPage}
              onLimitChange={(value) => { setLimit(value); setPage(1); }}
            />
          </>
        )}
      </article>

      <div className="demo-note">
        <strong>Workflow:</strong> Admin approve করলে status <b>received</b> হবে। এরপর upstream panel-এ manually package change করুন। Software sync/verification target package confirm করলে status <b>completed</b> হবে।
      </div>

      {requestOpen ? (
        <div className="live-modal-backdrop" onMouseDown={() => setRequestOpen(false)}>
          <div className="live-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div><h3>Select Client</h3><p>Package change request-এর জন্য client নির্বাচন করুন</p></div>
              <button className="live-modal-close" type="button" onClick={() => setRequestOpen(false)}><Icon name="close" size={17} /></button>
            </div>
            <ClientSearchSelect value={requestClient?.id ?? ''} onChange={setRequestClient} />
            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={() => setRequestOpen(false)}>Cancel</button>
              <button className="demo-btn primary" type="button" disabled={!requestClient} onClick={() => setRequestOpen(false)}>
                Continue
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {history ? (
        <div className="live-modal-backdrop" onMouseDown={() => setHistory(null)}>
          <div className="live-modal wide" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div>
                <h3>Package Change History — {history.client?.name}</h3>
                <p>{history.currentPackageName ?? '—'} → {history.targetPackageName}</p>
              </div>
              <button className="live-modal-close" type="button" onClick={() => setHistory(null)}><Icon name="close" size={17} /></button>
            </div>
            {(history.events ?? []).length === 0 ? (
              <div className="live-empty">No events yet.</div>
            ) : (
              <div className="demo-table-wrap">
                <table className="demo-table">
                  <thead><tr><th>Time</th><th>Event</th><th>From</th><th>To</th><th>Source</th><th>Actor</th></tr></thead>
                  <tbody>
                    {(history.events ?? []).map((event) => (
                      <tr key={event.id}>
                        <td>{formatDateTime(event.createdAt)}</td>
                        <td><span className="demo-badge blue">{event.eventType}</span></td>
                        <td>{event.fromPackageName ?? '—'}</td>
                        <td>{event.toPackageName ?? '—'}</td>
                        <td>{event.source}</td>
                        <td>{event.actorRole ?? 'system'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={() => setHistory(null)}>Close</button>
            </div>
          </div>
        </div>
      ) : null}

      {requestClient ? (
        <PackageChangeModal
          clientId={requestClient.id}
          onClose={() => setRequestClient(null)}
          onSaved={(message) => {
            setRequestClient(null);
            setToast({ message });
            void load();
          }}
        />
      ) : null}
    </>
  );
}
