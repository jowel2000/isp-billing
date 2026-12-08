'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ClientSearchSelect } from '@/components/client-search-select';
import { Icon } from '@/components/icon';
import { PaginationBar, type PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import type { LedgerEntryRecord, RechargeJobRecord } from '@/lib/live-api';
import {
  displayStatus,
  formatDate,
  formatDateTime,
  formatPaisa,
  getLedgerHistory,
  getRechargeHistory,
  resumePendingRecharges,
  retryRechargeJob,
  statusTone,
} from '@/lib/live-api';

type Tab = 'recharge' | 'ledger';

const STATUS_TABS = [
  { label: 'All', value: '' },
  { label: 'Queued', value: 'queued' },
  { label: 'Activated', value: 'completed' },
  { label: 'Failed', value: 'failed' },
  { label: 'Manual', value: 'needs_manual' },
];

function rechargeErrorLabel(message: string): string {
  if (message.includes('UPSTREAM_EXPIRY_MISSING')) {
    if (/older than 7 days/i.test(message)) {
      return 'Payment ৭ দিনের বেশি পুরোনো — panel-এ verify করে manual recharge দিন';
    }
    return 'Upstream-এ expire date নেই — panel থেকে manual recharge/activate করুন';
  }
  if (message.includes('INSUFFICIENT_UPSTREAM_BALANCE')) {
    return 'Upstream balance যথেষ্ট নয় — balance যোগ করে আবার চেষ্টা করুন';
  }
  return message;
}

export default function RechargeHistoryPage() {
  const { user } = useLiveAuth();
  const [tab, setTab] = useState<Tab>('recharge');
  const [clientId, setClientId] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(10);
  const [rechargeRows, setRechargeRows] = useState<RechargeJobRecord[]>([]);
  const [ledgerRows, setLedgerRows] = useState<LedgerEntryRecord[]>([]);
  const requestIdRef = useRef(0);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [confirmRetry, setConfirmRetry] = useState<RechargeJobRecord | null>(null);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);

  const canRecharge = user?.permissions.includes('reports.recharge') ?? false;
  const canLedger = user?.permissions.includes('reports.ledger') ?? false;
  const canRetry = user?.permissions.includes('clients.recharge') ?? false;

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    if (!canRecharge && !canLedger) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');
    const fromIso = from ? new Date(`${from}T00:00:00`).toISOString() : undefined;
    const toIso = to ? new Date(`${to}T23:59:59`).toISOString() : undefined;

    const requestId = ++requestIdRef.current;

    try {
      if (limit === 'all') {
        const collected: Array<RechargeJobRecord | LedgerEntryRecord> = [];
        let current = 1;
        let pages = 1;
        let totalCount = 0;
        do {
          const result =
            tab === 'recharge'
              ? await getRechargeHistory({
                  page: current,
                  limit: 500,
                  clientId: clientId || undefined,
                  status: status || undefined,
                  from: fromIso,
                  to: toIso,
                })
              : await getLedgerHistory({
                  page: current,
                  limit: 500,
                  clientId: clientId || undefined,
                  from: fromIso,
                  to: toIso,
                });
          if (requestId !== requestIdRef.current) return;
          collected.push(...result.data);
          pages = Math.max(1, result.totalPages);
          if (current === 1) totalCount = result.total;
          current += 1;
        } while (current <= pages);
        if (tab === 'recharge') {
          setRechargeRows(collected as RechargeJobRecord[]);
        } else {
          setLedgerRows(collected as LedgerEntryRecord[]);
        }
        setTotal(totalCount);
        setTotalPages(1);
      } else if (tab === 'recharge') {
        const result = await getRechargeHistory({
          page,
          limit: Number(limit),
          clientId: clientId || undefined,
          status: status || undefined,
          from: fromIso,
          to: toIso,
        });
        if (requestId !== requestIdRef.current) return;
        setRechargeRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      } else {
        const result = await getLedgerHistory({
          page,
          limit: Number(limit),
          clientId: clientId || undefined,
          from: fromIso,
          to: toIso,
        });
        if (requestId !== requestIdRef.current) return;
        setLedgerRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      }
    } catch (err) {
      if (requestId !== requestIdRef.current) return;
      setError(err instanceof Error ? err.message : 'হিস্ট্রি লোড করা যায়নি');
      if (tab === 'recharge') setRechargeRows([]);
      else setLedgerRows([]);
    } finally {
      if (requestId === requestIdRef.current) setLoading(false);
    }
  }, [tab, page, limit, clientId, status, from, to, canRecharge, canLedger]);

  useEffect(() => {
    load();
  }, [load]);

  async function refreshHistory() {
    if (!canRetry) {
      await load();
      return;
    }
    setLoading(true);
    try {
      const result = await resumePendingRecharges(clientId || undefined);
      if (result.queued > 0) {
        setToast({
          message: `${result.queued} recharge queue হয়েছে — worker শীঘ্রই চেষ্টা করবে।`,
        });
      } else if (result.pending > 0) {
        setToast({
          message: `${result.pending} payment-এর মাসিক বিল সেট নেই — bill set করে আবার Refresh করুন।`,
        });
      }
    } catch (err) {
      setToast({
        message:
          err instanceof Error ? err.message : 'Pending recharge check করা যায়নি',
        error: true,
      });
    } finally {
      await load();
    }
  }

  if (!user || (!canRecharge && !canLedger)) {
    return (
      <div className="demo-note">
        <strong>Permission নেই:</strong> Recharge History দেখতে Admin/Super Admin
        permission প্রয়োজন।
      </div>
    );
  }

  const currentRows = tab === 'recharge' ? rechargeRows : ledgerRows;
  const pageAmount = rechargeRows.reduce((sum, row) => sum + Number(row.amount), 0);
  const pageCost = rechargeRows.reduce(
    (sum, row) => sum + Number(row.upstreamCostPaisa),
    0,
  );

  async function onRetryRecharge() {
    if (!confirmRetry || retryingId) return;
    const job = confirmRetry;
    setRetryingId(job.id);
    try {
      await retryRechargeJob(job.id);
      setConfirmRetry(null);
      setToast({
        message: `Retry queue হয়েছে — ${job.client?.name ?? 'Client'} · worker ২ মিনিটের মধ্যে চেষ্টা করবে।`,
      });
      await load();
    } catch (err) {
      setConfirmRetry(null);
      setToast({
        message: err instanceof Error ? err.message : 'Retry করা যায়নি',
        error: true,
      });
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <>
      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`} role="status">
          {toast.message}
        </div>
      ) : null}

      <div className="demo-page-head">
        <div>
          <h2>Recharge History</h2>
          <p className="demo-page-sub">
            সব recharge ও debit/credit হিসাব — client filter সহ
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={refreshHistory}>
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      <section className="demo-stat-grid">
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon orange">
              <Icon name="wallet" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Total Entries</p>
          <p className="demo-stat-value">{total}</p>
          <p className="demo-stat-hint">filter অনুযায়ী</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon green">
              <Icon name="trend-up" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Page Amount</p>
          <p className="demo-stat-value">{formatPaisa(pageAmount)}</p>
          <p className="demo-stat-hint">এই পেজের recharge</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon blue">
              <Icon name="package" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Page Upstream Cost</p>
          <p className="demo-stat-value">{formatPaisa(pageCost)}</p>
          <p className="demo-stat-hint">এই পেজের cost</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon red">
              <Icon name="shield" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Access</p>
          <p className="demo-stat-value">Admin / Super</p>
          <p className="demo-stat-hint">Staff দেখতে পারবে না</p>
        </article>
      </section>

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar">
            <ClientSearchSelect
              value={clientId}
              onChange={(client) => {
                setClientId(client?.id ?? '');
                setPage(1);
              }}
            />

            <div className="live-field" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <label htmlFor="hist-from" style={{ fontSize: '0.65rem' }}>
                From
              </label>
              <input
                id="hist-from"
                type="date"
                value={from}
                onChange={(event) => {
                  setFrom(event.target.value);
                  setPage(1);
                }}
                style={{ padding: '6px 8px' }}
              />
            </div>
            <div className="live-field" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <label htmlFor="hist-to" style={{ fontSize: '0.65rem' }}>
                To
              </label>
              <input
                id="hist-to"
                type="date"
                value={to}
                onChange={(event) => {
                  setTo(event.target.value);
                  setPage(1);
                }}
                style={{ padding: '6px 8px' }}
              />
            </div>

            {clientId || from || to || status ? (
              <button
                className="demo-btn ghost"
                type="button"
                onClick={() => {
                  setClientId('');
                  setFrom('');
                  setTo('');
                  setStatus('');
                  setPage(1);
                }}
              >
                <Icon name="x" size={14} />
                রিসেট
              </button>
            ) : null}
          </div>

          <div className="demo-tabs">
            {canRecharge ? (
              <button
                className={`demo-tab ${tab === 'recharge' ? 'active' : ''}`}
                type="button"
                onClick={() => {
                  if (tab === 'recharge') return;
                  setLoading(true);
                  setTab('recharge');
                  setPage(1);
                }}
              >
                Recharge
              </button>
            ) : null}
            {canLedger ? (
              <button
                className={`demo-tab ${tab === 'ledger' ? 'active' : ''}`}
                type="button"
                onClick={() => {
                  if (tab === 'ledger') return;
                  setLoading(true);
                  setTab('ledger');
                  setPage(1);
                }}
              >
                Debit / Credit
              </button>
            ) : null}
          </div>
        </div>

        {tab === 'recharge' ? (
          <div className="demo-tabs" style={{ marginBottom: 12 }}>
            {STATUS_TABS.map((item) => (
              <button
                key={item.value}
                className={`demo-tab ${status === item.value ? 'active' : ''}`}
                type="button"
                onClick={() => {
                  setStatus(item.value);
                  setPage(1);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        ) : null}

        {loading ? (
          <div className="live-loading">
            <div className="live-spinner" />
            হিস্ট্রি লোড হচ্ছে…
          </div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : currentRows.length === 0 ? (
          <div className="live-empty">কোনো এন্ট্রি পাওয়া যায়নি।</div>
        ) : tab === 'recharge' ? (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Client</th>
                    <th>Invoice</th>
                    <th>Days</th>
                    <th>Amount</th>
                    <th>Upstream Cost</th>
                    <th>Provider</th>
                    <th>Status</th>
                    <th>Payment</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rechargeRows.map((row) => (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.createdAt)}</td>
                      <td>
                        <span className="demo-cell-main">
                          {row.client?.name ?? '—'}
                        </span>
                        <span className="demo-cell-sub">
                          {row.client?.paymentCode ?? '—'}
                        </span>
                      </td>
                      <td className="mono">{row.invoice?.number ?? '—'}</td>
                      <td>{row.durationDays ?? '—'}</td>
                      <td className="amount">{formatPaisa(row.amount)}</td>
                      <td>{formatPaisa(row.upstreamCostPaisa)}</td>
                      <td>
                        {row.payment
                          ? `${row.payment.provider} / ${row.payment.accountType}`
                          : '—'}
                      </td>
                      <td>
                        <span className={`demo-badge ${statusTone(row.status)}`}>
                          {displayStatus(row.status)}
                        </span>
                        {(row.status === 'failed' ||
                          row.status === 'needs_manual') &&
                        row.lastError ? (
                          <span
                            className="demo-cell-sub recharge-error-text"
                            title={rechargeErrorLabel(row.lastError)}
                          >
                            {rechargeErrorLabel(row.lastError)}
                          </span>
                        ) : null}
                        {row.attempts > 0 ? (
                          <span className="demo-cell-sub">Attempts: {row.attempts}</span>
                        ) : null}
                      </td>
                      <td className="mono">
                        {row.payment?.trxId ?? row.payment?.referenceCode ?? '—'}
                      </td>
                      <td>
                        <div className="live-actions">
                          {row.invoice ? (
                            <button
                              className="demo-btn sm"
                              type="button"
                              onClick={() =>
                                window.open(
                                  `/invoice-print/${row.invoice?.id}?auto=1`,
                                  '_blank',
                                  'noopener,noreferrer',
                                )
                              }
                            >
                              Print
                            </button>
                          ) : null}
                          {row.status === 'failed' && canRetry ? (
                            <button
                              className="demo-btn primary sm"
                              type="button"
                              disabled={retryingId === row.id}
                              onClick={() => setConfirmRetry(row)}
                              title={row.lastError ?? 'Retry recharge'}
                            >
                              <Icon name="trend-up" size={13} />
                              {retryingId === row.id ? 'Retrying…' : 'Retry'}
                            </button>
                          ) : null}
                          {!row.invoice && !(row.status === 'failed' && canRetry) ? (
                            <span className="live-table-muted">—</span>
                          ) : null}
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
        ) : (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Client</th>
                    <th>Account</th>
                    <th>Debit</th>
                    <th>Credit</th>
                    <th>Transaction</th>
                    <th>Type</th>
                    <th>Description</th>
                  </tr>
                </thead>
                <tbody>
                  {ledgerRows.map((row) => (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.createdAt)}</td>
                      <td>
                        <span className="demo-cell-main">
                          {row.client?.name ?? '—'}
                        </span>
                        <span className="demo-cell-sub">
                          {row.client?.paymentCode ?? '—'}
                        </span>
                      </td>
                      <td>
                        <span className="demo-cell-main">
                          {row.account?.code ?? '—'}
                        </span>
                        <span className="demo-cell-sub">
                          {row.account?.name ?? '—'}
                        </span>
                      </td>
                      <td>{Number(row.debit) > 0 ? formatPaisa(row.debit) : '—'}</td>
                      <td className="amount">
                        {Number(row.credit) > 0 ? formatPaisa(row.credit) : '—'}
                      </td>
                      <td className="mono">{row.transactionId}</td>
                      <td>{row.refType ?? '—'}</td>
                      <td>{row.description ?? '—'}</td>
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
        <strong>নোট:</strong> Recharge-এ দিন, upstream cost ও payment reference সংরক্ষিত
        হয়। Debit/Credit ledger সরাসরি হিসাব দেখায় — super admin profit এখান থেকে হিসাব
        করে।
      </div>

      {confirmRetry ? (
        <div
          className="live-modal-backdrop"
          onMouseDown={() => {
            if (!retryingId) setConfirmRetry(null);
          }}
        >
          <div
            className="live-modal"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="live-modal-head">
              <div>
                <h3>Retry Recharge</h3>
                <p>
                  {confirmRetry.client?.name ?? 'Client'} ·{' '}
                  {confirmRetry.durationDays ?? '—'} দিন ·{' '}
                  {formatPaisa(confirmRetry.amount)}
                </p>
              </div>
              <button
                className="live-modal-close"
                type="button"
                disabled={Boolean(retryingId)}
                onClick={() => setConfirmRetry(null)}
              >
                <Icon name="close" size={17} />
              </button>
            </div>

            <div className="demo-note">
              <strong>সতর্কতা:</strong> আগের attempt upstream panel-এ সফল হয়ে থাকলে
              আবার retry করলে double recharge হতে পারে। Retry করার আগে client-এর
              expiry ও upstream balance check করুন।
            </div>

            {confirmRetry.lastError ? (
              <div className="live-error" style={{ marginTop: 14 }}>
                <strong>শেষ error:</strong> {confirmRetry.lastError}
              </div>
            ) : null}

            <div className="live-form-actions">
              <button
                className="demo-btn"
                type="button"
                disabled={Boolean(retryingId)}
                onClick={() => setConfirmRetry(null)}
              >
                বাতিল
              </button>
              <button
                className="demo-btn primary"
                type="button"
                disabled={Boolean(retryingId)}
                onClick={() => void onRetryRecharge()}
              >
                <Icon name="trend-up" size={14} />
                {retryingId ? 'Retrying…' : 'Retry Recharge'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function Pagination({
  page,
  totalPages,
  total,
  onChange,
}: {
  page: number;
  totalPages: number;
  total: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="demo-pagination">
      <span>
        Page {page} of {totalPages} · {total} entries
      </span>
      <div className="demo-pagination-actions">
        <button
          className="demo-page-btn"
          type="button"
          disabled={page <= 1}
          onClick={() => onChange(Math.max(1, page - 1))}
        >
          Previous
        </button>
        <button
          className="demo-page-btn"
          type="button"
          disabled={page >= totalPages}
          onClick={() => onChange(Math.min(totalPages, page + 1))}
        >
          Next
        </button>
      </div>
    </div>
  );
}
