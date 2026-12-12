'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ClientBillImportModal } from '@/components/client-bill-import-modal';
import { ClientFormModal } from '@/components/client-form-modal';
import { ClientHistoryModal } from '@/components/client-history-modal';
import { ClientPasswordModal } from '@/components/client-password-modal';
import { ClientProfileModal } from '@/components/client-profile-modal';
import { PackageChangeModal } from '@/components/package-change-modal';
import { Icon } from '@/components/icon';
import type { PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import { beginImpersonation } from '@/lib/impersonation';
import type {
  ApiArea,
  ApiAreaSummary,
  ApiClient,
  ApiPackage,
  ClientDeletionRequestRecord,
  ClientStats,
} from '@/lib/live-api';
import {
  displayStatus,
  formatDate,
  formatPaisa,
  getAreas,
  getAreaSummary,
  getClients,
  getClientDeletionRequests,
  getClientStats,
  getCollectionReport,
  getDueReport,
  getPackages,
  approveClientDeletion,
  deleteClient,
  impersonateClient,
  provisionClientUpstream,
  rejectClientDeletion,
  requestClientDeletion,
  revealClient,
  statusTone,
} from '@/lib/live-api';

const DEFAULT_LIMIT = 15;
const PAGE_SIZES: PageSize[] = [15, 30, 50, 100, 'all'];
const STATUS_TABS = [
  { label: 'All', value: '' },
  { label: 'Active', value: 'active' },
  { label: 'Expired', value: 'expired' },
  { label: 'Inactive', value: 'inactive' },
  { label: 'Free', value: 'free' },
  { label: 'Archive', value: 'archived' },
];

interface Summary {
  total: number;
  active: number;
  due: number;
  collected: number;
}

interface RevealState {
  client: ApiClient;
  field: 'pppoe' | 'nid';
  value: string;
  loading: boolean;
  error: string;
  expired: boolean;
}

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join('');
}

export default function LiveClientsPage() {
  const { user } = useLiveAuth();
  const [clients, setClients] = useState<ApiClient[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(DEFAULT_LIMIT);
  const [pageDraft, setPageDraft] = useState('1');
  const [status, setStatus] = useState('');
  const [areaId, setAreaId] = useState('');
  const [online, setOnline] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [areas, setAreas] = useState<ApiArea[]>([]);
  const [areaSummary, setAreaSummary] = useState<ApiAreaSummary | null>(null);
  const [packages, setPackages] = useState<ApiPackage[]>([]);
  const [summary, setSummary] = useState<Summary>({
    total: 0,
    active: 0,
    due: 0,
    collected: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [formMode, setFormMode] = useState<'add' | 'edit' | null>(null);
  const [editing, setEditing] = useState<ApiClient | null>(null);
  const [reveal, setReveal] = useState<RevealState | null>(null);
  const [stats, setStats] = useState<ClientStats | null>(null);
  const [profileClient, setProfileClient] = useState<ApiClient | null>(null);
  const [historyClient, setHistoryClient] = useState<ApiClient | null>(null);
  const [passwordClient, setPasswordClient] = useState<ApiClient | null>(null);
  const [packageClient, setPackageClient] = useState<ApiClient | null>(null);
  const [impersonating, setImpersonating] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [billModal, setBillModal] = useState(false);
  const [deletionRequests, setDeletionRequests] = useState<ClientDeletionRequestRecord[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<ApiClient | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [requestBusy, setRequestBusy] = useState<string | null>(null);
  const [showDeletionHistory, setShowDeletionHistory] = useState(false);

  const canView = user?.permissions.includes('clients.view') ?? false;
  const canCreate = user?.permissions.includes('clients.create') ?? false;
  const canEdit = user?.permissions.includes('clients.edit') ?? false;
  const canImpersonate =
    user?.role === 'super_admin' || user?.role === 'admin';
  const canRevealPppoe =
    user?.permissions.includes('clients.reveal_credentials') ?? false;
  const canRevealNid = user?.permissions.includes('clients.view_nid') ?? false;
  const canRequestPackage = user?.permissions.includes('package_change.request') ?? false;
  const canDelete = user?.permissions.includes('clients.delete') ?? false;
  const canRequestDelete =
    user?.permissions.includes('clients.request_delete') ?? false;

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(search.trim());
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    setPageDraft(String(page));
  }, [page]);

  useEffect(() => {
    Promise.allSettled([
      getAreas(),
      getPackages(),
      getAreaSummary(),
      getClientStats(areaId || undefined),
    ]).then(([areaResult, packageResult, summaryResult, statsResult]) => {
      if (areaResult.status === 'fulfilled') setAreas(areaResult.value);
      if (packageResult.status === 'fulfilled') setPackages(packageResult.value);
      if (summaryResult.status === 'fulfilled') setAreaSummary(summaryResult.value);
      if (statsResult.status === 'fulfilled') setStats(statsResult.value);
    });
  }, [reloadKey, areaId]);

  useEffect(() => {
    if (!canDelete) {
      setDeletionRequests([]);
      return;
    }
    getClientDeletionRequests('all')
      .then(setDeletionRequests)
      .catch(() => setDeletionRequests([]));
  }, [canDelete, reloadKey]);

  useEffect(() => {
    if (!user) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('add') === '1' && canCreate) {
      setEditing(null);
      setFormMode('add');
      window.history.replaceState({}, '', '/clients');
    }
  }, [user, canCreate]);

  const loadClients = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (limit === 'all') {
        const collected: ApiClient[] = [];
        let current = 1;
        let pages = 1;
        do {
          const result = await getClients({
            page: current,
            limit: 500,
            status: status || undefined,
            areaId: areaId || undefined,
            online: online || undefined,
            search: debouncedSearch || undefined,
          });
          collected.push(...result.data);
          pages = Math.max(1, result.totalPages);
          if (current === 1) setTotal(result.total);
          current += 1;
        } while (current <= pages);
        setClients(collected);
        setTotalPages(1);
      } else {
        const result = await getClients({
          page,
          limit: Number(limit),
          status: status || undefined,
          areaId: areaId || undefined,
          online: online || undefined,
          search: debouncedSearch || undefined,
        });
        const nextTotalPages = Math.max(1, result.totalPages);
        setClients(result.data);
        setTotal(result.total);
        setTotalPages(nextTotalPages);
        if (page > nextTotalPages) setPage(nextTotalPages);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ক্লায়েন্ট লিস্ট লোড করা যায়নি');
      setClients([]);
    } finally {
      setLoading(false);
    }
  }, [page, limit, status, areaId, online, debouncedSearch, reloadKey]);

  useEffect(() => {
    loadClients();
  }, [loadClients]);

  useEffect(() => {
    let active = true;

    Promise.allSettled([
      getClients({ limit: 1 }),
      getClients({ status: 'active', limit: 1 }),
      getDueReport(),
      getCollectionReport(),
    ]).then((results) => {
      if (!active) return;
      const value = (index: number, fallback: any) => {
        const result = results[index];
        return result && result.status === 'fulfilled' ? result.value : fallback;
      };
      setSummary({
        total: value(0, { total: 0 }).total ?? 0,
        active: value(1, { total: 0 }).total ?? 0,
        due: value(2, { totalDuePaisa: 0 }).totalDuePaisa ?? 0,
        collected: value(3, { totalPaisa: 0 }).totalPaisa ?? 0,
      });
    });

    return () => {
      active = false;
    };
  }, [reloadKey]);

  useEffect(() => {
    if (!reveal || reveal.loading || reveal.error || reveal.expired || !reveal.value) return;
    const timer = setTimeout(() => {
      setReveal((current) =>
        current ? { ...current, value: '••••••••', expired: true } : null,
      );
    }, 30000);
    return () => clearTimeout(timer);
  }, [reveal]);

  function openAdd() {
    setEditing(null);
    setFormMode('add');
  }

  function openEdit(client: ApiClient) {
    setEditing(client);
    setFormMode('edit');
  }

  function openDelete(client: ApiClient) {
    setDeleteTarget(client);
    setDeleteReason('');
  }

  async function submitDelete() {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true);
    try {
      if (canDelete) {
        await deleteClient(deleteTarget.id);
        setToast({ message: `${deleteTarget.name} Archive-এ পাঠানো হয়েছে` });
      } else {
        const result = await requestClientDeletion(deleteTarget.id, deleteReason);
        setToast({
          message: result.alreadyPending
            ? 'এই client-এর deletion request আগেই pending আছে'
            : 'Deletion request Admin/Super Admin-এর কাছে পাঠানো হয়েছে',
        });
      }
      setDeleteTarget(null);
      setDeleteReason('');
      setReloadKey((value) => value + 1);
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Delete request ব্যর্থ',
        error: true,
      });
    } finally {
      setDeleteBusy(false);
    }
  }

  async function onProvisionUpstream(client: ApiClient) {
    try {
      await provisionClientUpstream(client.id);
      setToast({ message: `${client.name} upstream-এ তৈরি হয়েছে` });
      setReloadKey((value) => value + 1);
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Upstream provisioning ব্যর্থ',
        error: true,
      });
    }
  }

  async function reviewDeletion(requestId: string, action: 'approve' | 'reject') {
    if (requestBusy) return;
    setRequestBusy(requestId);
    try {
      if (action === 'approve') {
        await approveClientDeletion(requestId);
        setToast({ message: 'Client Archive-এ পাঠানো হয়েছে' });
      } else {
        await rejectClientDeletion(requestId);
        setToast({ message: 'Deletion request বাতিল করা হয়েছে' });
      }
      setReloadKey((value) => value + 1);
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'Request review ব্যর্থ',
        error: true,
      });
    } finally {
      setRequestBusy(null);
    }
  }

  function tabCount(value: string): number | null {
    if (!stats) return null;
    switch (value) {
      case '':
        return stats.total;
      case 'active':
        return stats.active;
      case 'expired':
        return stats.expired;
      case 'inactive':
        return stats.inactive;
      case 'free':
        return stats.free;
      case 'archived':
        return stats.archived;
      default:
        return null;
    }
  }

  async function onLoginAsClient(client: ApiClient) {
    if (!canImpersonate || impersonating) return;
    setImpersonating(client.id);
    try {
      const result = await impersonateClient(client.id);
      beginImpersonation(result);
    } catch (err) {
      setToast({
        message:
          err instanceof Error ? err.message : 'Client হিসেবে লগইন করা যায়নি',
        error: true,
      });
      setImpersonating(null);
    }
  }

  async function openReveal(client: ApiClient, field: 'pppoe' | 'nid') {
    setReveal({
      client,
      field,
      value: '',
      loading: true,
      error: '',
      expired: false,
    });

    try {
      const result = await revealClient(client.id, field);
      setReveal((current) =>
        current && current.client.id === client.id
          ? { ...current, value: result.value, loading: false }
          : current,
      );
    } catch (err) {
      setReveal((current) =>
        current && current.client.id === client.id
          ? {
              ...current,
              loading: false,
              error: err instanceof Error ? err.message : 'Reveal করা যায়নি',
            }
          : current,
      );
    }
  }

  async function copyReveal() {
    if (!reveal?.value || reveal.expired) return;
    try {
      await navigator.clipboard.writeText(reveal.value);
      setToast({ message: 'কপি হয়েছে' });
    } catch {
      setToast({ message: 'কপি করা যায়নি', error: true });
    }
  }

  const rowsPerPage = limit === 'all' ? total : Number(limit) || 10;
  const start = total === 0 ? 0 : limit === 'all' ? 1 : (page - 1) * rowsPerPage + 1;
  const end = limit === 'all' ? total : Math.min(page * rowsPerPage, total);

  function commitPage() {
    const parsed = Number(pageDraft);
    if (!Number.isFinite(parsed) || parsed < 1) {
      setPageDraft(String(page));
      return;
    }
    const next = Math.min(Math.max(1, Math.trunc(parsed)), totalPages);
    setPage(next);
    setPageDraft(String(next));
  }

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>ক্লায়েন্ট</h2>
          <p className="demo-page-sub">
            লাইভ ক্লায়েন্ট, প্যাকেজ, এরিয়া ও বাকি — সরাসরি ডেটাবেস থেকে
          </p>
        </div>
        <div className="demo-actions">
          {canView ? (
            <button
              className="demo-btn ghost"
              type="button"
              onClick={() => setBillModal(true)}
            >
              <Icon name="download" size={15} />
              Import / Export
            </button>
          ) : null}
          <button
            className="demo-btn ghost"
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
          {canCreate ? (
            <button className="demo-btn primary" type="button" onClick={openAdd}>
              <Icon name="plus" size={15} />
              নতুন ক্লায়েন্ট
            </button>
          ) : null}
        </div>
      </div>

      <section className="demo-stat-grid">
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon orange">
              <Icon name="users" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Total Clients</p>
          <p className="demo-stat-value">{summary.total}</p>
          <p className="demo-stat-hint">ডেটাবেসে মোট</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon green">
              <Icon name="wifi" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Active</p>
          <p className="demo-stat-value">{summary.active}</p>
          <p className="demo-stat-hint">
            {summary.total > 0
              ? `${Math.round((summary.active / summary.total) * 100)}% of total`
              : 'কোনো ক্লায়েন্ট নেই'}
          </p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon red">
              <Icon name="wallet" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Outstanding Due</p>
          <p className="demo-stat-value">{formatPaisa(summary.due)}</p>
          <p className="demo-stat-hint">সব invoice মিলিয়ে</p>
        </article>
        <article className="demo-stat-card">
          <div className="demo-stat-top">
            <div className="demo-stat-icon blue">
              <Icon name="trend-up" size={19} />
            </div>
          </div>
          <p className="demo-stat-label">Collected</p>
          <p className="demo-stat-value">{formatPaisa(summary.collected)}</p>
          <p className="demo-stat-hint">Verified payments</p>
        </article>
      </section>

      <article className="demo-card" style={{ marginBottom: 16 }}>
        <div className="demo-card-head">
          <div>
            <h3 style={{ margin: 0 }}>Network Overview</h3>
            <p className="demo-cell-sub" style={{ margin: 0 }}>
              Upstream থেকে সর্বশেষ সিঙ্ক — Online Status প্রায় ২ মিনিটে একবার আপডেট হয়
              {areaSummary?.capturedAt ? ` · সর্বশেষ: ${formatDate(areaSummary.capturedAt)}` : ''}
            </p>
          </div>
        </div>
        <div className="demo-table-wrap">
          <table className="demo-table">
            <thead>
              <tr>
                <th>AREA NAME</th>
                <th>TOTAL</th>
                <th>ACTIVE</th>
                <th>ONLINE</th>
                <th>OFFLINE</th>
                <th>EXPIRED</th>
                <th>INACTIVE</th>
              </tr>
            </thead>
            <tbody>
              {!areaSummary || areaSummary.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="live-table-muted">
                    এখনো কোনো Network Overview ডেটা নেই — Refresh চাপুন
                  </td>
                </tr>
              ) : (
                <>
                  {areaSummary.rows.map((row) => {
                    const pickArea = () => {
                      if (row.areaId) setAreaId(row.areaId);
                      setPage(1);
                    };
                    return (
                      <tr key={`${row.areaId ?? row.areaName}`}>
                        <td
                          className="demo-cell-main"
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            pickArea();
                            setStatus('');
                            setOnline('');
                          }}
                        >
                          {row.areaName}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus(''); setOnline(''); }}>
                          {row.total}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus('active'); setOnline(''); }}>
                          {row.active}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus(''); setOnline('true'); }}>
                          {row.online}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus(''); setOnline('false'); }}>
                          {row.offline}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus('expired'); setOnline(''); }}>
                          {row.expired}
                        </td>
                        <td style={{ cursor: 'pointer' }} onClick={() => { pickArea(); setStatus('inactive'); setOnline(''); }}>
                          {row.inactive}
                        </td>
                      </tr>
                    );
                  })}
                  <tr style={{ fontWeight: 700, borderTop: '2px solid rgba(0,0,0,0.08)' }}>
                    <td>Network Total</td>
                    <td>{areaSummary.totals.total}</td>
                    <td>{areaSummary.totals.active}</td>
                    <td>{areaSummary.totals.online}</td>
                    <td>{areaSummary.totals.offline}</td>
                    <td>{areaSummary.totals.expired}</td>
                    <td>{areaSummary.totals.inactive}</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>
        </div>
        {online || status ? (
          <div className="demo-toolbar" style={{ marginTop: 8 }}>
            <span className="demo-cell-sub">
              ফিল্টার: {online === 'true' ? 'ONLINE' : online === 'false' ? 'OFFLINE' : status.toUpperCase() || 'ALL'}
            </span>
            <button
              className="demo-btn ghost"
              type="button"
              onClick={() => {
                setOnline('');
                setStatus('');
                setAreaId('');
                setPage(1);
              }}
            >
              <Icon name="x" size={14} /> ফিল্টার মুছুন
            </button>
          </div>
        ) : null}
      </article>

      {canDelete && deletionRequests.length ? (
        <article className="demo-card deletion-requests-card">
          <div className="demo-card-head">
            <div>
              <h3>Deletion Requests</h3>
              <p>Staff requests approve বা reject করুন; approved client Archive-এ যাবে।</p>
            </div>
            <button
              className="demo-btn ghost sm"
              type="button"
              onClick={() => setShowDeletionHistory((value) => !value)}
            >
              {showDeletionHistory ? 'Hide history' : 'Show history'}
            </button>
          </div>
          <div className="deletion-request-list">
            {deletionRequests
              .filter((request) => request.status === 'pending' || showDeletionHistory)
              .slice(0, 20)
              .map((request) => (
                <div className="deletion-request-row" key={request.id}>
                  <div className="deletion-request-main">
                    <strong>{request.client.name}</strong>{' '}
                    <span className="mono">
                      {request.client.paymentCode ?? request.client.publicId}
                    </span>
                    <span className="demo-cell-sub">
                      {request.client.area?.name ?? '—'} · Requested by{' '}
                      {request.requestedBy.name}
                      {request.requestedBy.role?.name
                        ? ` (${request.requestedBy.role.name})`
                        : ''}
                    </span>
                    {request.reason ? (
                      <span className="deletion-request-reason">{request.reason}</span>
                    ) : null}
                  </div>
                  <div className="deletion-request-actions">
                    {request.status === 'pending' ? (
                      <>
                        <button
                          className="demo-btn danger sm"
                          type="button"
                          disabled={requestBusy === request.id}
                          onClick={() => reviewDeletion(request.id, 'reject')}
                        >
                          Reject
                        </button>
                        <button
                          className="demo-btn primary sm"
                          type="button"
                          disabled={requestBusy === request.id}
                          onClick={() => reviewDeletion(request.id, 'approve')}
                        >
                          Approve & Archive
                        </button>
                      </>
                    ) : (
                      <span className="demo-cell-sub">
                        {displayStatus(request.status)}
                        {request.approvedBy ? ` by ${request.approvedBy.name}` : ''}
                      </span>
                    )}
                  </div>
                </div>
              ))}
          </div>
        </article>
      ) : null}

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar">
            <div className="demo-search-input">
              <Icon name="search" size={15} />
              <input
                placeholder="নাম, Reference, Username বা মোবাইল…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
            <select
              className="demo-select"
              value={areaId}
              onChange={(event) => {
                setAreaId(event.target.value);
                setPage(1);
              }}
              aria-label="Area"
            >
              <option value="">সব এরিয়া</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
            {search || areaId || status ? (
              <button
                className="demo-btn ghost"
                type="button"
                onClick={() => {
                  setSearch('');
                  setAreaId('');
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
            {STATUS_TABS.map((tab) => {
              const count = tabCount(tab.value);
              return (
                <button
                  key={tab.value}
                  className={`demo-tab ${status === tab.value ? 'active' : ''}`}
                  type="button"
                  onClick={() => {
                    setStatus(tab.value);
                    setPage(1);
                  }}
                >
                  {tab.label}
                  {count !== null ? <span className="tab-count">{count}</span> : null}
                </button>
              );
            })}
          </div>
        </div>

        {loading ? (
          <div className="live-loading">
            <div className="live-spinner" />
            ক্লায়েন্ট লোড হচ্ছে…
          </div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : clients.length === 0 ? (
          <div className="live-empty">
            <p style={{ margin: '0 0 12px' }}>কোনো ক্লায়েন্ট পাওয়া যায়নি।</p>
            {canCreate ? (
              <button className="demo-btn primary" type="button" onClick={openAdd}>
                <Icon name="plus" size={14} /> প্রথম ক্লায়েন্ট যোগ করুন
              </button>
            ) : null}
          </div>
        ) : (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table client-list-table">
                <thead>
                  <tr>
                    <th>Client</th>
                    <th>Reference</th>
                    <th>User Name</th>
                    <th>Area</th>
                    <th>Package</th>
                    <th>Monthly Bill</th>
                    <th>Status</th>
                    <th>Due</th>
                    <th>Expiry</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {clients.map((client) => {
                    const subscription = client.subscriptions?.[0];
                    const monthlyBillPaisa =
                      client.billingProfile?.monthlyAmountOverride ??
                      subscription?.package?.localPrice ??
                      0;
                    return (
                      <tr key={client.id}>
                        <td>
                          <div className="live-client-name">
                            <span className="demo-avatar-sm">
                              {client.photoPath ? (
                                <img src={client.photoPath} alt="" />
                              ) : (
                                initials(client.name)
                              )}
                            </span>
                            <div>
                              <div className="client-name-line">
                                <button
                                  className="client-name-button"
                                  type="button"
                                  onClick={() => setProfileClient(client)}
                                  title="Client Profile"
                                >
                                  {client.name}
                                </button>
                                <button
                                  className="demo-btn sm history-btn"
                                  type="button"
                                  title="Recharge history"
                                  onClick={() => setHistoryClient(client)}
                                >
                                  <Icon name="clock" size={12} />
                                  History
                                </button>
                              </div>
                              <span className="demo-cell-sub">{client.mobile}</span>
                            </div>
                          </div>
                        </td>
                        <td className="mono" data-no-translate>
                          {client.paymentCode ?? '—'}
                        </td>
                        <td className="mono" data-no-translate>
                          {client.pppoeUsername ?? '—'}
                        </td>
                        <td>{client.area?.name ?? '—'}</td>
                        <td>{subscription?.package?.name ?? '—'}</td>
                        <td className="amount">
                          {monthlyBillPaisa > 0 ? formatPaisa(monthlyBillPaisa) : '—'}
                        </td>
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
                        <td>{formatDate(subscription?.expireAt)}</td>
                        <td>
                          <select
                            className="demo-select action-select"
                            value=""
                            aria-label={`Actions for ${client.name}`}
                            onChange={(event) => {
                              const action = event.target.value;
                              event.target.value = '';
                              if (action === 'profile') setProfileClient(client);
                              else if (action === 'package') setPackageClient(client);
                              else if (action === 'edit') openEdit(client);
                              else if (action === 'login') void onLoginAsClient(client);
                              else if (action === 'password') setPasswordClient(client);
                              else if (action === 'pppoe') openReveal(client, 'pppoe');
                              else if (action === 'nid') openReveal(client, 'nid');
                              else if (action === 'delete') openDelete(client);
                              else if (action === 'provision') void onProvisionUpstream(client);
                            }}
                          >
                            <option value="">Actions</option>
                            <option value="profile">Profile</option>
                            {canRequestPackage ? (
                              <option value="package">Change Package</option>
                            ) : null}
                            {canEdit ? <option value="edit">Edit</option> : null}
                            {canImpersonate ? <option value="login">Login as Client</option> : null}
                            {canEdit ? <option value="password">Reset Password</option> : null}
                            {canRevealPppoe && client.hasPppoePassword ? (
                              <option value="pppoe">Reveal PPPoE</option>
                            ) : null}
                            {canRevealNid && client.hasNid ? (
                              <option value="nid">Reveal NID</option>
                            ) : null}
                            {canImpersonate && !client.hasUpstreamUuid ? (
                              <option value="provision">Provision Upstream</option>
                            ) : null}
                            {client.status !== 'archived' && (canDelete || canRequestDelete) ? (
                              <option value="delete">
                                {canDelete ? 'Delete (Archive)' : 'Request Delete'}
                              </option>
                            ) : null}
                          </select>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="demo-pagination clients-pagination">
              <span>
                Showing {start}–{end} of {total} clients
              </span>
              <div className="demo-pagination-actions">
                <label className="page-size-control">
                  <span>Rows</span>
                  <select
                    className="demo-select"
                    value={String(limit)}
                    onChange={(event) => {
                      setLimit(
                        event.target.value === 'all'
                          ? 'all'
                          : Number(event.target.value),
                      );
                      setPage(1);
                    }}
                    aria-label="Clients per page"
                  >
                    {PAGE_SIZES.map((size) => (
                      <option key={String(size)} value={String(size)}>
                        {size === 'all' ? 'All' : size}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  className="demo-page-btn"
                  type="button"
                  disabled={limit === 'all' || page <= 1}
                  onClick={() => setPage((current) => Math.max(1, current - 1))}
                >
                  Previous
                </button>
                <span className="page-jump-control">
                  <span>Page</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={pageDraft}
                    disabled={limit === 'all'}
                    onChange={(event) =>
                      setPageDraft(event.target.value.replace(/[^0-9]/g, ''))
                    }
                    onBlur={commitPage}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                    aria-label="Jump to page"
                  />
                  <span>/ {totalPages}</span>
                </span>
                <button
                  className="demo-page-btn"
                  type="button"
                  disabled={limit === 'all' || page >= totalPages}
                  onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
                >
                  Next
                </button>
              </div>
            </div>
          </>
        )}
      </article>

      <div className="demo-note">
        <strong>নোট:</strong> Staff-এর কোনো area restriction নেই — সব এরিয়া দেখতে
        পারবে। PPPoE/NID reveal করলে প্রতিটি action audit log-এ যাবে এবং ৩০ সেকেন্ড
        পর auto-hide হবে।
      </div>

      {billModal ? (
        <ClientBillImportModal
          canImport={canEdit}
          onClose={() => setBillModal(false)}
          onApplied={(message) => {
            setToast({ message });
            setReloadKey((key) => key + 1);
          }}
        />
      ) : null}

      {formMode ? (
        <ClientFormModal
          key={`${formMode}-${editing?.id ?? 'new'}`}
          mode={formMode}
          client={editing}
          areas={areas}
          packages={packages}
          onClose={() => {
            setFormMode(null);
            setEditing(null);
          }}
          onSaved={(message) => {
            setFormMode(null);
            setEditing(null);
            setToast({ message });
            setReloadKey((key) => key + 1);
          }}
        />
      ) : null}

      {reveal ? (
        <div
          className="live-modal-backdrop"
          onMouseDown={() => setReveal(null)}
        >
          <div
            className="live-modal"
            style={{ maxWidth: 460 }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="live-modal-head">
              <div>
                <h3>
                  {reveal.field === 'pppoe' ? 'PPPoE পাসওয়ার্ড' : 'NID নম্বর'}
                </h3>
                <p>
                  {reveal.client.name} · Ref {reveal.client.paymentCode ?? '—'}
                </p>
              </div>
              <button
                className="live-modal-close"
                type="button"
                onClick={() => setReveal(null)}
              >
                <Icon name="close" size={17} />
              </button>
            </div>

            {reveal.loading ? (
              <div className="live-loading" style={{ minHeight: 120 }}>
                <div className="live-spinner" />
                Reveal হচ্ছে…
              </div>
            ) : reveal.error ? (
              <div className="live-error">{reveal.error}</div>
            ) : (
              <>
                <div className="live-reveal-value">{reveal.value}</div>
                <p className="live-reveal-note">
                  {reveal.expired
                    ? '৩০ সেকেন্ড শেষ — আবার Reveal করুন।'
                    : '৩০ সেকেন্ড পর স্বয়ংক্রিয়ভাবে hide হবে। প্রতিটি reveal audit log-এ সংরক্ষিত হচ্ছে।'}
                </p>
                <div className="live-form-actions">
                  {!reveal.expired ? (
                    <button className="demo-btn" type="button" onClick={copyReveal}>
                      <Icon name="download" size={13} />
                      কপি
                    </button>
                  ) : null}
                  <button
                    className="demo-btn primary"
                    type="button"
                    onClick={() => setReveal(null)}
                  >
                    বন্ধ করুন
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {profileClient ? (
        <ClientProfileModal
          client={profileClient}
          canEdit={canEdit}
          canImpersonate={canImpersonate}
          canRevealPppoe={canRevealPppoe}
          canRevealNid={canRevealNid}
          onClose={() => setProfileClient(null)}
          onEdit={() => {
            const target = profileClient;
            setProfileClient(null);
            openEdit(target);
          }}
          onHistory={() => {
            const target = profileClient;
            setProfileClient(null);
            setHistoryClient(target);
          }}
          onLogin={() => {
            const target = profileClient;
            setProfileClient(null);
            void onLoginAsClient(target);
          }}
          onResetPassword={() => {
            const target = profileClient;
            setProfileClient(null);
            setPasswordClient(target);
          }}
          onReveal={(field) => {
            const target = profileClient;
            setProfileClient(null);
            void openReveal(target, field);
          }}
        />
      ) : null}

      {historyClient ? (
        <ClientHistoryModal
          client={historyClient}
          onClose={() => setHistoryClient(null)}
        />
      ) : null}

      {passwordClient ? (
        <ClientPasswordModal
          client={passwordClient}
          onClose={() => setPasswordClient(null)}
          onSaved={(message) => {
            setToast({ message });
          }}
        />
      ) : null}

      {packageClient ? (
        <PackageChangeModal
          clientId={packageClient.id}
          onClose={() => setPackageClient(null)}
          onSaved={(message) => {
            setPackageClient(null);
            setToast({ message });
          }}
        />
      ) : null}

      {deleteTarget ? (
        <div
          className="live-modal-backdrop"
          onMouseDown={() => (!deleteBusy ? setDeleteTarget(null) : null)}
        >
          <div
            className="live-modal"
            style={{ maxWidth: 480 }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="live-modal-head">
              <div>
                <h3>{canDelete ? 'Client Archive করুন' : 'Deletion Request পাঠান'}</h3>
                <p>
                  {deleteTarget.name} · Ref {deleteTarget.paymentCode ?? '—'}
                </p>
              </div>
              <button
                className="live-modal-close"
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
              >
                <Icon name="close" size={17} />
              </button>
            </div>
            <p className="live-reveal-note" style={{ marginTop: 0 }}>
              {canDelete
                ? 'Client Archive list-এ যাবে; invoice, payment ও recharge history অক্ষত থাকবে।'
                : 'Admin/Super Admin approve করলে client Archive list-এ যাবে।'}
            </p>
            {!canDelete ? (
              <div className="live-field">
                <label htmlFor="delete-reason">কারণ (ঐচ্ছিক)</label>
                <textarea
                  id="delete-reason"
                  rows={3}
                  value={deleteReason}
                  onChange={(event) => setDeleteReason(event.target.value)}
                  placeholder="কেন এই client delete/archive করা দরকার…"
                />
              </div>
            ) : null}
            <div className="live-form-actions">
              <button
                className="demo-btn"
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
              >
                Cancel
              </button>
              <button
                className="demo-btn danger"
                type="button"
                disabled={deleteBusy}
                onClick={() => void submitDelete()}
              >
                {deleteBusy
                  ? 'Processing…'
                  : canDelete
                    ? 'Archive করুন'
                    : 'Request পাঠান'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`}>{toast.message}</div>
      ) : null}
    </>
  );
}
