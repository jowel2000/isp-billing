'use client';

import { useCallback, useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { useLiveAuth } from '@/lib/live-auth';
import {
  deleteLlmKey,
  formatDateTime,
  getAiStatus,
  getExecutionMode,
  saveLlmKey,
  setAiPlan,
  validateLlmKey,
  type AiPlan,
  type AiProvider,
  type AiStatus,
  type LlmStatus,
} from '@/lib/live-api';

const STATUS_LABEL: Record<LlmStatus, string> = {
  ok: 'Connected · credit OK',
  missing: 'API key নেই',
  invalid_key: 'API key invalid',
  no_credit: 'Credit / quota নেই',
  rate_limited: 'Rate limited / quota',
  unknown: 'যাচাই করা যায়নি',
};

function statusTone(status: LlmStatus) {
  if (status === 'ok') return 'green';
  if (status === 'unknown') return 'amber';
  return 'red';
}

const PROVIDERS: Array<{
  value: AiProvider;
  label: string;
  baseUrl: string;
  model: string;
  keyPlaceholder: string;
}> = [
  {
    value: 'openai',
    label: 'OpenAI-compatible',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    keyPlaceholder: 'sk-...',
  },
  {
    value: 'opencode-go',
    label: 'OpenCode.ai Go',
    baseUrl: 'https://opencode.ai/inference/go',
    model: 'deepseek-v4.1-flash',
    keyPlaceholder: 'oc_sk_...',
  },
  {
    value: 'opencode',
    label: 'OpenCode.ai Pay-as-you-go',
    baseUrl: 'https://opencode.ai/inference',
    model: 'deepseek-v4.1-flash',
    keyPlaceholder: 'oc_sk_...',
  },
];

const DEFAULT_OPENCODE_SESSION = 'ses_isp_recharge';

function providerDefaults(provider: AiProvider) {
  return PROVIDERS.find((item) => item.value === provider) ?? PROVIDERS[0];
}

function Toggle({
  on,
  disabled,
  label,
  onToggle,
}: {
  on: boolean;
  disabled?: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`ai-switch ${on ? 'on' : ''}`}
      disabled={disabled}
      onClick={onToggle}
    >
      <span />
    </button>
  );
}

export default function AiControlPage() {
  const { user } = useLiveAuth();
  const isSuperAdmin = user?.role === 'super_admin';

  const [status, setStatus] = useState<AiStatus | null>(null);
  const [masterMode, setMasterMode] = useState<'api' | 'ai' | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPlan, setSavingPlan] = useState<AiPlan | null>(null);

  const [showKeyForm, setShowKeyForm] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [keySaving, setKeySaving] = useState(false);
  const [validating, setValidating] = useState(false);
  const [keyForm, setKeyForm] = useState<{
    apiKey: string;
    provider: AiProvider | '';
    baseUrl: string;
    model: string;
    session: string;
  }>({
    apiKey: '',
    provider: '',
    baseUrl: '',
    model: '',
    session: DEFAULT_OPENCODE_SESSION,
  });

  const [toast, setToast] = useState<{ message: string; error?: boolean } | null>(null);

  const load = useCallback(async () => {
    if (!isSuperAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [nextStatus, mode] = await Promise.all([
        getAiStatus(),
        getExecutionMode().catch(() => null),
      ]);
      setStatus(nextStatus);
      setMasterMode(mode?.mode ?? null);
      setKeyForm((current) => ({
        apiKey: current.apiKey,
        provider: current.provider || nextStatus.provider,
        baseUrl: current.baseUrl || nextStatus.baseUrl,
        model: current.model || nextStatus.model,
        session: current.session || nextStatus.session || DEFAULT_OPENCODE_SESSION,
      }));
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : 'AI status load failed',
        error: true,
      });
    } finally {
      setLoading(false);
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function activate(plan: AiPlan) {
    if (!isSuperAdmin || savingPlan) return;

    if (status?.plan === plan) {
      // Clicking the already-active LLM plan is the shortcut to its key form.
      if (plan === 'llm') {
        setShowKeyForm(true);
        setToast({ message: 'LLM Fallback active — API key configure/validate করুন' });
        return;
      }
      setToast({
        message:
          'একটি plan সবসময় active থাকতে হবে। অন্যটা ON করলে এটা automatic OFF হবে।',
        error: true,
      });
      return;
    }

    setSavingPlan(plan);
    try {
      const result = await setAiPlan(plan);
      setStatus(result.status);

      if (plan === 'llm') {
        // Requirement: selecting LLM Fallback always reveals its key form.
        setShowKeyForm(true);
        if (!result.status.hasKey || result.status.lastStatus !== 'ok') {
          setToast({
            message: result.status.hasKey
              ? `LLM active, কিন্তু ${STATUS_LABEL[result.status.lastStatus]}`
              : 'LLM active, কিন্তু API key নেই — এখনই configure করুন',
            error: true,
          });
        } else {
          setToast({
            message: 'Plan B (LLM Fallback) active — Plan A automatic OFF',
          });
        }
      } else {
        setToast({
          message: 'Plan A (Scripted Playwright) active — Plan B automatic OFF',
        });
      }
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : 'Plan switch failed',
        error: true,
      });
    } finally {
      setSavingPlan(null);
    }
  }

  function changeProvider(provider: AiProvider) {
    const defaults = providerDefaults(provider);
    setKeyForm((current) => ({
      ...current,
      provider,
      baseUrl: defaults.baseUrl,
      model: defaults.model,
      session: current.session || DEFAULT_OPENCODE_SESSION,
    }));
  }

  async function submitKey() {
    if (keySaving) return;
    if (!keyForm.apiKey.trim()) {
      setToast({ message: 'API key দিন', error: true });
      return;
    }
    const provider = keyForm.provider || status?.provider || 'openai';

    setKeySaving(true);
    try {
      const result = await saveLlmKey({
        apiKey: keyForm.apiKey.trim(),
        provider,
        baseUrl: keyForm.baseUrl.trim() || undefined,
        model: keyForm.model.trim() || undefined,
        session:
          provider === 'openai'
            ? undefined
            : keyForm.session.trim() || DEFAULT_OPENCODE_SESSION,
      });
      setStatus(result.status);
      setKeyForm((current) => ({ ...current, apiKey: '' }));
      setShowKey(false);

      if (result.check.status === 'ok') {
        setToast({ message: 'API key connected — credit/balance OK' });
      } else {
        setToast({
          message: `Key saved, but ${STATUS_LABEL[result.check.status]}. ${result.check.message}`,
          error: true,
        });
      }
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : 'API key save failed',
        error: true,
      });
    } finally {
      setKeySaving(false);
    }
  }

  async function checkKeyNow() {
    if (validating) return;
    setValidating(true);
    try {
      const check = await validateLlmKey();
      const next = await getAiStatus();
      setStatus(next);
      setToast({
        message:
          check.status === 'ok'
            ? 'API key ও credit ঠিক আছে'
            : `${STATUS_LABEL[check.status]} — ${check.message}`,
        error: check.status !== 'ok',
      });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : 'Validation failed',
        error: true,
      });
    } finally {
      setValidating(false);
    }
  }

  async function removeKey() {
    if (!window.confirm('LLM API key মুছে ফেলবেন?')) return;
    try {
      const next = await deleteLlmKey();
      setStatus(next);
      setToast({ message: 'API key removed' });
    } catch (error) {
      setToast({
        message: error instanceof Error ? error.message : 'Remove failed',
        error: true,
      });
    }
  }

  if (!isSuperAdmin) {
    return (
      <div className="demo-note">
        <strong>Permission নেই:</strong> AI Control Center শুধু Super Admin-এর জন্য।
      </div>
    );
  }

  const bannerVisible =
    status?.plan === 'llm' && (!status.hasKey || status.lastStatus !== 'ok');

  return (
    <>
      <div className="demo-page-head">
        <div>
          <h2>AI Control Center</h2>
          <p className="demo-page-sub">
            Plan A আর Plan B একসাথে চলবে না — একটি active থাকলে অন্যটি automatic OFF
          </p>
        </div>
        <div className="demo-actions">
          <button className="demo-btn ghost" type="button" onClick={() => void load()}>
            <Icon name="trend-up" size={15} />
            রিফ্রেশ
          </button>
        </div>
      </div>

      {toast ? (
        <div className={`live-toast ${toast.error ? 'error' : ''}`} role="status">
          {toast.message}
        </div>
      ) : null}

      {bannerVisible ? (
        <div className="ai-banner" role="alert">
          <span className="ai-banner-icon">
            <Icon name="alert" size={22} />
          </span>
          <div>
            <strong>
              Your AI API package/recharge is not purchased or is inactive. Please
              purchase/renew it to continue.
            </strong>
            <p>
              আপনার AI API প্যাকেজ/রিচার্জ কেনা হয়নি বা নিষ্ক্রিয়। চালিয়ে যেতে অনুগ্রহ
              করে প্যাকেজ কিনুন/রিনিউ করুন।
            </p>
            <p className="ai-banner-meta">
              Status: {status ? STATUS_LABEL[status.lastStatus] : '—'}
              {status?.lastError ? ` · ${status.lastError}` : ''}
            </p>
            <button
              className="demo-btn primary sm"
              type="button"
              onClick={() => setShowKeyForm(true)}
            >
              <Icon name="settings" size={14} />
              Configure API Key
            </button>
          </div>
        </div>
      ) : null}

      {masterMode === 'api' ? (
        <div className="demo-note" style={{ marginBottom: 14 }}>
          <strong>Master mode = API:</strong> AI plan execute করতে Settings → Upstream
          Execution Mode = <b>AI</b> করুন। Plan পছন্দ এখনই save করা যাবে।
        </div>
      ) : null}

      {loading ? (
        <div className="demo-card">
          <div className="live-loading">
            <div className="live-spinner" />
            AI status লোড হচ্ছে…
          </div>
        </div>
      ) : (
        <section className="demo-settings-grid">
          <div style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
            <article className="demo-card ai-plan-card">
              <div className="demo-card-head">
                <div>
                  <h3>Plan A — Scripted Playwright</h3>
                  <p>Fixed selector, deterministic browser automation · কোনো AI key লাগে না</p>
                </div>
                <span className={`demo-badge ${status?.plan === 'playwright' ? 'green' : 'gray'}`}>
                  {status?.plan === 'playwright' ? 'ACTIVE' : 'OFF'}
                </span>
              </div>
              <div className="ai-plan-foot">
                <p className="demo-cell-sub">
                  Login → recharge page → Custom Range → days → Confirm. প্রতিটি ধাপ
                  verify করা হয়; UI বদলালে auto-failover হবে।
                </p>
                <Toggle
                  on={status?.plan === 'playwright'}
                  disabled={savingPlan !== null}
                  label="Scripted Playwright plan"
                  onToggle={() => void activate('playwright')}
                />
              </div>
            </article>

            <article className={`demo-card ai-plan-card ${status?.plan === 'llm' ? 'active' : ''}`}>
              <div className="demo-card-head">
                <div>
                  <h3>Plan B — LLM Fallback</h3>
                  <p>Selector fail হলে LLM শুধু element খুঁজে · amount/days কোডই বসায়</p>
                </div>
                <span className={`demo-badge ${status?.plan === 'llm' ? 'purple' : 'gray'}`}>
                  {status?.plan === 'llm' ? 'ACTIVE' : 'OFF'}
                </span>
              </div>
              <div className="ai-plan-foot">
                <p className="demo-cell-sub">
                  Credential/OTP/cookie কখনো LLM-এ যায় না। শুধু visible element-এর
                  role/text/placeholder পাঠানো হয়।
                </p>
                <div className="ai-plan-actions">
                  <button
                    className="demo-btn ghost sm"
                    type="button"
                    onClick={() => setShowKeyForm((current) => !current)}
                  >
                    <Icon name="settings" size={14} />
                    API Key
                  </button>
                  <Toggle
                    on={status?.plan === 'llm'}
                    disabled={savingPlan !== null}
                    label="LLM fallback plan"
                    onToggle={() => void activate('llm')}
                  />
                </div>
              </div>
            </article>

            {showKeyForm ? (
              <article className="demo-card" id="llm-config">
                <div className="demo-card-head">
                  <div>
                    <h3>LLM API Key Configuration</h3>
                    <p>
                      OpenAI-compatible / OpenCode.ai Go · key encrypted at rest
                    </p>
                  </div>
                  <span
                    className={`demo-badge ${
                      status?.hasKey
                        ? status.lastStatus === 'ok'
                          ? 'green'
                          : 'amber'
                        : 'red'
                    }`}
                  >
                    {status?.hasKey
                      ? status.lastStatus === 'ok'
                        ? 'KEY OK'
                        : 'KEY SAVED'
                      : 'NO KEY'}
                  </span>
                </div>

                <div className="live-form-grid">
                  <div className="live-field full">
                    <label htmlFor="llm-provider">Provider</label>
                    <select
                      id="llm-provider"
                      value={keyForm.provider || status?.provider || 'openai'}
                      onChange={(event) =>
                        changeProvider(event.target.value as AiProvider)
                      }
                    >
                      {PROVIDERS.map((provider) => (
                        <option key={provider.value} value={provider.value}>
                          {provider.label}
                        </option>
                      ))}
                    </select>
                    <small>
                      OpenCode.ai Go/PAYG আলাদা endpoint path ও{' '}
                      <code>x-opencode-session</code> header ব্যবহার করে।
                    </small>
                  </div>

                  <div className="live-field full">
                    <label htmlFor="llm-api-key">API Key</label>
                    <div className="ai-key-row" data-no-translate>
                      <input
                        id="llm-api-key"
                        type={showKey ? 'text' : 'password'}
                        value={keyForm.apiKey}
                        autoComplete="off"
                        placeholder={
                          status?.hasKey
                            ? '•••••••• saved — replace করতে নতুন key দিন'
                            : providerDefaults(
                                keyForm.provider || status?.provider || 'openai',
                              ).keyPlaceholder
                        }
                        onChange={(event) =>
                          setKeyForm((current) => ({
                            ...current,
                            apiKey: event.target.value,
                          }))
                        }
                      />
                      <button
                        className="demo-btn ghost sm"
                        type="button"
                        onClick={() => setShowKey((current) => !current)}
                        aria-label={showKey ? 'Hide key' : 'Show key'}
                      >
                        <Icon name={showKey ? 'eye-off' : 'eye'} size={15} />
                      </button>
                    </div>
                    <small>
                      AES-256-GCM encrypted; key কখনো UI/API response বা log-এ ফেরত
                      যায় না।
                    </small>
                  </div>

                  <div className="live-field">
                    <label htmlFor="llm-base-url">Base URL</label>
                    <input
                      id="llm-base-url"
                      value={keyForm.baseUrl}
                      placeholder={
                        providerDefaults(
                          keyForm.provider || status?.provider || 'openai',
                        ).baseUrl
                      }
                      onChange={(event) =>
                        setKeyForm((current) => ({
                          ...current,
                          baseUrl: event.target.value,
                        }))
                      }
                    />
                    <small>https-only; public endpoint</small>
                  </div>

                  <div className="live-field">
                    <label htmlFor="llm-model">Model</label>
                    <input
                      id="llm-model"
                      value={keyForm.model}
                      placeholder={
                        providerDefaults(
                          keyForm.provider || status?.provider || 'openai',
                        ).model
                      }
                      onChange={(event) =>
                        setKeyForm((current) => ({
                          ...current,
                          model: event.target.value,
                        }))
                      }
                    />
                    <small>
                      OpenAI-compatible chat model · OpenCode Go default
                      deepseek-v4.1-flash
                    </small>
                  </div>

                  {(keyForm.provider || status?.provider) !== 'openai' ? (
                    <div className="live-field full">
                      <label htmlFor="llm-session">OpenCode Session ID</label>
                      <input
                        id="llm-session"
                        value={keyForm.session}
                        placeholder={DEFAULT_OPENCODE_SESSION}
                        onChange={(event) =>
                          setKeyForm((current) => ({
                            ...current,
                            session: event.target.value,
                          }))
                        }
                      />
                      <small>
                        OpenCode Go-এর জন্য required header; default{' '}
                        {DEFAULT_OPENCODE_SESSION}
                      </small>
                    </div>
                  ) : null}
                </div>

                {status?.lastError ? (
                  <p className="live-error" style={{ marginTop: 10 }}>
                    {status.lastError}
                  </p>
                ) : null}

                <div className="live-form-actions">
                  <button
                    className="demo-btn primary"
                    type="button"
                    onClick={() => void submitKey()}
                    disabled={keySaving}
                  >
                    <Icon name="check" size={14} />
                    {keySaving ? 'Connecting…' : 'Save & Validate'}
                  </button>
                  <button
                    className="demo-btn ghost"
                    type="button"
                    onClick={() => void checkKeyNow()}
                    disabled={validating || !status?.hasKey}
                  >
                    <Icon name="trend-up" size={14} />
                    {validating ? 'Checking…' : 'Validate Now'}
                  </button>
                  {status?.hasKey ? (
                    <button
                      className="demo-btn danger"
                      type="button"
                      onClick={() => void removeKey()}
                    >
                      Remove Key
                    </button>
                  ) : null}
                </div>

                {status?.hasKey ? (
                  <div className="profile-section" style={{ marginTop: 16 }}>
                    <div className="demo-card-head" style={{ marginBottom: 8 }}>
                      <div>
                        <h4 style={{ margin: 0 }}>Saved Configuration</h4>
                        <p className="demo-cell-sub" style={{ margin: '3px 0 0' }}>
                          যাচাই করুন ঠিক কী save হয়েছে
                        </p>
                      </div>
                      <button
                        className="demo-btn ghost sm"
                        type="button"
                        onClick={() => {
                          setShowKeyForm(true);
                          window.setTimeout(
                            () => document.getElementById('llm-api-key')?.focus(),
                            50,
                          );
                        }}
                      >
                        <Icon name="edit" size={13} /> Edit
                      </button>
                    </div>
                    <div className="profile-row">
                      <span className="profile-label">Provider</span>
                      <span className="profile-value">
                        {PROVIDERS.find((item) => item.value === status.provider)?.label ??
                          status.provider}
                      </span>
                    </div>
                    <div className="profile-row">
                      <span className="profile-label">API Key</span>
                      <span className="profile-value mono" data-no-translate>
                        {status.apiKeyPreview ?? '••••••••'}
                      </span>
                    </div>
                    <div className="profile-row">
                      <span className="profile-label">Base URL</span>
                      <span className="profile-value mono" data-no-translate>
                        {status.baseUrl}
                      </span>
                    </div>
                    <div className="profile-row">
                      <span className="profile-label">Model</span>
                      <span className="profile-value mono" data-no-translate>
                        {status.model}
                      </span>
                    </div>
                    {status.provider !== 'openai' ? (
                      <div className="profile-row">
                        <span className="profile-label">Session</span>
                        <span className="profile-value mono" data-no-translate>
                          {status.session}
                        </span>
                      </div>
                    ) : null}
                    <p className="demo-cell-sub" style={{ margin: '8px 0 0' }}>
                      Security: full API key কখনো API/UI-তে ফেরত পাঠানো হয় না; শুধু শেষ ৪ অক্ষর দেখানো হয়।
                      পরিবর্তন করতে Edit চেপে নতুন key/base URL/model save করুন।
                    </p>
                  </div>
                ) : null}
              </article>
            ) : null}
          </div>

          <aside style={{ display: 'grid', gap: 14, alignContent: 'start' }}>
            <article className="demo-card">
              <div className="demo-card-head">
                <div>
                  <h3>LLM Status</h3>
                  <p>Provider health ও credit</p>
                </div>
                <span
                  className={`demo-badge ${
                    status ? statusTone(status.lastStatus) : 'gray'
                  }`}
                >
                  {status ? STATUS_LABEL[status.lastStatus] : '—'}
                </span>
              </div>

              <div className="ai-status-list">
                <div className="ai-status-row">
                  <span>Active plan</span>
                  <strong>{status?.plan === 'llm' ? 'Plan B' : 'Plan A'}</strong>
                </div>
                <div className="ai-status-row">
                  <span>API key</span>
                  <strong>{status?.hasKey ? 'Saved' : 'Not set'}</strong>
                </div>
                <div className="ai-status-row">
                  <span>Provider</span>
                  <strong>
                    {status
                      ? PROVIDERS.find((item) => item.value === status.provider)
                          ?.label ?? status.provider
                      : '—'}
                  </strong>
                </div>
                <div className="ai-status-row">
                  <span>Model</span>
                  <strong>{status?.model ?? '—'}</strong>
                </div>
                {status?.provider !== 'openai' ? (
                  <div className="ai-status-row">
                    <span>Session</span>
                    <strong>{status?.session || DEFAULT_OPENCODE_SESSION}</strong>
                  </div>
                ) : null}
                <div className="ai-status-row">
                  <span>Base URL</span>
                  <strong style={{ wordBreak: 'break-all', textAlign: 'right' }}>
                    {status?.baseUrl ?? '—'}
                  </strong>
                </div>
                <div className="ai-status-row">
                  <span>Last checked</span>
                  <strong>{formatDateTime(status?.lastCheckedAt) || '—'}</strong>
                </div>
                <div className="ai-status-row">
                  <span>Master mode</span>
                  <strong>{masterMode ? masterMode.toUpperCase() : '—'}</strong>
                </div>
              </div>
            </article>

            <article className="demo-card">
              <div className="demo-card-head">
                <div>
                  <h3>Safety Guards</h3>
                  <p>প্রতিটি financial step-এ যাচাই</p>
                </div>
              </div>
              <ul className="ai-safety">
                <li>DB-তে একটিমাত্র plan — দুটো একসাথে ON অসম্ভব</li>
                <li>UI change হলে audit log + auto-failover (একবার)</li>
                <li>LLM শুধু element খোঁজে; amount/days কোড বসায়</li>
                <li>Confirm-এর আগে username, duration, amount, balance যাচাই</li>
                <li>Key invalid/quota হলে recharge pause — কোনো silent fallback নয়</li>
                <li>সফলতা আসল recharge POST response দেখে নির্ধারিত</li>
              </ul>
            </article>
          </aside>
        </section>
      )}
    </>
  );
}
