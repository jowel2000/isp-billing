'use client';

import { useEffect, useState } from 'react';
import type { ApiClient, ClientRechargeHistory } from '@/lib/live-api';
import {
  displayStatus,
  formatDateTime,
  formatPaisa,
  getClientRechargeHistory,
  statusTone,
} from '@/lib/live-api';
import { Icon } from './icon';

export function ClientHistoryModal({
  client,
  onClose,
}: {
  client: ApiClient;
  onClose: () => void;
}) {
  const [data, setData] = useState<ClientRechargeHistory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'payments' | 'recharges'>('payments');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    getClientRechargeHistory(client.id)
      .then((result) => {
        if (active) setData(result);
      })
      .catch((err) => {
        if (active) {
          setError(err instanceof Error ? err.message : 'History load failed');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [client.id]);

  return (
    <div className="live-modal-backdrop" onMouseDown={onClose}>
      <div
        className="live-modal wide client-history-modal"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="live-modal-head">
          <div>
            <h3>Recharge History — {client.name}</h3>
            <p>
              Client ID:{' '}
              <strong data-no-translate>{client.publicId}</strong>
              {client.paymentCode ? (
                <>
                  {' · Ref '}
                  <span data-no-translate>{client.paymentCode}</span>
                </>
              ) : null}{' '}
              · {client.mobile}
            </p>
          </div>
          <button className="live-modal-close" type="button" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="demo-tabs client-history-tabs">
          <button
            className={`demo-tab ${tab === 'payments' ? 'active' : ''}`}
            type="button"
            onClick={() => setTab('payments')}
          >
            Payments ({data?.payments.length ?? 0})
          </button>
          <button
            className={`demo-tab ${tab === 'recharges' ? 'active' : ''}`}
            type="button"
            onClick={() => setTab('recharges')}
          >
            Recharges ({data?.recharges.length ?? 0})
          </button>
        </div>

        {loading ? (
          <div className="live-loading" style={{ minHeight: 140 }}>
            <div className="live-spinner" />
            History লোড হচ্ছে…
          </div>
        ) : error ? (
          <div className="live-error">{error}</div>
        ) : tab === 'payments' ? (
          data && data.payments.length > 0 ? (
            <div className="demo-table-wrap">
              <table className="demo-table history-table">
                <thead>
                  <tr>
                    <th>Date &amp; Time</th>
                    <th>Amount</th>
                    <th>TrxID</th>
                    <th>Sender</th>
                    <th>Method / Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.payments.map((payment) => (
                    <tr key={payment.id}>
                      <td className="nowrap">{formatDateTime(payment.createdAt)}</td>
                      <td className="amount">{formatPaisa(payment.amount)}</td>
                      <td className="mono">{payment.trxId ?? '—'}</td>
                      <td>{payment.senderNumber ?? '—'}</td>
                      <td>
                        <div className="history-method">
                          <span className="demo-badge blue">
                            {(payment.provider || payment.method).toUpperCase()}
                          </span>
                          <span className={`demo-badge ${statusTone(payment.status)}`}>
                            {displayStatus(payment.status)}
                          </span>
                          {payment.smsVerification ? (
                            <span className="demo-cell-sub">
                              SMS: {payment.smsVerification.status}
                            </span>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="live-empty">এই ক্লায়েন্টের কোনো payment নেই।</div>
          )
        ) : data && data.recharges.length > 0 ? (
          <div className="demo-table-wrap">
            <table className="demo-table history-table">
              <thead>
                <tr>
                  <th>Date &amp; Time</th>
                  <th>Days</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Reference / Error</th>
                </tr>
              </thead>
              <tbody>
                {data.recharges.map((job) => (
                  <tr key={job.id}>
                    <td className="nowrap">{formatDateTime(job.createdAt)}</td>
                    <td>{job.durationDays ?? '—'}</td>
                    <td className="amount">{formatPaisa(job.amount)}</td>
                    <td>
                      <span className={`demo-badge ${statusTone(job.status)}`}>
                        {displayStatus(job.status)}
                      </span>
                    </td>
                    <td className="history-ref">
                      {job.lastError
                        ? job.lastError
                        : job.upstreamRef
                          ? job.upstreamRef.slice(0, 120)
                          : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="live-empty">এই ক্লায়েন্টের কোনো recharge job নেই।</div>
        )}

        <div className="live-form-actions">
          <button className="demo-btn" type="button" onClick={onClose}>
            বন্ধ করুন
          </button>
        </div>
      </div>
    </div>
  );
}
