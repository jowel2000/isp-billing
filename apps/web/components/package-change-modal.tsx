'use client';

import { useEffect, useState } from 'react';
import type { PackageChangeContext } from '@/lib/live-api';
import {
  createPackageChange,
  formatDateTime,
  getPackageChangeContext,
} from '@/lib/live-api';
import { Icon } from './icon';

export function PackageChangeModal({
  clientId,
  onClose,
  onSaved,
}: {
  clientId?: string;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [context, setContext] = useState<PackageChangeContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    getPackageChangeContext(clientId)
      .then((result) => {
        if (!active) return;
        setContext(result);
        setTarget('');
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Package information load failed');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [clientId]);

  async function submit() {
    if (!context) return;
    if (!target) {
      setError('Target package select করুন');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await createPackageChange({
        ...(clientId ? { clientId } : {}),
        targetPackageId: target,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onSaved('Package change request submitted — Admin approval-এর অপেক্ষায়');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request submit failed');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="live-modal-backdrop" onMouseDown={onClose}>
      <div className="live-modal wide" onMouseDown={(event) => event.stopPropagation()}>
        <div className="live-modal-head">
          <div>
            <h3>Change Package Request</h3>
            <p>{context?.client.name ?? 'Client'} · current package ও upstream rules</p>
          </div>
          <button className="live-modal-close" type="button" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>

        {loading ? (
          <div className="live-loading"><div className="live-spinner" /> Package information loading…</div>
        ) : error && !context ? (
          <div className="live-error">{error}</div>
        ) : context ? (
          <>
            <div className="client-profile-grid">
              <section className="profile-section">
                <h4>Current Package</h4>
                <div className="profile-row">
                  <span className="profile-label">Package</span>
                  <span className="profile-value">{context.currentPackage.name ?? '—'}</span>
                </div>
                <div className="profile-row">
                  <span className="profile-label">Source</span>
                  <span className="profile-value">{context.currentPackage.source}</span>
                </div>
                <div className="profile-row">
                  <span className="profile-label">Fetched</span>
                  <span className="profile-value">{formatDateTime(context.currentPackage.fetchedAt)}</span>
                </div>
                <div className="profile-row">
                  <span className="profile-label">Upstream Session</span>
                  <span className="profile-value">{context.session.status}</span>
                </div>
              </section>

              <section className="profile-section">
                <h4>Upstream Rules</h4>
                <p style={{ margin: 0, fontSize: '0.72rem', lineHeight: 1.5 }}>
                  {context.rules.text}
                </p>
                <small className="demo-cell-sub">Source: {context.rules.source}</small>
              </section>
            </div>

            {context.pendingRequest ? (
              <div className="demo-note" style={{ marginTop: 14 }}>
                <strong>Active request:</strong>{' '}
                {context.pendingRequest.targetPackageName} · {context.pendingRequest.status}
              </div>
            ) : (
              <div className="live-form-grid" style={{ marginTop: 14 }}>
                <div className="live-field full">
                  <label htmlFor="package-target">Target Package</label>
                  <select id="package-target" value={target} onChange={(event) => setTarget(event.target.value)}>
                    <option value="">— package নির্বাচন করুন —</option>
                    {context.availablePackages.map((pkg) => (
                      <option key={pkg.localPackageId} value={pkg.localPackageId}>
                        {pkg.name}{pkg.speedMbps ? ` · ${pkg.speedMbps} Mbps` : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="live-field full">
                  <label htmlFor="package-note">Note (optional)</label>
                  <textarea id="package-note" rows={3} value={note} onChange={(event) => setNote(event.target.value)} />
                </div>
              </div>
            )}

            {error ? <div className="live-error" style={{ marginTop: 14 }}>{error}</div> : null}

            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={onClose}>বন্ধ করুন</button>
              {!context.pendingRequest ? (
                <button className="demo-btn primary" type="button" disabled={saving || !target} onClick={() => void submit()}>
                  <Icon name="check" size={14} />
                  {saving ? 'Submitting…' : 'Request This Package'}
                </button>
              ) : null}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
