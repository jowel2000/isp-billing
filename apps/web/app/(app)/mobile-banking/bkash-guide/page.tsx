'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Icon } from '@/components/icon';
import { getBkashSettings } from '@/lib/live-api';
import { useLiveAuth } from '@/lib/live-auth';

const FALLBACK_WEBHOOK =
  'https://your-domain/api/v1/webhooks/bkash/<tenant-id>';

export default function BkashGuidePage() {
  const { user } = useLiveAuth();
  const canAccess =
    user?.role === 'super_admin' ||
    (user?.permissions.includes('mobile_banking.access') ?? false);
  const [webhookUrl, setWebhookUrl] = useState(FALLBACK_WEBHOOK);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (user && !canAccess) {
      window.location.replace('/dashboard');
      return;
    }
    if (!canAccess) return;
    let active = true;
    getBkashSettings()
      .then((settings) => {
        if (active && settings.webhookUrl) setWebhookUrl(settings.webhookUrl);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [user, canAccess]);

  async function copyWebhook() {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2200);
    } catch {
      setCopied(false);
    }
  }

  return (
    <>
      <div className="demo-page-head bkash-guide-head">
        <div>
          <h2>bKash API Setup Guide</h2>
          <p className="demo-page-sub">
            bKash API credentials ও webhook ধাপে ধাপে সেটআপ করুন।
          </p>
        </div>
        <Link href="/mobile-banking" className="demo-btn primary">
          <Icon name="arrow-right" size={15} className="bkash-back-icon" />
          Back to Settings
        </Link>
      </div>

      <div className="bkash-guide-callout">
        <strong>শুধু bKash:</strong> এই guide ও settings শুধু bKash API-এর জন্য।
        Nagad/Rocket-এর API credential এখানে যোগ করা যাবে না।
      </div>

      <article className="demo-card">
        <div className="demo-card-head">
          <div>
            <h3>Setup Steps</h3>
            <p>নিচের ধাপগুলো ক্রমানুসারে follow করুন।</p>
          </div>
        </div>

        <div className="bkash-guide-steps">
          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">1</span>
            <div>
              <h4>bKash Merchant / Developer Account নিন</h4>
              <p>
                bKash Merchant account থাকতে হবে। bKash Developer Portal-এ
                login করে API integration-এর জন্য application তৈরি করুন।
              </p>
            </div>
          </div>

          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">2</span>
            <div>
              <h4>API Credentials সংগ্রহ করুন</h4>
              <p>Application থেকে নিচের four values সংগ্রহ করুন:</p>
              <ul>
                <li>
                  <code>App Key</code> — application identifier
                </li>
                <li>
                  <code>App Secret</code> — secret key (কাউকে দেখাবেন না)
                </li>
                <li>
                  <code>Username</code> — bKash API username
                </li>
                <li>
                  <code>Password</code> — bKash API password
                </li>
              </ul>
            </div>
          </div>

          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">3</span>
            <div>
              <h4>Environment ও API Base URL নির্বাচন করুন</h4>
              <p>
                প্রথমে <strong>Sandbox</strong> দিয়ে test করুন। সব ঠিক হলে{' '}
                <strong>Live</strong> করুন।
              </p>
              <ul>
                <li>
                  Sandbox:{' '}
                  <code>https://tokenized.sandbox.bka.sh/v1.2.0-beta</code>
                </li>
                <li>
                  Live: <code>https://tokenized.pay.bka.sh/v1.2.0-beta</code>
                </li>
              </ul>
            </div>
          </div>

          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">4</span>
            <div>
              <h4>Mobile Banking → bKash API Form পূরণ করুন</h4>
              <p>
                Mobile Banking পেজে <strong>bKash API &amp; Webhook</strong>{' '}
                card-এ API Base URL, App Key, App Secret, Username ও Password
                দিন। Environment ও Enabled toggle ঠিক করুন, তারপর Save করুন।
              </p>
            </div>
          </div>

          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">5</span>
            <div>
              <h4>Webhook URL ও Secret সেট করুন</h4>
              <p>
                নিচের Webhook URL copy করে bKash merchant portal-এর webhook
                settings-এ দিন। একই secret value এই page-এর Webhook Secret
                field-এ দিন এবং Webhook চালু করুন।
              </p>
              <div className="bkash-guide-url">
                <input value={webhookUrl} readOnly />
                <button
                  className="demo-btn sm primary"
                  type="button"
                  onClick={copyWebhook}
                >
                  <Icon name="invoice" size={14} />
                  {copied ? 'Copied' : 'Copy URL'}
                </button>
              </div>
              <p>
                Webhook call-এ <code>x-bkash-webhook-secret</code> header
                পাঠাতে হবে; system secret verify করে event log করবে।
              </p>
            </div>
          </div>

          <div className="bkash-guide-step">
            <span className="bkash-guide-step-num">6</span>
            <div>
              <h4>Test ও Status যাচাই করুন</h4>
              <p>
                Save করার পর card-এ <strong>Enabled</strong> ও{' '}
                <strong>Webhook configured</strong> badge দেখুন। Sandbox-এ
                test payment করুন; সফল হলে Live environment-এ switch করুন।
              </p>
            </div>
          </div>
        </div>
      </article>

      <div className="demo-note">
        <strong>Security:</strong> App Secret, Password ও Webhook Secret
        backend-এ encrypted থাকে। UI-তে saved secret আবার দেখানো হয় না—পরিবর্তন
        করতে নতুন value দিন। Secret কোথাও screenshot বা chat-এ share করবেন না।
      </div>

      <div className="demo-actions">
        <Link href="/mobile-banking" className="demo-btn primary">
          <Icon name="arrow-right" size={15} className="bkash-back-icon" />
          Back to Settings
        </Link>
      </div>
    </>
  );
}
