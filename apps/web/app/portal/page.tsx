'use client';

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { PackageChangeModal } from '@/components/package-change-modal';
import { useLiveAuth } from '@/lib/live-auth';
import type {
  ApiInvoice,
  ApiPayment,
  PortalPaymentAccount,
  PortalPaymentMethods,
  PortalSummary,
  PackageChangeRequestRecord,
} from '@/lib/live-api';
import {
  displayStatus,
  formatDate,
  formatDateTime,
  formatPaisa,
  getPortalInvoices,
  getPortalPaymentMethods,
  getPortalPayments,
  getPortalSummary,
  getPackageChanges,
  createTicket,
  statusTone,
  submitPortalPayment,
} from '@/lib/live-api';

export default function ClientPortalPage() {
  const { user } = useLiveAuth();
  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [invoices, setInvoices] = useState<ApiInvoice[]>([]);
  const [payments, setPayments] = useState<ApiPayment[]>([]);
  const [methods, setMethods] = useState<PortalPaymentMethods | null>(null);
  const [packageRequests, setPackageRequests] = useState<PackageChangeRequestRecord[]>([]);
  const [packageOpen, setPackageOpen] = useState(false);
  const [ticketOpen, setTicketOpen] = useState(false);
  const [ticketSaving, setTicketSaving] = useState(false);
  const [ticketError, setTicketError] = useState('');
  const [ticketForm, setTicketForm] = useState({
    category: 'internet',
    priority: 'medium',
    description: '',
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [payInvoice, setPayInvoice] = useState<ApiInvoice | null>(null);
  const [selectedAccount, setSelectedAccount] = useState('');
  const [referenceCode, setReferenceCode] = useState('');
  const [sender, setSender] = useState('');
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const results = await Promise.allSettled([
      getPortalSummary(),
      getPortalInvoices(),
      getPortalPayments(),
      getPortalPaymentMethods(),
      getPackageChanges({ page: 1, limit: 20 }),
    ]);

    if (results[0].status === 'fulfilled') {
      setSummary(results[0].value);
    } else {
      const reason =
        results[0].reason instanceof Error
          ? results[0].reason.message
          : 'এই অ্যাকাউন্টের সাথে কোনো ক্লায়েন্ট প্রোফাইল যুক্ত নেই।';
      setError(reason);
    }

    if (results[1].status === 'fulfilled') setInvoices(results[1].value);
    if (results[2].status === 'fulfilled') setPayments(results[2].value);
    if (results[3].status === 'fulfilled') setMethods(results[3].value);
    if (results[4].status === 'fulfilled') setPackageRequests(results[4].value.data);

    setLoading(false);
  }, [reloadKey]);

  useEffect(() => {
    load();
  }, [load]);

  async function onSubmitPayment() {
    if (!payInvoice) return;
    setPayError('');
    setPaying(true);

    try {
      const accounts = methods?.accounts ?? [];
      const account =
        accounts.find(
          (item) => `${item.provider}:${item.accountType}` === selectedAccount,
        ) ?? accounts[0];

      if (!account) throw new Error('কোনো active payment account নেই');

      await submitPortalPayment({
        invoiceId: payInvoice.id,
        amountPaisa: payInvoice.dueAmount,
        provider: account.provider,
        accountType: account.accountType,
        referenceCode: referenceCode.trim(),
        ...(sender.trim() ? { senderNumber: sender.trim() } : {}),
        paidAt: new Date().toISOString(),
      });

      setToast({
        message: 'পেমেন্ট জমা হয়েছে — Staff verify করার পর invoice paid হবে।',
      });
      setPayInvoice(null);
      setSender('');
      setReferenceCode('');
      setReloadKey((key) => key + 1);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'পেমেন্ট জমা করা যায়নি');
    } finally {
      setPaying(false);
    }
  }

  async function copyNumber(number: string) {
    try {
      await navigator.clipboard.writeText(number);
      setToast({ message: `${number} কপি হয়েছে` });
    } catch {
      setToast({ message: 'কপি করা যায়নি', error: true });
    }
  }

  const client = summary?.client;
  const canCreateTicket = Boolean(
    user?.permissions.includes('tickets.client_create'),
  );
  const subscription = client?.subscriptions?.[0];
  const totalDue = summary?.totalDuePaisa ?? 0;
  const accounts = (methods?.accounts ?? []) as PortalPaymentAccount[];
  const available = accounts.length > 0;
  const selectedPaymentAccount = accounts.find(
    (account) =>
      `${account.provider}:${account.accountType}` === selectedAccount,
  );

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>আমার অ্যাকাউন্ট</h2>
          <p className="demo-page-sub">
            Due, invoice ও payment — {user?.name ?? 'Client'}
          </p>
        </div>
        <div className="demo-actions">
          <button
            className="demo-btn ghost"
            type="button"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      {loading ? (
        <div className="demo-card">
          <div className="live-loading">
            <div className="live-spinner" />
            আপনার তথ্য লোড হচ্ছে…
          </div>
        </div>
      ) : error ? (
        <div className="live-error">{error}</div>
      ) : client ? (
        <>
          <section className="demo-grid-2">
            <article className="demo-card">
              <div className="demo-card-head">
                <div>
                  <h3>Client Profile</h3>
                  <p>Reference: {client.paymentCode ?? '—'}</p>
                </div>
                <span className={`demo-badge ${statusTone(client.status)}`}>
                  {displayStatus(client.status)}
                </span>
              </div>
              <div className="demo-table-wrap">
                <table className="demo-table">
                  <tbody>
                    <tr>
                      <td className="demo-cell-sub">Name</td>
                      <td className="demo-cell-main">{client.name}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">Reference</td>
                      <td className="mono">{client.paymentCode ?? '—'}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">Mobile</td>
                      <td>{client.mobile}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">Area</td>
                      <td>{client.area?.name ?? '—'}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">Package</td>
                      <td>{subscription?.package?.name ?? '—'}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">Expiry</td>
                      <td>{formatDate(subscription?.expireAt)}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">PPPoE Username</td>
                      <td className="mono">{client.pppoeUsername ?? '—'}</td>
                    </tr>
                    <tr>
                      <td className="demo-cell-sub">IP Address</td>
                      <td className="mono">{client.ipAddress ?? '—'}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </article>

            <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
              <article className="demo-card">
                <div className="demo-stat-top">
                  <div className="demo-stat-icon red">
                    <Icon name="wallet" size={19} />
                  </div>
                  <span className="demo-badge amber">Due</span>
                </div>
                <p className="demo-stat-label">Total Due</p>
                <p className="demo-stat-value">{formatPaisa(totalDue)}</p>
                <p className="demo-stat-hint">
                  {totalDue > 0 ? 'নিচের invoice থেকে পেমেন্ট করুন' : 'কোনো বাকি নেই ✅'}
                </p>
              </article>

              <article className="demo-card">
                <div className="demo-card-head">
                  <div>
                    <h3>Payment Methods</h3>
                    <p>
                      {available
                        ? 'Active Mobile Banking numbers'
                        : 'এখনো কোনো নম্বর চালু হয়নি'}
                    </p>
                  </div>
                  <span className={`demo-badge ${available ? 'green' : 'gray'}`}>
                    {available ? 'Active' : 'Inactive'}
                  </span>
                </div>

                {available ? (
                  <>
                    <div className="portal-pay-guide">
                      <strong>কীভাবে পেমেন্ট করবেন</strong>
                      <ol>
                        <li>নিচের active নম্বরে Send Money / Merchant Payment করুন।</li>
                        <li>Reference হিসেবে আপনার ৪-ডিজিট ID দিন।</li>
                        <li>Pay বাটনে TrxID ও sender number submit করুন।</li>
                        <li>Admin verify করলে invoice paid হবে / auto-recharge চলবে।</li>
                      </ol>
                    </div>

                    <div className="portal-account-list">
                      {accounts.map((account) => (
                        <div
                          className="portal-account-card"
                          key={`${account.provider}:${account.accountType}`}
                        >
                          <div className="portal-account-top">
                            <div>
                              <strong>
                                {account.provider.toUpperCase()} ·{' '}
                                {account.accountType === 'merchant'
                                  ? 'Merchant'
                                  : 'Personal'}
                              </strong>
                              {account.label ? (
                                <small>{account.label}</small>
                              ) : null}
                            </div>
                            <div className="portal-account-number">
                              <span className="mono" data-no-translate>
                                {account.number}
                              </span>
                              <button
                                className="demo-btn ghost sm"
                                type="button"
                                onClick={() => void copyNumber(account.number)}
                              >
                                Copy
                              </button>
                            </div>
                          </div>
                          {account.instructions ? (
                            <small className="portal-account-note">
                              {account.instructions}
                            </small>
                          ) : null}
                        </div>
                      ))}
                    </div>

                    <div className="demo-note" style={{ marginTop: 10 }}>
                      আপনার Reference:{' '}
                      <strong data-no-translate>
                        {client.paymentCode ?? client.publicId}
                      </strong>{' '}
                      — পেমেন্টের সময় এই নম্বরটি ব্যবহার করুন।
                    </div>
                  </>
                ) : (
                  <p style={{ margin: 0, color: '#64748b', fontSize: '0.7rem' }}>
                    অ্যাডমিন এখনো কোনো active bKash / Nagad / Rocket নম্বর সেট করেননি।
                  </p>
                )}
              </article>

              <article className="demo-card">
                <div className="demo-card-head">
                  <div>
                    <h3>Package Change</h3>
                    <p>Upstream package change request</p>
                  </div>
                  <span className="demo-badge blue">{packageRequests[0]?.status ?? '—'}</span>
                </div>
                <p className="demo-cell-sub" style={{ marginTop: 0 }}>
                  Current package: {subscription?.package?.name ?? '—'}
                </p>
                {packageRequests[0] ? (
                  <div className="demo-note">
                    <strong>{packageRequests[0].targetPackageName}</strong>
                    <br />
                    Status: {packageRequests[0].status}
                  </div>
                ) : null}
                <button
                  className="demo-btn primary"
                  type="button"
                  onClick={() => setPackageOpen(true)}
                  style={{ marginTop: 10 }}
                >
                  <Icon name="package" size={14} /> Change Package
                </button>
              </article>

              {canCreateTicket ? (
                <article className="demo-card">
                  <div className="demo-card-head">
                    <div>
                      <h3>Support Ticket</h3>
                      <p>সমস্যা থাকলে ticket তৈরি করুন</p>
                    </div>
                    <Icon name="alert" size={18} />
                  </div>
                  <button
                    className="demo-btn"
                    type="button"
                    onClick={() => setTicketOpen(true)}
                  >
                    <Icon name="plus" size={14} /> New Support Ticket
                  </button>
                </article>
              ) : null}
            </div>
          </section>

          <article className="demo-card">
            <div className="demo-card-head">
              <div>
                <h3>আমার ইনভয়েস</h3>
                <p>{invoices.length} invoices</p>
              </div>
            </div>
            {invoices.length === 0 ? (
              <div className="live-empty">কোনো ইনভয়েস নেই।</div>
            ) : (
              <div className="demo-table-wrap">
                <table className="demo-table">
                  <thead>
                    <tr>
                      <th>Invoice</th>
                      <th>Due Date</th>
                      <th>Total</th>
                      <th>Due</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {invoices.map((invoice) => (
                      <tr key={invoice.id}>
                        <td className="mono">{invoice.number}</td>
                        <td>{formatDate(invoice.dueDate)}</td>
                        <td>{formatPaisa(invoice.total)}</td>
                        <td className="amount">{formatPaisa(invoice.dueAmount)}</td>
                        <td>
                          <span className={`demo-badge ${statusTone(invoice.status)}`}>
                            {displayStatus(invoice.status)}
                          </span>
                        </td>
                        <td>
                          {invoice.dueAmount > 0 ? (
                            <button
                              className="demo-btn primary sm"
                              type="button"
                              disabled={!available}
                              onClick={() => {
                                setPayInvoice(invoice);
                                setSelectedAccount(
                                  accounts[0]
                                    ? `${accounts[0].provider}:${accounts[0].accountType}`
                                    : '',
                                );
                                setReferenceCode(client.paymentCode ?? '');
                                setSender('');
                                setPayError('');
                              }}
                            >
                              <Icon name="wallet" size={13} />
                              Pay
                            </button>
                          ) : (
                            <span className="live-table-muted">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>

          <article className="demo-card">
            <div className="demo-card-head">
              <div>
                <h3>পেমেন্ট হিস্ট্রি</h3>
                <p>সর্বশেষ {payments.length}টি</p>
              </div>
            </div>
            {payments.length === 0 ? (
              <div className="live-empty">এখনো কোনো পেমেন্ট নেই।</div>
            ) : (
              <div className="demo-table-wrap">
                <table className="demo-table">
                  <thead>
                    <tr>
                      <th>Trx ID</th>
                      <th>Method</th>
                      <th>Amount</th>
                      <th>Status</th>
                      <th>Submitted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {payments.map((payment) => (
                      <tr key={payment.id}>
                        <td className="mono">
                          {payment.trxId ?? payment.referenceCode ?? '—'}
                        </td>
                        <td>
                          <span className="demo-badge gray">
                            {payment.provider} · {payment.accountType}
                          </span>
                        </td>
                        <td className="amount">{formatPaisa(payment.amount)}</td>
                        <td>
                          <span className={`demo-badge ${statusTone(payment.status)}`}>
                            {displayStatus(payment.status)}
                          </span>
                        </td>
                        <td>{formatDateTime(payment.createdAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        </>
      ) : null}

      {payInvoice ? (
        <div className="live-modal-backdrop" onMouseDown={() => setPayInvoice(null)}>
          <div
            className="live-modal"
            style={{ maxWidth: 520 }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="live-modal-head">
              <div>
                <h3>Payment Submit</h3>
                <p>{payInvoice.number} · Due {formatPaisa(payInvoice.dueAmount)}</p>
              </div>
              <button
                className="live-modal-close"
                type="button"
                onClick={() => setPayInvoice(null)}
              >
                <Icon name="close" size={17} />
              </button>
            </div>

            <div className="live-form-grid">
              <div className="live-field full">
                <label htmlFor="portal-account">Payment Account</label>
                <select
                  id="portal-account"
                  value={selectedAccount}
                  onChange={(event) => setSelectedAccount(event.target.value)}
                >
                  {accounts.map((account) => (
                    <option
                      key={`${account.provider}:${account.accountType}`}
                      value={`${account.provider}:${account.accountType}`}
                    >
                      {account.provider} · {account.accountType} · {account.number}
                    </option>
                  ))}
                </select>
              </div>
              {selectedPaymentAccount ? (
                <div className="live-field full">
                  <label>Selected Number</label>
                  <div className="portal-selected-number">
                    <strong className="mono" data-no-translate>
                      {selectedPaymentAccount.number}
                    </strong>
                    <span>
                      {selectedPaymentAccount.provider.toUpperCase()} ·{' '}
                      {selectedPaymentAccount.accountType}
                    </span>
                    <button
                      className="demo-btn ghost sm"
                      type="button"
                      onClick={() => void copyNumber(selectedPaymentAccount.number)}
                    >
                      Copy
                    </button>
                  </div>
                  {selectedPaymentAccount.instructions ? (
                    <small>{selectedPaymentAccount.instructions}</small>
                  ) : null}
                </div>
              ) : null}

              <div className="live-field full">
                <label htmlFor="portal-reference">Reference (আপনার ৪-ডিজিট নম্বর)</label>
                <input
                  id="portal-reference"
                  value={referenceCode}
                  onChange={(event) => setReferenceCode(event.target.value)}
                  placeholder="যেমন 1234"
                />
                <small>
                  Send Money করার সময় bKash/Nagad/Rocket-এর Reference ঘরে এই
                  ৪-ডিজিট Reference দিন। SMS-এ মিললে auto verify হবে।
                </small>
              </div>
              <div className="live-field">
                <label htmlFor="portal-amount">পরিমাণ (৳)</label>
                <input
                  id="portal-amount"
                  value={formatPaisa(payInvoice.dueAmount, false)}
                  readOnly
                />
              </div>
              <div className="live-field">
                <label htmlFor="portal-sender">Sender Number</label>
                <input
                  id="portal-sender"
                  value={sender}
                  onChange={(event) => setSender(event.target.value)}
                  placeholder="01XXXXXXXXX"
                />
              </div>
            </div>

            <div className="demo-note" style={{ marginTop: 12 }}>
              <strong>গুরুত্বপূর্ণ:</strong> উপরের নম্বরে Send Money করার সময়
              bKash/Nagad/Rocket-এর Reference ঘরে আপনার ৪-ডিজিট Reference নম্বর লিখুন।
              SMS-এ reference মিললে payment auto-verify হয়ে recharge হবে এবং
              invoice print করা যাবে। না মিললে Review-এ যাবে। Invoice:{' '}
              {payInvoice.number}
            </div>

            {payError ? <div className="live-error" style={{ marginTop: 14 }}>{payError}</div> : null}

            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={() => setPayInvoice(null)}>
                বাতিল
              </button>
              <button
                className="demo-btn primary"
                type="button"
                onClick={onSubmitPayment}
                disabled={paying || !available}
              >
                <Icon name="check" size={14} />
                {paying ? 'জমা হচ্ছে…' : 'পেমেন্ট জমা দিন'}
              </button>
            </div>
            <p className="live-reveal-note">
              SMS-এ reference মিললে payment auto-verify হয়ে recharge queue হবে।
              Reference না মিললে বা SMS না এলে Staff verify করবে; ভুল হলে Reject
              হবে এবং আবার submit করা যাবে।
            </p>
          </div>
        </div>
      ) : null}

      {ticketOpen ? (
        <div className="live-modal-backdrop" onMouseDown={() => setTicketOpen(false)}>
          <div className="live-modal" onMouseDown={(event) => event.stopPropagation()}>
            <div className="live-modal-head">
              <div><h3>New Support Ticket</h3><p>আপনার সমস্যার বিবরণ দিন</p></div>
              <button className="live-modal-close" type="button" onClick={() => setTicketOpen(false)}><Icon name="close" size={17} /></button>
            </div>
            {ticketError ? <div className="live-error">{ticketError}</div> : null}
            <div className="live-form-grid">
              <div className="live-field">
                <label>Category</label>
                <select value={ticketForm.category} onChange={(event) => setTicketForm((current) => ({ ...current, category: event.target.value }))}>
                  <option value="internet">Internet</option>
                  <option value="billing">Billing</option>
                  <option value="router">Router</option>
                  <option value="speed">Slow Speed</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="live-field">
                <label>Priority</label>
                <select value={ticketForm.priority} onChange={(event) => setTicketForm((current) => ({ ...current, priority: event.target.value }))}>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                  <option value="urgent">Urgent</option>
                </select>
              </div>
              <div className="live-field full">
                <label>Description</label>
                <textarea rows={4} value={ticketForm.description} onChange={(event) => setTicketForm((current) => ({ ...current, description: event.target.value }))} />
              </div>
            </div>
            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={() => setTicketOpen(false)}>Cancel</button>
              <button
                className="demo-btn primary"
                type="button"
                disabled={ticketSaving}
                onClick={async () => {
                  if (!client?.id || ticketForm.description.trim().length < 3) {
                    setTicketError('Description কমপক্ষে ৩ অক্ষর দিন');
                    return;
                  }
                  setTicketSaving(true);
                  setTicketError('');
                  try {
                    await createTicket({
                      clientId: client.id,
                      category: ticketForm.category,
                      priority: ticketForm.priority,
                      description: ticketForm.description.trim(),
                    });
                    setTicketOpen(false);
                    setTicketForm({ category: 'internet', priority: 'medium', description: '' });
                    setToast({ message: 'Support ticket তৈরি হয়েছে' });
                  } catch (err) {
                    setTicketError(err instanceof Error ? err.message : 'Ticket create failed');
                  } finally {
                    setTicketSaving(false);
                  }
                }}
              >
                {ticketSaving ? 'Saving…' : 'Create Ticket'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {packageOpen ? (
        <PackageChangeModal
          onClose={() => setPackageOpen(false)}
          onSaved={(message) => {
            setPackageOpen(false);
            setToast({ message });
            setReloadKey((key) => key + 1);
          }}
        />
      ) : null}

      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`}>{toast.message}</div>
      ) : null}
    </>
  );
}
