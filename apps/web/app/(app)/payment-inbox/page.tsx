'use client';

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { PaginationBar, type PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import {
  displayStatus,
  formatDateTime,
  formatPaisa,
  getSmsInbound,
  statusTone,
  type SmsInboundRecord,
} from '@/lib/live-api';

const FILTERS = [
  { label: 'All', value: '' },
  { label: 'Verified', value: 'verified' },
  { label: 'Pending', value: 'pending' },
  { label: 'Unmatched', value: 'unmatched' },
  { label: 'OTP', value: 'otp' },
  { label: 'Ignored', value: 'ignored' },
  { label: 'Errors', value: 'error' },
];

export default function PaymentInboxPage() {
  const { user } = useLiveAuth();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(10);
  const [rows, setRows] = useState<SmsInboundRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const canView = user?.permissions.includes('payments.reconcile') ?? false;

  const load = useCallback(async () => {
    if (!canView) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      if (limit === 'all') {
        const collected: SmsInboundRecord[] = [];
        let current = 1;
        let pages = 1;
        do {
          const result = await getSmsInbound({
            page: current,
            limit: 500,
            status,
            search: debounced || undefined,
          });
          collected.push(...result.data);
          pages = Math.max(1, result.totalPages);
          if (current === 1) setTotal(result.total);
          current += 1;
        } while (current <= pages);
        setRows(collected);
        setTotalPages(1);
      } else {
        const result = await getSmsInbound({
          page,
          limit: Number(limit),
          status,
          search: debounced || undefined,
        });
        setRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'SMS inbox লোড করা যায়নি');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [canView, page, limit, status, debounced]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebounced(search.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    load();
  }, [load]);

  if (!user || !canView) {
    return (
      <div className="demo-note">
        <strong>Permission নেই:</strong> Payment Inbox দেখতে payments.reconcile
        permission প্রয়োজন।
      </div>
    );
  }

  const verified = rows.filter((row) => row.status === 'verified').length;
  const matched = rows.filter((row) =>
    ['verified', 'pending'].includes(row.status),
  ).length;

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>Payment Inbox</h2>
          <p className="demo-page-sub">
            ফোন থেকে আসা bKash / Nagad / Rocket SMS — parse + auto payment
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={load}>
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
          <p className="demo-stat-label">Total SMS</p>
          <p className="demo-stat-value">{total}</p>
          <p className="demo-stat-hint">filter অনুযায়ী</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon green">
              <Icon name="trend-up" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">This Page Verified</p>
          <p className="demo-stat-value">{verified}</p>
          <p className="demo-stat-hint">auto payment সফল</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon blue">
              <Icon name="users" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Matched Client</p>
          <p className="demo-stat-value">{matched}</p>
          <p className="demo-stat-hint">reference/number মিলেছে</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon red">
              <Icon name="shield" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Secret</p>
          <p className="demo-stat-value">On</p>
          <p className="demo-stat-hint">x-sms-secret required</p>
        </article>
      </section>

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar" style={{ width: '100%' }}>
            <div className="demo-search-input">
              <Icon name="search" size={15} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Sender, Trx, Reference বা SMS…"
              />
            </div>
          <div className="demo-tabs">
            {FILTERS.map((item) => (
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
          </div>
        </div>

        {loading ? (
          <div className="live-loading">
            <div className="live-spinner" />
            SMS inbox লোড হচ্ছে…
          </div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : rows.length === 0 ? (
          <div className="live-empty">কোনো SMS পাওয়া যায়নি।</div>
        ) : (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Provider</th>
                    <th>Amount</th>
                    <th>Trx ID</th>
                    <th>Reference</th>
                    <th>Sender</th>
                    <th>Status</th>
                    <th>Action</th>
                    <th>SMS</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      <td>{formatDateTime(row.createdAt)}</td>
                      <td>{row.provider ?? '—'}</td>
                      <td className="amount">
                        {row.amountPaisa ? formatPaisa(row.amountPaisa) : '—'}
                      </td>
                      <td className="mono">{row.trxId ?? '—'}</td>
                      <td className="mono">{row.referenceCode ?? '—'}</td>
                      <td className="mono">{row.senderMobile ?? row.sender ?? '—'}</td>
                      <td>
                        <span className={`demo-badge ${statusTone(row.status)}`}>
                          {displayStatus(row.status)}
                        </span>
                        {row.error ? (
                          <span className="demo-cell-sub">{row.error}</span>
                        ) : null}
                        {row.payment?.rechargeJobs?.[0]?.status ===
                          'needs_manual' &&
                        row.payment.rechargeJobs[0].lastError ? (
                          <span className="demo-cell-sub">
                            {row.payment.rechargeJobs[0].lastError}
                          </span>
                        ) : row.payment?.rechargeJobs?.[0]?.status === 'queued' ? (
                          <span className="demo-cell-sub">Recharge queued</span>
                        ) : null}
                      </td>
                      <td>
                        <div className="live-actions">
                          {row.payment?.invoice ? (
                            <button
                              className="demo-btn sm"
                              type="button"
                              onClick={() =>
                                window.open(
                                  `/invoice-print/${row.payment?.invoice?.id}?auto=1`,
                                  '_blank',
                                  'noopener,noreferrer',
                                )
                              }
                            >
                              Print
                            </button>
                          ) : (
                            <span className="live-table-muted">—</span>
                          )}
                        </div>
                      </td>
                      <td>
                        <button
                          className="demo-btn ghost"
                          type="button"
                          onClick={() =>
                            setExpanded(expanded === row.id ? null : row.id)
                          }
                        >
                          {expanded === row.id ? 'Hide' : 'View'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {expanded ? (
              <div className="demo-note">
                <strong>SMS:</strong>{' '}
                {rows.find((row) => row.id === expanded)?.body ?? ''}
              </div>
            ) : null}
            <PaginationBar
              page={page}
              totalPages={totalPages}
              total={total}
              limit={limit}
              onPageChange={setPage}
              onLimitChange={(value) => {
                setLimit(value);
                setPage(1);
              }}
            />
          </>
        )}
      </article>

      <div className="demo-note">
        <strong>সেটআপ:</strong>.android app বা SMS forwarder এই URL-এ SMS পাঠাবে:
        <code> POST /api/v1/webhooks/sms </code>
        header <code>x-sms-secret</code> সহ। Reference মিললে payment auto-verified
        হবে; না মিললে Wrong Recharge-এ যাবে।
      </div>
    </>
  );
}
