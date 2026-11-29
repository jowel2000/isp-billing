'use client';

import type { ApiClient } from '@/lib/live-api';
import {
  displayStatus,
  formatDate,
  formatDateTime,
  formatPaisa,
  statusTone,
} from '@/lib/live-api';
import { Icon } from './icon';

interface ClientProfileModalProps {
  client: ApiClient;
  canEdit: boolean;
  canImpersonate: boolean;
  canRevealPppoe: boolean;
  canRevealNid: boolean;
  onClose: () => void;
  onEdit: () => void;
  onHistory: () => void;
  onLogin: () => void;
  onResetPassword: () => void;
  onReveal: (field: 'pppoe' | 'nid') => void;
}

function yesNo(value: boolean | undefined) {
  return value ? 'Yes' : 'No';
}

export function ClientProfileModal({
  client,
  canEdit,
  canImpersonate,
  canRevealPppoe,
  canRevealNid,
  onClose,
  onEdit,
  onHistory,
  onLogin,
  onResetPassword,
  onReveal,
}: ClientProfileModalProps) {
  const subscription = client.subscriptions?.[0];
  const monthly =
    client.billingProfile?.monthlyAmountOverride ??
    subscription?.package?.localPrice ??
    0;
  const effectiveStatus = client.effectiveStatus ?? client.status;

  return (
    <div className="live-modal-backdrop" onMouseDown={onClose}>
      <div
        className="live-modal wide client-profile-modal"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="live-modal-head">
          <div className="client-profile-title">
            <span className="demo-avatar">{client.name.slice(0, 2).toUpperCase()}</span>
            <div>
              <h3>{client.name}</h3>
              <p>
                Client ID: <span data-no-translate>{client.publicId}</span>
                {client.paymentCode ? (
                  <>
                    {' · Ref '}
                    <span data-no-translate>{client.paymentCode}</span>
                  </>
                ) : null}
              </p>
            </div>
            <span className={`demo-badge ${statusTone(effectiveStatus)}`}>
              {displayStatus(effectiveStatus)}
            </span>
          </div>
          <button className="live-modal-close" type="button" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="client-profile-grid">
          <section className="profile-section">
            <h4>Contact</h4>
            <div className="profile-row">
              <span className="profile-label">Mobile</span>
              <span className="profile-value mono" data-no-translate>
                {client.mobile}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Alt. Mobile</span>
              <span className="profile-value mono" data-no-translate>
                {client.altMobile ?? '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Address</span>
              <span className="profile-value">{client.address ?? '—'}</span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Area</span>
              <span className="profile-value">{client.area?.name ?? '—'}</span>
            </div>
          </section>

          <section className="profile-section">
            <h4>Connection</h4>
            <div className="profile-row">
              <span className="profile-label">PPPoE Username</span>
              <span className="profile-value mono" data-no-translate>
                {client.pppoeUsername ?? '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">IP Address</span>
              <span className="profile-value mono" data-no-translate>
                {client.ipAddress ?? '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">PPPoE Password</span>
              <span className="profile-value">
                {canRevealPppoe && client.hasPppoePassword ? (
                  <button
                    className="demo-btn ghost sm"
                    type="button"
                    onClick={() => onReveal('pppoe')}
                  >
                    <Icon name="eye" size={13} /> Reveal
                  </button>
                ) : (
                  '—'
                )}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">NID</span>
              <span className="profile-value">
                {canRevealNid && client.hasNid ? (
                  <button
                    className="demo-btn ghost sm"
                    type="button"
                    onClick={() => onReveal('nid')}
                  >
                    <Icon name="eye" size={13} /> Reveal
                  </button>
                ) : (
                  '—'
                )}
              </span>
            </div>
          </section>

          <section className="profile-section">
            <h4>Billing</h4>
            <div className="profile-row">
              <span className="profile-label">Monthly Amount</span>
              <span className="profile-value amount">{formatPaisa(monthly)}</span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Outstanding Due</span>
              <span className="profile-value amount">{formatPaisa(client.duePaisa)}</span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Billing Type</span>
              <span className="profile-value">{client.billingType}</span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Due / Grace Day</span>
              <span className="profile-value">
                {client.billingProfile?.dueDay ?? '—'} /{' '}
                {client.billingProfile?.graceDays ?? '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Auto Renew</span>
              <span className="profile-value">
                {yesNo(client.billingProfile?.autoRenew)}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Auto Recharge</span>
              <span className="profile-value">
                {yesNo(client.billingProfile?.autoRecharge)}
              </span>
            </div>
          </section>

          <section className="profile-section">
            <h4>Subscription</h4>
            <div className="profile-row">
              <span className="profile-label">Package</span>
              <span className="profile-value">
                {subscription?.package?.name ?? '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Speed</span>
              <span className="profile-value">
                {subscription?.package?.speedMbps
                  ? `${subscription.package.speedMbps} Mbps`
                  : '—'}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Start</span>
              <span className="profile-value">
                {formatDate(subscription?.startAt)}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Expiry</span>
              <span className="profile-value">
                {formatDate(subscription?.expireAt)}
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Status</span>
              <span className="profile-value">
                <span className={`demo-badge ${statusTone(effectiveStatus)}`}>
                  {displayStatus(effectiveStatus)}
                </span>
              </span>
            </div>
            <div className="profile-row">
              <span className="profile-label">Last Updated</span>
              <span className="profile-value">{formatDateTime((client as any).updatedAt)}</span>
            </div>
          </section>
        </div>

        <div className="live-form-actions profile-actions">
          {canEdit ? (
            <button className="demo-btn sm" type="button" onClick={onEdit}>
              <Icon name="edit" size={13} /> Edit
            </button>
          ) : null}
          <button className="demo-btn sm" type="button" onClick={onHistory}>
            <Icon name="clock" size={13} /> Recharge History
          </button>
          {canImpersonate ? (
            <button className="demo-btn sm" type="button" onClick={onLogin}>
              <Icon name="logout" size={13} /> Login
            </button>
          ) : null}
          {canEdit ? (
            <button className="demo-btn sm" type="button" onClick={onResetPassword}>
              Reset Password
            </button>
          ) : null}
          <button className="demo-btn primary" type="button" onClick={onClose}>
            বন্ধ করুন
          </button>
        </div>
      </div>
    </div>
  );
}
