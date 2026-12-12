'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { useLiveAuth } from '@/lib/live-auth';
import type { BkashSettings, PaymentSettings } from '@/lib/live-api';
import {
  getBkashSettings,
  getPaymentSettings,
  updateBkashSettings,
  updatePaymentSettings,
} from '@/lib/live-api';

const BKASH_DEFAULT_URLS = {
  sandbox: 'https://tokenized.sandbox.bka.sh/v1.2.0-beta',
  live: 'https://tokenized.pay.bka.sh/v1.2.0-beta',
} as const;

interface BkashForm {
  apiBaseUrl: string;
  appKey: string;
  appSecret: string;
  username: string;
  password: string;
  environment: 'sandbox' | 'live';
  enabled: boolean;
  webhookSecret: string;
  webhookEnabled: boolean;
}

function bkashFormFrom(settings: BkashSettings): BkashForm {
  return {
    apiBaseUrl:
      settings.apiBaseUrl || BKASH_DEFAULT_URLS[settings.environment],
    appKey: '',
    appSecret: '',
    username: '',
    password: '',
    environment: settings.environment,
    enabled: settings.enabled,
    webhookSecret: '',
    webhookEnabled: settings.webhookEnabled,
  };
}

const EMPTY_BKASH_FORM: BkashForm = {
  apiBaseUrl: BKASH_DEFAULT_URLS.sandbox,
  appKey: '',
  appSecret: '',
  username: '',
  password: '',
  environment: 'sandbox',
  enabled: false,
  webhookSecret: '',
  webhookEnabled: false,
};

function BkashSecretField({
  id,
  label,
  value,
  onChange,
  saved,
  show,
  onToggle,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  saved?: boolean;
  show: boolean;
  onToggle: () => void;
  placeholder: string;
}) {
  return (
    <div className="live-field">
      <label htmlFor={id}>{label}</label>
      <div className="bkash-secret-row">
        <input
          id={id}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={saved ? 'Saved •••• — পরিবর্তন করতে নতুন value দিন' : placeholder}
          autoComplete="new-password"
        />
        <button
          className="demo-icon-btn bkash-eye-btn"
          type="button"
          onClick={onToggle}
          aria-label={show ? 'Hide value' : 'Show value'}
          title={show ? 'Hide value' : 'Show value'}
        >
          <Icon name={show ? 'eye-off' : 'eye'} size={16} />
        </button>
      </div>
      {saved ? <small className="bkash-saved-note">Saved securely — value দেখানো হয় না।</small> : null}
    </div>
  );
}

async function copyToClipboard(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  document.execCommand('copy');
  area.remove();
}

const PROVIDERS = [
  { type: 'bkash', label: 'bKash' },
  { type: 'nagad', label: 'Nagad' },
  { type: 'rocket', label: 'Rocket' },
] as const;

type ProviderType = (typeof PROVIDERS)[number]['type'];

interface ProviderForm {
  id?: string;
  isActive: boolean;
  merchantNumber: string;
  merchantLabel: string;
  merchantInstructions: string;
  merchantActive: boolean;
  personalNumber: string;
  personalLabel: string;
  personalInstructions: string;
  personalActive: boolean;
}

function emptyForm(label: string): ProviderForm {
  return {
    isActive: false,
    merchantNumber: '',
    merchantLabel: `${label} Merchant`,
    merchantInstructions: 'Send Money / Payment করে reference submit করুন।',
    merchantActive: false,
    personalNumber: '',
    personalLabel: `${label} Personal`,
    personalInstructions: 'Send Money করে reference submit করুন।',
    personalActive: false,
  };
}

export default function MobileBankingPage() {
  const { user } = useLiveAuth();
  const [forms, setForms] = useState<Record<string, ProviderForm>>(() =>
    Object.fromEntries(PROVIDERS.map((provider) => [provider.type, emptyForm(provider.label)])),
  );
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState('');
  const [bkash, setBkash] = useState<BkashSettings | null>(null);
  const [bkashForm, setBkashForm] = useState<BkashForm>(EMPTY_BKASH_FORM);
  const [showBkash, setShowBkash] = useState<Record<string, boolean>>({});
  const [savingBkash, setSavingBkash] = useState(false);
  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);

  const canAccess =
    user?.role === 'super_admin' ||
    (user?.permissions.includes('mobile_banking.access') ?? false);
  const canManage = canAccess;

  useEffect(() => {
    if (user && !canAccess) {
      window.location.replace('/dashboard');
    }
  }, [user, canAccess]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(timer);
  }, [toast]);

  const load = useCallback(async () => {
    if (!canAccess) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [gateways, bkashSettings] = await Promise.all([
        getPaymentSettings(),
        getBkashSettings(),
      ]);
      setForms((current) => {
        const next = { ...current };
        for (const provider of PROVIDERS) {
          const found = gateways.find((gateway) => gateway.type === provider.type);
          if (found) next[provider.type] = fromGateway(found);
        }
        return next;
      });
      setBkash(bkashSettings);
      setBkashForm(bkashFormFrom(bkashSettings));
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'সেটিংস লোড করা যায়নি',
        error: true,
      });
    } finally {
      setLoading(false);
    }
  }, [canAccess]);

  useEffect(() => {
    load();
  }, [load]);

  function updateForm(type: string, patch: Partial<ProviderForm>) {
    setForms((current) => ({
      ...current,
      [type]: { ...current[type], ...patch },
    }));
  }

  async function save(type: ProviderType) {
    setSaving(type);
    try {
      const form = forms[type];
      const updated = await updatePaymentSettings({
        type,
        isActive: form.isActive,
        merchantNumber: form.merchantNumber,
        merchantLabel: form.merchantLabel,
        merchantInstructions: form.merchantInstructions,
        merchantActive: form.merchantActive,
        personalNumber: form.personalNumber,
        personalLabel: form.personalLabel,
        personalInstructions: form.personalInstructions,
        personalActive: form.personalActive,
      });
      setForms((current) => ({ ...current, [type]: fromGateway(updated) }));
      setToast({ message: `${labelOf(type)} সেটিংস সেভ হয়েছে।` });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'সেভ করা যায়নি',
        error: true,
      });
    } finally {
      setSaving('');
    }
  }

  function updateBkashForm(patch: Partial<BkashForm>) {
    setBkashForm((current) => ({ ...current, ...patch }));
  }

  function toggleBkashSecret(key: string) {
    setShowBkash((current) => ({ ...current, [key]: !current[key] }));
  }

  function changeBkashEnvironment(environment: 'sandbox' | 'live') {
    setBkashForm((current) => {
      const previousDefault = BKASH_DEFAULT_URLS[current.environment];
      const nextDefault = BKASH_DEFAULT_URLS[environment];
      return {
        ...current,
        environment,
        apiBaseUrl:
          !current.apiBaseUrl || current.apiBaseUrl === previousDefault
            ? nextDefault
            : current.apiBaseUrl,
      };
    });
  }

  async function copyBkashWebhook() {
    if (!bkash?.webhookUrl) {
      setToast({ message: 'Webhook URL পাওয়া যায়নি', error: true });
      return;
    }
    try {
      await copyToClipboard(bkash.webhookUrl);
      setToast({ message: 'Webhook URL copied।' });
    } catch {
      setToast({ message: 'Copy করা যায়নি', error: true });
    }
  }

  async function saveBkash() {
    if (!bkashForm.apiBaseUrl.trim()) {
      setToast({ message: 'API Base URL দিন', error: true });
      return;
    }

    const missing: string[] = [];
    if (bkashForm.enabled) {
      if (!bkashForm.appKey.trim() && !bkash?.hasAppKey) missing.push('App Key');
      if (!bkashForm.appSecret && !bkash?.hasAppSecret) missing.push('App Secret');
      if (!bkashForm.username.trim() && !bkash?.hasUsername) missing.push('Username');
      if (!bkashForm.password && !bkash?.hasPassword) missing.push('Password');
    }
    if (
      bkashForm.webhookEnabled &&
      !bkashForm.webhookSecret &&
      !bkash?.hasWebhookSecret
    ) {
      missing.push('Webhook Secret');
    }
    if (missing.length) {
      setToast({
        message: `bKash চালু করতে প্রয়োজন: ${missing.join(', ')}`,
        error: true,
      });
      return;
    }

    setSavingBkash(true);
    try {
      const updated = await updateBkashSettings({
        apiBaseUrl: bkashForm.apiBaseUrl.trim(),
        environment: bkashForm.environment,
        enabled: bkashForm.enabled,
        webhookEnabled: bkashForm.webhookEnabled,
        ...(bkashForm.appKey.trim() ? { appKey: bkashForm.appKey.trim() } : {}),
        ...(bkashForm.appSecret ? { appSecret: bkashForm.appSecret } : {}),
        ...(bkashForm.username.trim()
          ? { username: bkashForm.username.trim() }
          : {}),
        ...(bkashForm.password ? { password: bkashForm.password } : {}),
        ...(bkashForm.webhookSecret
          ? { webhookSecret: bkashForm.webhookSecret }
          : {}),
      });
      setBkash(updated);
      setBkashForm(bkashFormFrom(updated));
      setToast({ message: 'bKash API ও Webhook সেটিংস সেভ হয়েছে।' });
    } catch (err) {
      setToast({
        message: err instanceof Error ? err.message : 'bKash সেটিংস সেভ করা যায়নি',
        error: true,
      });
    } finally {
      setSavingBkash(false);
    }
  }

  if (!canManage) {
    return (
      <div className="demo-note">
        <strong>Permission নেই:</strong> Mobile Banking সেটিংস দেখতে Super Admin
        permission প্রয়োজন।
      </div>
    );
  }

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>Mobile Banking</h2>
          <p className="demo-page-sub">
            bKash, Nagad, Rocket — Merchant ও Personal নম্বর, আলাদা ON/OFF
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={load}>
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      <div className="demo-note">
        <strong>নিয়ম:</strong> Merchant = API/অটো পেমেন্ট ও ম্যানুয়াল Payment। Personal
        = শুধু ম্যানুয়াল Send Money। Client portal-এ শুধু active ও নম্বর দেওয়া
        অ্যাকাউন্ট দেখাবে। <strong>Auto recharge:</strong> Client-কে Send Money-এর
        Reference ঘরে তার ৪-ডিজিট Reference নম্বর দিতে বলুন; SMS-এ reference মিললেই payment
        auto-verify হয়ে recharge হবে।
      </div>

      {loading ? (
        <div className="demo-card">
          <div className="live-loading">
            <div className="live-spinner" />
            Mobile Banking সেটিংস লোড হচ্ছে…
          </div>
        </div>
      ) : (
        <>
          <article className="demo-card bkash-api-card">
            <div className="bkash-api-head">
              <div>
                <div className="bkash-api-title">
                  <h3>bKash API &amp; Webhook</h3>
                  <span
                    className={`demo-badge ${
                      bkashForm.enabled ? 'green' : 'gray'
                    }`}
                  >
                    {bkashForm.enabled ? 'Enabled' : 'Disabled'}
                  </span>
                  <span
                    className={`demo-badge ${
                      bkashForm.webhookEnabled &&
                      (bkash?.hasWebhookSecret || bkashForm.webhookSecret)
                        ? 'green'
                        : 'amber'
                    }`}
                  >
                    {bkashForm.webhookEnabled &&
                    (bkash?.hasWebhookSecret || bkashForm.webhookSecret)
                      ? 'Webhook configured'
                      : 'Webhook not configured'}
                  </span>
                </div>
                <p>
                  শুধু bKash API credentials ও webhook settings—অন্য কোনো mobile
                  banking provider এখানে নেই।
                </p>
              </div>
              <Link
                href="/mobile-banking/bkash-guide"
                className="demo-btn primary bkash-guide-link"
              >
                <Icon name="sparkles" size={15} />
                কিভাবে অ্যাড করবেন (How to Setup)
              </Link>
            </div>

            <div className="bkash-api-grid">
              <div className="live-field bkash-api-url-field">
                <label htmlFor="bkash-api-url">API Base URL</label>
                <input
                  id="bkash-api-url"
                  value={bkashForm.apiBaseUrl}
                  onChange={(event) =>
                    updateBkashForm({ apiBaseUrl: event.target.value })
                  }
                  placeholder={BKASH_DEFAULT_URLS.sandbox}
                />
                <small>
                  Sandbox: {BKASH_DEFAULT_URLS.sandbox} · Live:{' '}
                  {BKASH_DEFAULT_URLS.live}
                </small>
              </div>

              <div className="live-field">
                <label htmlFor="bkash-environment">Environment</label>
                <select
                  id="bkash-environment"
                  className="demo-select"
                  value={bkashForm.environment}
                  onChange={(event) =>
                    changeBkashEnvironment(
                      event.target.value as 'sandbox' | 'live',
                    )
                  }
                >
                  <option value="sandbox">Sandbox (Test)</option>
                  <option value="live">Live (Production)</option>
                </select>
              </div>

              <BkashSecretField
                id="bkash-app-key"
                label="App Key"
                value={bkashForm.appKey}
                onChange={(value) => updateBkashForm({ appKey: value })}
                saved={bkash?.hasAppKey}
                show={Boolean(showBkash.appKey)}
                onToggle={() => toggleBkashSecret('appKey')}
                placeholder="bKash App Key"
              />

              <BkashSecretField
                id="bkash-app-secret"
                label="App Secret"
                value={bkashForm.appSecret}
                onChange={(value) => updateBkashForm({ appSecret: value })}
                saved={bkash?.hasAppSecret}
                show={Boolean(showBkash.appSecret)}
                onToggle={() => toggleBkashSecret('appSecret')}
                placeholder="bKash App Secret"
              />

              <div className="live-field">
                <label htmlFor="bkash-username">Username</label>
                <input
                  id="bkash-username"
                  value={bkashForm.username}
                  onChange={(event) =>
                    updateBkashForm({ username: event.target.value })
                  }
                  placeholder={
                    bkash?.hasUsername
                      ? 'Saved — পরিবর্তন করতে নতুন value দিন'
                      : 'bKash API username'
                  }
                  autoComplete="off"
                />
                {bkash?.hasUsername ? (
                  <small className="bkash-saved-note">
                    Username saved securely.
                  </small>
                ) : null}
              </div>

              <BkashSecretField
                id="bkash-password"
                label="Password"
                value={bkashForm.password}
                onChange={(value) => updateBkashForm({ password: value })}
                saved={bkash?.hasPassword}
                show={Boolean(showBkash.password)}
                onToggle={() => toggleBkashSecret('password')}
                placeholder="bKash API password"
              />
            </div>

            <label className="mb-active-row bkash-enabled-row">
              <input
                type="checkbox"
                checked={bkashForm.enabled}
                onChange={(event) =>
                  updateBkashForm({ enabled: event.target.checked })
                }
              />
              bKash API Enabled
            </label>

            <div className="bkash-webhook-block">
              <div className="bkash-webhook-head">
                <div>
                  <h4>Webhook Settings</h4>
                  <p>
                    bKash portal-এ এই URL ও secret দিয়ে webhook verification
                    চালু করুন।
                  </p>
                </div>
                <span
                  className={`demo-badge ${
                    bkashForm.webhookEnabled &&
                    (bkash?.hasWebhookSecret || bkashForm.webhookSecret)
                      ? 'green'
                      : 'amber'
                  }`}
                >
                  {bkashForm.webhookEnabled &&
                  (bkash?.hasWebhookSecret || bkashForm.webhookSecret)
                    ? 'Configured'
                    : 'Not configured'}
                </span>
              </div>

              <div className="live-field">
                <label htmlFor="bkash-webhook-url">Webhook URL</label>
                <div className="bkash-copy-row">
                  <input
                    id="bkash-webhook-url"
                    value={bkash?.webhookUrl ?? ''}
                    readOnly
                    placeholder="Save করার পর URL দেখা যাবে"
                  />
                  <button
                    className="demo-btn sm"
                    type="button"
                    onClick={copyBkashWebhook}
                    disabled={!bkash?.webhookUrl}
                  >
                    <Icon name="invoice" size={14} />
                    Copy
                  </button>
                </div>
                <small>
                  এই URL bKash merchant portal-এর webhook settings-এ দিন।
                </small>
              </div>

              <BkashSecretField
                id="bkash-webhook-secret"
                label="Webhook Secret / Verification Key"
                value={bkashForm.webhookSecret}
                onChange={(value) =>
                  updateBkashForm({ webhookSecret: value })
                }
                saved={bkash?.hasWebhookSecret}
                show={Boolean(showBkash.webhookSecret)}
                onToggle={() => toggleBkashSecret('webhookSecret')}
                placeholder="bKash webhook secret"
              />

              <label className="mb-active-row">
                <input
                  type="checkbox"
                  checked={bkashForm.webhookEnabled}
                  onChange={(event) =>
                    updateBkashForm({ webhookEnabled: event.target.checked })
                  }
                />
                bKash Webhook চালু
              </label>
              {bkash?.webhookSecretHint ? (
                <small className="bkash-saved-note">
                  Saved webhook secret: {bkash.webhookSecretHint}
                </small>
              ) : null}
            </div>

            <div className="live-form-actions">
              <button
                className="demo-btn primary"
                type="button"
                onClick={saveBkash}
                disabled={savingBkash}
              >
                <Icon name="check" size={14} />
                {savingBkash
                  ? 'সেভ হচ্ছে…'
                  : 'bKash API ও Webhook সেটিংস সেভ'}
              </button>
            </div>

            <div className="demo-note bkash-security-note">
              <strong>Security:</strong> App Secret, Password ও Webhook Secret
              backend-এ encrypted থাকে। Saved secret UI-তে আবার দেখানো হয় না;
              পরিবর্তন করতে নতুন value দিন।
            </div>
          </article>

          <section className="demo-grid-2 equal mobile-banking-section">
            {PROVIDERS.map((provider) => {
              const form = forms[provider.type];
              return (
                <article
                  className="demo-card mobile-banking-card"
                  key={`personal-${provider.type}`}
                >
                  <div className="demo-card-head">
                    <div>
                      <h3>{provider.label} Personal</h3>
                      <p>Send Money · manual verification</p>
                    </div>
                    <label className="mb-provider-toggle">
                      <input
                        type="checkbox"
                        checked={form.isActive}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            isActive: event.target.checked,
                          })
                        }
                      />
                      Provider active
                    </label>
                  </div>

                  <div className="demo-form">
                    <label className="mb-active-row">
                      <input
                        type="checkbox"
                        checked={form.personalActive}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            personalActive: event.target.checked,
                          })
                        }
                      />
                      Portal-এ এই Personal নম্বর দেখাবে
                    </label>

                    <div className="live-field">
                      <label>Personal Number</label>
                      <input
                        value={form.personalNumber}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            personalNumber: event.target.value,
                          })
                        }
                        placeholder="01XXXXXXXXX"
                      />
                    </div>
                    <div className="live-field">
                      <label>Label</label>
                      <input
                        value={form.personalLabel}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            personalLabel: event.target.value,
                          })
                        }
                      />
                    </div>
                    <div className="live-field">
                      <label>Instructions</label>
                      <textarea
                        rows={2}
                        value={form.personalInstructions}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            personalInstructions: event.target.value,
                          })
                        }
                      />
                    </div>

                    <div className="live-form-actions">
                      <button
                        className="demo-btn primary"
                        type="button"
                        onClick={() => save(provider.type)}
                        disabled={saving === provider.type}
                      >
                        <Icon name="check" size={14} />
                        {saving === provider.type
                          ? 'সেভ হচ্ছে…'
                          : `${provider.label} Personal সেভ`}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>

          <section className="demo-grid-2 equal mobile-banking-section">
            {PROVIDERS.map((provider) => {
              const form = forms[provider.type];
              return (
                <article
                  className="demo-card mobile-banking-card"
                  key={`merchant-${provider.type}`}
                >
                  <div className="demo-card-head">
                    <div>
                      <h3>{provider.label} Merchant</h3>
                      <p>API / auto ও manual payment</p>
                    </div>
                    <label className="mb-provider-toggle">
                      <input
                        type="checkbox"
                        checked={form.isActive}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            isActive: event.target.checked,
                          })
                        }
                      />
                      Provider active
                    </label>
                  </div>

                  <div className="demo-form">
                    <label className="mb-active-row">
                      <input
                        type="checkbox"
                        checked={form.merchantActive}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            merchantActive: event.target.checked,
                          })
                        }
                      />
                      Merchant/API পেমেন্ট চালু
                    </label>

                    <div className="live-field">
                      <label>Merchant Number</label>
                      <input
                        value={form.merchantNumber}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            merchantNumber: event.target.value,
                          })
                        }
                        placeholder="01XXXXXXXXX"
                      />
                    </div>
                    <div className="live-field">
                      <label>Label</label>
                      <input
                        value={form.merchantLabel}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            merchantLabel: event.target.value,
                          })
                        }
                      />
                    </div>
                    <div className="live-field">
                      <label>Instructions</label>
                      <textarea
                        rows={2}
                        value={form.merchantInstructions}
                        onChange={(event) =>
                          updateForm(provider.type, {
                            merchantInstructions: event.target.value,
                          })
                        }
                      />
                    </div>

                    <div className="live-form-actions">
                      <button
                        className="demo-btn primary"
                        type="button"
                        onClick={() => save(provider.type)}
                        disabled={saving === provider.type}
                      >
                        <Icon name="check" size={14} />
                        {saving === provider.type
                          ? 'সেভ হচ্ছে…'
                          : `${provider.label} Merchant সেভ`}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        </>
      )}

      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`}>{toast.message}</div>
      ) : null}
    </>
  );
}

function labelOf(type: string) {
  return PROVIDERS.find((provider) => provider.type === type)?.label ?? type;
}

function fromGateway(gateway: PaymentSettings): ProviderForm {
  return {
    id: gateway.id,
    isActive: gateway.isActive,
    merchantNumber: gateway.merchantNumber ?? '',
    merchantLabel: gateway.label ?? '',
    merchantInstructions: gateway.instructions ?? '',
    merchantActive: gateway.merchantActive,
    personalNumber: gateway.personalNumber ?? '',
    personalLabel: gateway.personalLabel ?? '',
    personalInstructions: gateway.personalInstructions ?? '',
    personalActive: gateway.personalActive,
  };
}
