'use client';

import { FormEvent, useState } from 'react';
import type { ApiClient } from '@/lib/live-api';
import { resetClientPassword } from '@/lib/live-api';
import { copyText, generatePassword } from '@/lib/password';
import { Icon } from './icon';

export function ClientPasswordModal({
  client,
  onClose,
  onSaved,
}: {
  client: ApiClient;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(true);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savedLoginId, setSavedLoginId] = useState('');

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');

    if (password.length < 8) {
      setError('পাসওয়ার্ড কমপক্ষে ৮ অক্ষর হতে হবে');
      return;
    }
    if (password !== confirm) {
      setError('দুইটি পাসওয়ার্ড মিলছে না');
      return;
    }

    setSaving(true);
    try {
      const result = await resetClientPassword(client.id, password);
      setSavedLoginId(result.loginId);
      setSaved(true);
      onSaved(
        `Client portal password সেট হয়েছে — Login ID: ${result.loginId}${
          result.createdAccount ? ' (নতুন portal account তৈরি হয়েছে)' : ''
        }`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'পাসওয়ার্ড সেট করা যায়নি');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="live-modal-backdrop" onMouseDown={onClose}>
      <div
        className="live-modal client-password-modal"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="live-modal-head">
          <div>
            <h3>Client Portal Password</h3>
            <p>
              {client.name} · Client ID{' '}
              <span data-no-translate>{client.publicId}</span>
              {client.paymentCode ? (
                <>
                  {' · Login ID '}
                  <span data-no-translate>{client.paymentCode}</span>
                </>
              ) : null}
            </p>
          </div>
          <button className="live-modal-close" type="button" onClick={onClose}>
            <Icon name="close" size={17} />
          </button>
        </div>

        {saved ? (
          <>
            <div className="password-success">
              <strong>Client password সেট হয়েছে ✅</strong>
              <p>
                Login ID:{' '}
                <span data-no-translate>{savedLoginId || client.paymentCode}</span>
              </p>
              <div className="password-visible-row">
                <input readOnly value={password} />
                <button
                  className="demo-btn sm"
                  type="button"
                  onClick={() => void copyText(password)}
                >
                  <Icon name="download" size={13} /> Copy
                </button>
              </div>
              <small>Modal বন্ধ করলে password আর দেখা যাবে না।</small>
            </div>
            <div className="live-form-actions">
              <button className="demo-btn primary" type="button" onClick={onClose}>
                বন্ধ করুন
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={onSubmit}>
            <div className="demo-note password-current-note">
              <strong>Current password দেখা সম্ভব নয়</strong> — portal password
              bcrypt hash হিসেবে সংরক্ষিত। নতুন password সেট করুন; নিচে দেখা ও
              কপি করা যাবে। Client-এর PPPoE password আলাদাভাবে reveal করা যায়।
            </div>

            <div className="live-form-grid">
              <div className="live-field full">
                <label htmlFor="client-new-password">নতুন পাসওয়ার্ড *</label>
                <div className="password-visible-row">
                  <input
                    id="client-new-password"
                    type={show ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    autoComplete="new-password"
                    minLength={8}
                    placeholder="কমপক্ষে ৮ অক্ষর"
                  />
                  <button
                    className="demo-btn ghost sm"
                    type="button"
                    onClick={() => setShow((current) => !current)}
                  >
                    <Icon name={show ? 'eye-off' : 'eye'} size={14} />
                    {show ? 'Hide' : 'Show'}
                  </button>
                  <button
                    className="demo-btn sm"
                    type="button"
                    onClick={() => {
                      const generated = generatePassword();
                      setPassword(generated);
                      setConfirm(generated);
                    }}
                  >
                    Generate
                  </button>
                  <button
                    className="demo-btn sm"
                    type="button"
                    disabled={!password}
                    onClick={() => void copyText(password)}
                  >
                    Copy
                  </button>
                </div>
                <small>
                  Login ID সাধারণত ক্লায়েন্টের ৪-ডিজিট payment code।
                </small>
              </div>

              <div className="live-field full">
                <label htmlFor="client-confirm-password">আবার লিখুন *</label>
                <input
                  id="client-confirm-password"
                  type="text"
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  autoComplete="new-password"
                  minLength={8}
                />
              </div>
            </div>

            {error ? <div className="live-error">{error}</div> : null}

            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={onClose}>
                বাতিল
              </button>
              <button className="demo-btn primary" type="submit" disabled={saving}>
                <Icon name="check" size={14} />
                {saving ? 'সেভ হচ্ছে…' : 'পাসওয়ার্ড সেভ করুন'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
