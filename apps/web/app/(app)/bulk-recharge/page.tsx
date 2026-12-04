'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@/components/icon';
import { useLiveAuth } from '@/lib/live-auth';
import {
  displayStatus,
  formatPaisa,
  getAreas,
  getBulkRechargeStatus,
  getClients,
  statusTone,
  submitBulkRecharge,
  type ApiArea,
  type ApiClient,
  type BulkRechargeDays,
  type BulkRechargeResult,
} from '@/lib/live-api';

const STATUS_OPTIONS = [
  { label: 'All', value: '' },
  { label: 'Active', value: 'active' },
  { label: 'Expired', value: 'expired' },
  { label: 'Inactive', value: 'inactive' },
];

const DURATIONS: BulkRechargeDays[] = [1, 3, 7, 10];

function monthlyPaisa(client: ApiClient) {
  return Number(
    client.billingProfile?.monthlyAmountOverride ??
      client.subscriptions?.[0]?.package?.localPrice ??
      0,
  );
}

function amountFor(client: ApiClient, days: BulkRechargeDays) {
  const monthly = monthlyPaisa(client);
  if (monthly <= 0) return 0;
  return Math.ceil(monthly / 30) * days;
}

function newRequestId() {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }
  return `bulk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function BulkRechargePage() {
  const { user } = useLiveAuth();
  const canRecharge = user?.permissions.includes('clients.recharge') ?? false;

  const [status, setStatus] = useState('');
  const [areas, setAreas] = useState<ApiArea[]>([]);
  const [selectedAreaIds, setSelectedAreaIds] = useState<string[]>([]);
  const [areaOpen, setAreaOpen] = useState(false);
  const [clients, setClients] = useState<ApiClient[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [days, setDays] = useState<BulkRechargeDays>(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [jobId, setJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState('');
  const requestIdRef = useRef<string | null>(null);
  const [result, setResult] = useState<BulkRechargeResult | null>(null);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(
    null,
  );

  useEffect(() => {
    getAreas()
      .then((rows) => setAreas(rows))
      .catch(() => setAreas([]));
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  const loadClients = useCallback(async () => {
    if (!canRecharge) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const response = await getClients({
        status: status || undefined,
        limit: 500,
      });
      setClients(response.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'ক্লায়েন্ট লোড করা যায়নি',
      );
      setClients([]);
    } finally {
      setLoading(false);
    }
  }, [canRecharge, status]);

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  useEffect(() => {
    if (!jobId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const status = await getBulkRechargeStatus(jobId);
        if (!active) return;
        setProgress(status.message);
        if (status.status === 'completed') {
          const next = status.result;
          setResult(next);
          setSubmitting(false);
          setJobId(null);
          setSelectedIds([]);
          requestIdRef.current = null;
          if (next) {
            setToast({
              message: `${next.created.length}টি recharge সম্পন্ন — ৳${(
                next.dueAddedPaisa / 100
              ).toFixed(2)} due যোগ হয়েছে।`,
            });
          } else {
            setToast({ message: 'Bulk recharge সম্পন্ন হয়েছে।' });
          }
          await loadClients();
          return;
        }
        if (status.status === 'failed') {
          setToast({
            message:
              status.error ??
              status.message ??
              'Bulk recharge সম্পন্ন করা যায়নি',
            error: true,
          });
          setSubmitting(false);
          setJobId(null);
          requestIdRef.current = null;
          return;
        }
        timer = setTimeout(poll, 2000);
      } catch (err) {
        if (!active) return;
        setToast({
          message:
            err instanceof Error
              ? err.message
              : 'Bulk recharge status পাওয়া যায়নি',
          error: true,
        });
        setSubmitting(false);
        setJobId(null);
        requestIdRef.current = null;
      }
    };

    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [jobId, loadClients]);

  const filtered = useMemo(
    () =>
      clients.filter(
        (client) =>
          selectedAreaIds.length === 0 ||
          (client.area?.id && selectedAreaIds.includes(client.area.id)),
      ),
    [clients, selectedAreaIds],
  );

  const selectedClients = useMemo(
    () => filtered.filter((client) => selectedIds.includes(client.id)),
    [filtered, selectedIds],
  );

  const selectable = useMemo(
    () =>
      filtered.filter(
        (client) =>
          client.hasUpstreamUuid !== false && monthlyPaisa(client) > 0,
      ),
    [filtered],
  );

  const allSelected =
    selectable.length > 0 &&
    selectable.every((client) => selectedIds.includes(client.id));

  const selectedDuePaisa = selectedClients.reduce(
    (sum, client) => sum + amountFor(client, days),
    0,
  );

  function toggleArea(areaId: string) {
    setSelectedAreaIds((current) =>
      current.includes(areaId)
        ? current.filter((id) => id !== areaId)
        : [...current, areaId],
    );
  }

  function toggleClient(clientId: string) {
    setSelectedIds((current) =>
      current.includes(clientId)
        ? current.filter((id) => id !== clientId)
        : [...current, clientId],
    );
  }

  function toggleAll() {
    if (allSelected) {
      setSelectedIds((current) =>
        current.filter((id) => !selectable.some((client) => client.id === id)),
      );
    } else {
      setSelectedIds((current) => [
        ...new Set([...current, ...selectable.map((client) => client.id)]),
      ]);
    }
  }

  async function submit() {
    if (!selectedClients.length || submitting) return;
    if (selectedClients.some((client) => amountFor(client, days) <= 0)) {
      setToast({
        message: 'কিছু ক্লায়েন্টের monthly bill set নেই — bill set করে আবার চেষ্টা করুন।',
        error: true,
      });
      return;
    }
    const confirmed = window.confirm(
      `${selectedClients.length} জন ক্লায়েন্টকে ${days} দিনের bulk recharge করা হবে। ` +
        `মোট ৳${(selectedDuePaisa / 100).toFixed(2)} due যোগ হবে। নিশ্চিত?`,
    );
    if (!confirmed) return;

    setSubmitting(true);
    setResult(null);
    setJobId(null);
    setProgress('Bulk recharge queue হচ্ছে…');
    setToast({
      message:
        'Upstream session check হচ্ছে — OTP লাগলে ফোনে আসা OTP SMS forward করুন।',
    });
    try {
      requestIdRef.current = requestIdRef.current ?? newRequestId();
      const response = await submitBulkRecharge({
        clientIds: selectedClients.map((client) => client.id),
        days,
        status: status || 'all',
        areaIds: selectedAreaIds,
        requestId: requestIdRef.current,
      });
      setJobId(response.jobId);
      setProgress(
        response.message || 'Upstream session check/OTP pending — OTP forward করুন।',
      );
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Bulk recharge করা যায়নি',
        error: true,
      });
      setSubmitting(false);
      setProgress('');
      setJobId(null);
      requestIdRef.current = null;
    }
  }

  if (!user || !canRecharge) {
    return (
      <div className="demo-note">
        <strong>Permission নেই:</strong> Bulk recharge করতে{' '}
        <code>clients.recharge</code> permission প্রয়োজন।
      </div>
    );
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
          <h2>Bulk Recharge</h2>
          <p className="demo-page-sub">
            Status ও একাধিক Area filter করে একসাথে recharge করুন। Due হলে
            ক্লায়েন্টের বাকিতে যোগ হবে।
          </p>
        </div>
        <div className="demo-actions">
          <button
            className="demo-btn ghost"
            type="button"
            onClick={loadClients}
            disabled={loading || submitting}
          >
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      <article className="demo-card">
        <div className="bulk-filter-grid">
          <div className="live-field">
            <label htmlFor="bulk-status">Status</label>
            <select
              id="bulk-status"
              className="demo-select"
              value={status}
              disabled={submitting}
              onChange={(event) => {
                setStatus(event.target.value);
                setSelectedIds([]);
              }}
            >
              {STATUS_OPTIONS.map((option) => (
                <option key={option.value || 'all'} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div className="live-field bulk-area-field">
            <label>Area</label>
            <button
              className="demo-select bulk-area-trigger"
              type="button"
              onClick={() => setAreaOpen((open) => !open)}
              aria-expanded={areaOpen}
              disabled={submitting}
            >
              <span>
                {selectedAreaIds.length
                  ? `${selectedAreaIds.length} area selected`
                  : 'All areas'}
              </span>
              <Icon name="chevron-right" size={14} />
            </button>
            {areaOpen ? (
              <div className="bulk-area-menu">
                <label className="bulk-area-option">
                  <input
                    type="checkbox"
                    checked={selectedAreaIds.length === 0}
                    onChange={() => setSelectedAreaIds([])}
                    disabled={submitting}
                  />
                  <span>All areas</span>
                </label>
                {areas.map((area) => (
                  <label key={area.id} className="bulk-area-option">
                    <input
                      type="checkbox"
                      checked={selectedAreaIds.includes(area.id)}
                      onChange={() => toggleArea(area.id)}
                      disabled={submitting}
                    />
                    <span>{area.name}</span>
                  </label>
                ))}
                <button
                  className="demo-btn sm primary bulk-area-done"
                  type="button"
                  onClick={() => setAreaOpen(false)}
                >
                  Done
                </button>
              </div>
            ) : null}
          </div>

          <div className="live-field">
            <label>Duration</label>
            <div className="bulk-duration-grid">
              {DURATIONS.map((value) => (
                <button
                  key={value}
                  className={`bulk-duration-btn ${days === value ? 'active' : ''}`}
                  type="button"
                  onClick={() => setDays(value)}
                  disabled={submitting}
                >
                  <strong>{value}</strong>
                  <span>{value === 1 ? 'day' : 'days'}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="bulk-toolbar">
          <div>
            <strong>{filtered.length}</strong> client ·{' '}
            <strong>{selectedClients.length}</strong> selected · Due{' '}
            <strong>{formatPaisa(selectedDuePaisa)}</strong>
          </div>
          <div className="demo-actions">
            <button
              className="demo-btn sm"
              type="button"
              onClick={toggleAll}
              disabled={!selectable.length || submitting}
            >
              {allSelected ? 'Deselect all' : 'Select all'}
            </button>
            <button
              className="demo-btn primary"
              type="button"
              onClick={submit}
              disabled={!selectedClients.length || submitting}
            >
              <Icon name="wallet" size={15} />
              {submitting
                ? 'Recharging…'
                : `Recharge ${selectedClients.length || ''} client${
                    selectedClients.length === 1 ? '' : 's'
                  }`}
            </button>
          </div>
        </div>

        {submitting ? (
          <div className="demo-note bulk-progress-note" role="status">
            <strong>Upstream session:</strong> {progress}
            <span>
              OTP লাগলে ফোনে আসা OTP SMS forward করুন। Login শেষ হলে bulk recharge
              automatically complete হবে—এই page থেকে যাবেন না।
            </span>
          </div>
        ) : null}

        {loading ? (
          <div className="live-loading">
            <div className="live-spinner" />
            ক্লায়েন্ট লোড হচ্ছে…
          </div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : filtered.length === 0 ? (
          <div className="live-empty">এই filter-এ কোনো ক্লায়েন্ট পাওয়া যায়নি।</div>
        ) : (
          <div className="demo-table-wrap bulk-table-wrap">
            <table className="demo-table bulk-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select all clients"
                    />
                  </th>
                  <th>Client</th>
                  <th>User Name</th>
                  <th>Area</th>
                  <th>Package</th>
                  <th>Status</th>
                  <th>Due</th>
                  <th>Est. Amount</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((client) => {
                  const eligible =
                    client.hasUpstreamUuid !== false && monthlyPaisa(client) > 0;
                  const amount = amountFor(client, days);
                  return (
                    <tr key={client.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(client.id)}
                          onChange={() => toggleClient(client.id)}
                          disabled={!eligible || submitting}
                          aria-label={`Select ${client.name}`}
                        />
                      </td>
                      <td>
                        <span className="demo-cell-main">{client.name}</span>
                        <span className="demo-cell-sub">
                          Ref {client.paymentCode ?? '—'} · {client.mobile}
                        </span>
                      </td>
                      <td className="mono" data-no-translate>
                        {client.pppoeUsername ?? '—'}
                      </td>
                      <td>{client.area?.name ?? '—'}</td>
                      <td>{client.subscriptions?.[0]?.package?.name ?? '—'}</td>
                      <td>
                        <span
                          className={`demo-badge ${statusTone(
                            client.effectiveStatus ?? client.status,
                          )}`}
                        >
                          {displayStatus(client.effectiveStatus ?? client.status)}
                        </span>
                      </td>
                      <td className="amount">
                        {client.duePaisa > 0 ? formatPaisa(client.duePaisa) : '—'}
                      </td>
                      <td className="amount">
                        {amount > 0 ? (
                          formatPaisa(amount)
                        ) : (
                          <span className="demo-cell-sub">
                            {client.hasUpstreamUuid === false
                              ? 'Upstream UUID missing'
                              : 'Monthly bill set নেই'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </article>

      {result ? (
        <article className="demo-card bulk-result">
          <div className="demo-card-head">
            <div>
              <h3>Bulk Recharge Result</h3>
              <p>
                {result.created.length} completed · {result.errors.length} error ·{' '}
                {formatPaisa(result.dueAddedPaisa)} due added
              </p>
            </div>
          </div>
          {result.created.length ? (
            <div className="bulk-result-list">
              {result.created.map((item) => (
                <div key={item.jobId} className="bulk-result-row">
                  <span>{item.clientName}</span>
                  <span className="mono">{item.invoiceNumber}</span>
                  <strong>{formatPaisa(item.amountPaisa)}</strong>
                </div>
              ))}
            </div>
          ) : null}
          {result.errors.length ? (
            <div className="bulk-result-errors">
              {result.errors.map((item) => (
                <div key={item.clientId}>
                  <strong>{item.clientName}:</strong> {item.message}
                </div>
              ))}
            </div>
          ) : null}
        </article>
      ) : null}

      <div className="demo-note">
        <strong>নোট:</strong> Upstream panel-এর Bulk Recharge API-তে exact days
        পাঠানো হয়। Recharge সফল হলে amount বাকি হিসেবে invoice-এ যোগ হয়; পরে
        payment এলে প্রথমে বাকি invoice পরিশোধ হবে, তারপর অবশিষ্ট টাকা recharge
        হিসেবে গণনা হবে।
      </div>
    </>
  );
}
