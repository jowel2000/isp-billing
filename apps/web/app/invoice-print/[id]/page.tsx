'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useBranding } from '@/lib/branding';
import type { ApiInvoice } from '@/lib/live-api';
import {
  displayStatus,
  formatDate,
  formatDateTime,
  formatPaisa,
  getInvoice,
} from '@/lib/live-api';
import '../print.css';

export default function InvoicePrintPage() {
  const params = useParams<{ id: string | string[] }>();
  const id = Array.isArray(params?.id) ? params.id[0] : params?.id;
  const branding = useBranding();
  const [invoice, setInvoice] = useState<ApiInvoice | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const autoPrinted = useRef(false);

  useEffect(() => {
    let active = true;
    if (!id) {
      setLoading(false);
      setError('Invoice ID পাওয়া যায়নি');
      return;
    }
    setLoading(true);
    setError('');
    getInvoice(id)
      .then((data) => {
        if (active) setInvoice(data);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'Invoice লোড করা যায়নি');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  useEffect(() => {
    if (!invoice || autoPrinted.current) return;
    const auto = new URLSearchParams(window.location.search).get('auto');
    if (auto !== '1') return;
    autoPrinted.current = true;
    const timer = window.setTimeout(() => window.print(), 700);
    return () => window.clearTimeout(timer);
  }, [invoice]);

  const payment = invoice?.payments?.[0];
  const recharge = invoice?.rechargeJobs?.[0];
  const isReceipt = Boolean(invoice?.notes?.startsWith('Auto recharge receipt'));

  if (loading) {
    return (
      <main className="invoice-print-page">
        <div className="invoice-print-state">Invoice লোড হচ্ছে…</div>
      </main>
    );
  }

  if (error || !invoice) {
    return (
      <main className="invoice-print-page">
        <div className="invoice-print-state">
          <p>{error || 'Invoice পাওয়া যায়নি।'}</p>
          <Link className="invoice-print-link" href="/invoices">
            Invoice তালিকায় ফিরে যান
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="invoice-print-page">
      <div className="invoice-print-toolbar">
        <button type="button" onClick={() => window.print()}>
          Print / PDF
        </button>
        <button type="button" className="ghost" onClick={() => window.close()}>
          বন্ধ করুন
        </button>
      </div>

      <article className="invoice-print-sheet">
        <header className="invoice-print-head">
          <div className="invoice-print-brand">
            {branding.logoDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={branding.logoDataUrl} alt={branding.name} />
            ) : (
              <div className="invoice-print-brand-mark">
                {(branding.name || 'JR').slice(0, 2).toUpperCase()}
              </div>
            )}
            <div>
              <h1>{branding.name || 'JR COMMUNICATION'}</h1>
              <p>Internet Service Provider</p>
            </div>
          </div>
          <div className="invoice-print-title">
            <h2>{isReceipt ? 'Recharge Receipt' : 'Invoice'}</h2>
            <p className="mono">{invoice.number}</p>
            <span className={`invoice-print-status ${invoice.status}`}>
              {displayStatus(invoice.status)}
            </span>
          </div>
        </header>

        <section className="invoice-print-meta">
          <div>
            <h3>Billed To</h3>
            <p className="invoice-print-strong">{invoice.client?.name ?? '—'}</p>
            <p>Reference: {invoice.client?.paymentCode ?? '—'}</p>
            {invoice.client?.mobile ? <p>Mobile: {invoice.client.mobile}</p> : null}
          </div>
          <div className="invoice-print-meta-right">
            <p>
              <span>Issue Date</span>
              <strong>{formatDate(invoice.createdAt)}</strong>
            </p>
            {invoice.dueDate ? (
              <p>
                <span>Due Date</span>
                <strong>{formatDate(invoice.dueDate)}</strong>
              </p>
            ) : null}
            {invoice.periodStart ? (
              <p>
                <span>Service From</span>
                <strong>{formatDate(invoice.periodStart)}</strong>
              </p>
            ) : null}
            {invoice.periodEnd ? (
              <p>
                <span>Service To</span>
                <strong>{formatDate(invoice.periodEnd)}</strong>
              </p>
            ) : null}
          </div>
        </section>

        <table className="invoice-print-table">
          <thead>
            <tr>
              <th>Description</th>
              <th className="qty">Qty</th>
              <th className="money">Unit Price</th>
              <th className="money">Amount</th>
            </tr>
          </thead>
          <tbody>
            {(invoice.items ?? []).map((item) => (
              <tr key={item.id}>
                <td>{item.description}</td>
                <td className="qty">{item.quantity}</td>
                <td className="money">{formatPaisa(item.unitPrice)}</td>
                <td className="money">{formatPaisa(item.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="invoice-print-bottom">
          <div className="invoice-print-payment">
            <h3>Payment</h3>
            {payment ? (
              <>
                <p>
                  <span>Method</span>
                  <strong>
                    {payment.provider || payment.method}
                    {payment.accountType ? ` · ${payment.accountType}` : ''}
                  </strong>
                </p>
                {payment.trxId ? (
                  <p>
                    <span>Trx ID</span>
                    <strong className="mono">{payment.trxId}</strong>
                  </p>
                ) : null}
                {payment.referenceCode ? (
                  <p>
                    <span>Reference</span>
                    <strong className="mono">{payment.referenceCode}</strong>
                  </p>
                ) : null}
                {payment.paidAt || payment.createdAt ? (
                  <p>
                    <span>Paid At</span>
                    <strong>{formatDateTime(payment.paidAt ?? payment.createdAt)}</strong>
                  </p>
                ) : null}
              </>
            ) : (
              <p className="invoice-print-muted">No payment recorded.</p>
            )}
            {recharge ? (
              <p>
                <span>Recharge</span>
                <strong>{displayStatus(recharge.status)}</strong>
              </p>
            ) : null}
          </div>

          <div className="invoice-print-totals">
            <p>
              <span>Subtotal</span>
              <strong>{formatPaisa(invoice.subtotal)}</strong>
            </p>
            {invoice.discount > 0 ? (
              <p>
                <span>Discount</span>
                <strong>- {formatPaisa(invoice.discount)}</strong>
              </p>
            ) : null}
            {invoice.taxAmount > 0 ? (
              <p>
                <span>VAT ({invoice.taxRate / 100}%)</span>
                <strong>{formatPaisa(invoice.taxAmount)}</strong>
              </p>
            ) : null}
            <p className="total">
              <span>Total</span>
              <strong>{formatPaisa(invoice.total)}</strong>
            </p>
            <p>
              <span>Paid</span>
              <strong>{formatPaisa(invoice.paidAmount)}</strong>
            </p>
            <p className="due">
              <span>Due</span>
              <strong>{formatPaisa(invoice.dueAmount)}</strong>
            </p>
          </div>
        </section>

        <footer className="invoice-print-foot">
          <p>ধন্যবাদ! আপনার পেমেন্টের জন্য আন্তরিক কৃতজ্ঞতা।</p>
          <p className="invoice-print-muted">
            This is a computer-generated {isReceipt ? 'receipt' : 'invoice'}.
          </p>
        </footer>
      </article>
    </main>
  );
}
