'use client';

import { useCallback, useEffect, useState } from 'react';
import { ClientSearchSelect } from '@/components/client-search-select';
import { Icon } from '@/components/icon';
import { PaginationBar, type PageSize } from '@/components/pagination-bar';
import { useLiveAuth } from '@/lib/live-auth';
import type { ApiClient, ApiTicket } from '@/lib/live-api';
import {
  createTicket,
  formatDateTime,
  getAssignableStaff,
  getTicket,
  getTickets,
  getTicketStats,
  updateTicket,
} from '@/lib/live-api';

const STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  closed: 'Closed',
};
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];

export default function TicketsPage() {
  const { user } = useLiveAuth();
  const isAdmin = user?.role === 'super_admin' || user?.role === 'admin';
  const isStaff = user?.role === 'staff';
  const canCreate =
    isAdmin ||
    (user?.role === 'client' && Boolean(user.permissions.includes('tickets.client_create')));
  const canUpdate = isAdmin || isStaff;

  const [rows, setRows] = useState<ApiTicket[]>([]);
  const [stats, setStats] = useState({ open: 0, in_progress: 0, closed: 0, urgent: 0 });
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState<PageSize>(50);
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);
  const [detail, setDetail] = useState<ApiTicket | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [staff, setStaff] = useState<Array<{ id: string; name: string; loginId: string | null }>>([]);
  const [saving, setSaving] = useState(false);

  const [form, setForm] = useState({
    client: null as ApiClient | null,
    category: 'internet',
    priority: 'medium',
    description: '',
    assignedStaffId: '',
  });
  const [note, setNote] = useState('');
  const [resolutionNote, setResolutionNote] = useState('');
  const [editStatus, setEditStatus] = useState('open');
  const [editPriority, setEditPriority] = useState('medium');
  const [editAssignee, setEditAssignee] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      setPage(1);
      setDebounced(search.trim());
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    if (!canCreate) return;
    getAssignableStaff().then(setStaff).catch(() => setStaff([]));
  }, [canCreate]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (limit === 'all') {
        const collected: ApiTicket[] = [];
        let current = 1;
        let pages = 1;
        do {
          const result = await getTickets({
            status: status || undefined,
            priority: priority || undefined,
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
        const result = await getTickets({
          status: status || undefined,
          priority: priority || undefined,
          search: debounced || undefined,
          page,
          limit: Number(limit),
        });
        setRows(result.data);
        setTotal(result.total);
        setTotalPages(Math.max(1, result.totalPages));
      }
      getTicketStats().then(setStats).catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tickets load failed');
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [status, priority, debounced, page, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  async function openDetail(ticket: ApiTicket) {
    setDetailLoading(true);
    try {
      const full = await getTicket(ticket.id);
      setDetail(full);
      setEditStatus(full.status);
      setEditPriority(full.priority);
      setEditAssignee(full.assignedStaffId ?? '');
      setResolutionNote(full.resolutionNote ?? '');
      setNote('');
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Ticket load failed', error: true });
    } finally {
      setDetailLoading(false);
    }
  }

  async function submitCreate() {
    if (!form.client) {
      setToast({ message: 'Client select করুন', error: true });
      return;
    }
    if (!form.description.trim()) {
      setToast({ message: 'Description দিন', error: true });
      return;
    }
    setSaving(true);
    try {
      await createTicket({
        clientId: form.client.id,
        category: form.category,
        priority: form.priority,
        description: form.description.trim(),
        ...(form.assignedStaffId ? { assignedStaffId: form.assignedStaffId } : {}),
      });
      setCreateOpen(false);
      setForm({ client: null, category: 'internet', priority: 'medium', description: '', assignedStaffId: '' });
      setToast({ message: 'Ticket created' });
      await load();
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Ticket create failed', error: true });
    } finally {
      setSaving(false);
    }
  }

  async function saveDetail() {
    if (!detail) return;
    setSaving(true);
    try {
      await updateTicket(detail.id, {
        status: editStatus,
        ...(isAdmin ? { priority: editPriority, assignedStaffId: editAssignee || '' } : {}),
        ...(editStatus === 'closed' ? { resolutionNote } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setToast({ message: 'Ticket updated' });
      await load();
      await openDetail(detail);
    } catch (err) {
      setToast({ message: err instanceof Error ? err.message : 'Update failed', error: true });
    } finally {
      setSaving(false);
    }
  }

  if (!user) return null;

  return (
    <>
      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`} role="status">
          {toast.message}
        </div>
      ) : null}

      <div className="demo-page-head">
        <div>
          <h2>Support Tickets</h2>
          <p className="demo-page-sub">
            {isStaff ? 'আপনার assigned ticket' : 'Client complaints, assignment ও resolution'}
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={load}>
            <Icon name="trend-up" size={15} /> রিফ্রেশ
          </button>
          {canCreate ? (
            <button className="demo-btn primary" type="button" onClick={() => setCreateOpen(true)}>
              <Icon name="plus" size={15} /> New Ticket
            </button>
          ) : null}
        </div>
      </div>

      <section className="demo-stat-grid">
        {[
          ['Open', stats.open, 'amber'],
          ['In Progress', stats.in_progress, 'blue'],
          ['Closed', stats.closed, 'green'],
          ['Urgent', stats.urgent, 'red'],
        ].map(([label, value, tone]) => (
          <article className="demo-stat-card" key={String(label)}>
            <p className="demo-stat-label">{label}</p>
            <p className="demo-stat-value">{value}</p>
            <p className="demo-stat-hint">{tone}</p>
          </article>
        ))}
      </section>

      <article className="demo-card">
        <div className="demo-card-head">
          <div className="demo-toolbar">
            <div className="demo-search-input">
              <Icon name="search" size={15} />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Ticket ID, client, username বা মোবাইল…"
              />
            </div>
            <select className="demo-select" value={status} onChange={(event) => { setStatus(event.target.value); setPage(1); }}>
              <option value="">All status</option>
              <option value="open">Open</option>
              <option value="in_progress">In Progress</option>
              <option value="closed">Closed</option>
            </select>
            <select className="demo-select" value={priority} onChange={(event) => { setPriority(event.target.value); setPage(1); }}>
              <option value="">All priority</option>
              {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </div>
        </div>

        {loading ? (
          <div className="live-loading"><div className="live-spinner" /> Tickets loading…</div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : rows.length === 0 ? (
          <div className="live-empty">কোনো ticket পাওয়া যায়নি।</div>
        ) : (
          <>
            <div className="demo-table-wrap">
              <table className="demo-table">
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Client</th>
                    <th>Category</th>
                    <th>Priority</th>
                    <th>Status</th>
                    <th>Assigned</th>
                    <th>Created</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((ticket) => (
                    <tr key={ticket.id}>
                      <td className="mono" data-no-translate>{ticket.ticketId}</td>
                      <td>
                        <span className="demo-cell-main">{ticket.client?.name ?? '—'}</span>
                        <span className="demo-cell-sub">{ticket.client?.paymentCode ?? ticket.client?.mobile ?? '—'}</span>
                      </td>
                      <td>{ticket.category}</td>
                      <td><span className="demo-badge amber">{ticket.priority}</span></td>
                      <td><span className={`demo-badge ${ticket.status === 'closed' ? 'green' : ticket.status === 'in_progress' ? 'blue' : 'amber'}`}>{STATUS_LABEL[ticket.status] ?? ticket.status}</span></td>
                      <td>{ticket.assignedStaff?.name ?? 'Unassigned'}</td>
                      <td>{formatDateTime(ticket.createdAt)}</td>
                      <td><button className="demo-btn sm" type="button" onClick={() => void openDetail(ticket)}>View</button></td>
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

      {createOpen ? (
        <div className="live-modal-backdrop" onMouseDown={() => setCreateOpen(false)}>
          <div className="live-modal wide" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div><h3>New Support Ticket</h3><p>Client select করে complaint record করুন</p></div>
              <button className="live-modal-close" type="button" onClick={() => setCreateOpen(false)}><Icon name="close" size={17} /></button>
            </div>
            <div className="live-form-grid">
              <div className="live-field full">
                <label>Client *</label>
                <ClientSearchSelect value={form.client?.id ?? ''} onChange={(client) => setForm((current) => ({ ...current, client }))} />
              </div>
              <div className="live-field">
                <label>Category</label>
                <select value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))}>
                  <option value="internet">Internet</option>
                  <option value="billing">Billing</option>
                  <option value="router">Router</option>
                  <option value="speed">Slow Speed</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="live-field">
                <label>Priority</label>
                <select value={form.priority} onChange={(event) => setForm((current) => ({ ...current, priority: event.target.value }))}>
                  {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
                </select>
              </div>
              <div className="live-field">
                <label>Assign Staff</label>
                <select value={form.assignedStaffId} onChange={(event) => setForm((current) => ({ ...current, assignedStaffId: event.target.value }))}>
                  <option value="">Unassigned</option>
                  {staff.map((item) => <option key={item.id} value={item.id}>{item.name}{item.loginId ? ` (@${item.loginId})` : ''}</option>)}
                </select>
              </div>
              <div className="live-field full">
                <label>Description *</label>
                <textarea rows={4} value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} />
              </div>
            </div>
            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={() => setCreateOpen(false)}>Cancel</button>
              <button className="demo-btn primary" type="button" disabled={saving} onClick={() => void submitCreate()}>{saving ? 'Saving…' : 'Create Ticket'}</button>
            </div>
          </div>
        </div>
      ) : null}

      {detail ? (
        <div className="live-modal-backdrop" onMouseDown={() => setDetail(null)}>
          <div className="live-modal wide" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div>
                <h3>{detail.ticketId} · {detail.client?.name}</h3>
                <p>{detail.category} · {detail.client?.paymentCode ?? detail.client?.mobile}</p>
              </div>
              <button className="live-modal-close" type="button" onClick={() => setDetail(null)}><Icon name="close" size={17} /></button>
            </div>
            {detailLoading ? <div className="live-loading"><div className="live-spinner" /> Loading…</div> : (
              <>
                <div className="profile-section">
                  <h4>Complaint</h4>
                  <p style={{ margin: 0, fontSize: '0.75rem', lineHeight: 1.55 }}>{detail.description}</p>
                  <div className="profile-row"><span className="profile-label">Created</span><span className="profile-value">{formatDateTime(detail.createdAt)}</span></div>
                  <div className="profile-row"><span className="profile-label">Assigned</span><span className="profile-value">{detail.assignedStaff?.name ?? 'Unassigned'}</span></div>
                </div>

                {canUpdate ? (
                  <div className="live-form-grid" style={{ marginTop: 14 }}>
                    <div className="live-field">
                      <label>Status</label>
                      <select value={editStatus} onChange={(event) => setEditStatus(event.target.value)} disabled={detail.status === 'closed' && !isAdmin}>
                        <option value="open">Open</option>
                        <option value="in_progress">In Progress</option>
                        <option value="closed">Closed</option>
                      </select>
                    </div>
                    {isAdmin ? (
                      <>
                        <div className="live-field">
                          <label>Priority</label>
                          <select value={editPriority} onChange={(event) => setEditPriority(event.target.value)}>
                            {PRIORITIES.map((item) => <option key={item} value={item}>{item}</option>)}
                          </select>
                        </div>
                        <div className="live-field">
                          <label>Assign Staff</label>
                          <select value={editAssignee} onChange={(event) => setEditAssignee(event.target.value)}>
                            <option value="">Unassigned</option>
                            {staff.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                          </select>
                        </div>
                      </>
                    ) : null}
                    <div className="live-field full">
                      <label>Resolution Note</label>
                      <textarea rows={2} value={resolutionNote} onChange={(event) => setResolutionNote(event.target.value)} />
                    </div>
                    <div className="live-field full">
                      <label>Add Progress Note</label>
                      <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="কী পদক্ষেপ নেওয়া হয়েছে…" />
                    </div>
                  </div>
                ) : null}

                <div className="profile-section" style={{ marginTop: 14 }}>
                  <h4>History</h4>
                  {(detail.notes ?? []).length === 0 ? <p className="demo-cell-sub">No notes yet.</p> : null}
                  {(detail.notes ?? []).map((item) => (
                    <div className="profile-row" key={item.id}>
                      <span className="profile-label">{item.author?.name ?? 'System'} · {formatDateTime(item.createdAt)}</span>
                      <span className="profile-value">{item.body}</span>
                    </div>
                  ))}
                </div>

                <div className="live-form-actions">
                  <button className="demo-btn" type="button" onClick={() => setDetail(null)}>Close</button>
                  {canUpdate ? <button className="demo-btn primary" type="button" disabled={saving} onClick={() => void saveDetail()}>{saving ? 'Saving…' : 'Save Update'}</button> : null}
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
