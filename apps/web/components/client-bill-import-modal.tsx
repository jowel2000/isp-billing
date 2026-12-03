'use client';

import { useState } from 'react';
import { Icon } from '@/components/icon';
import type { ClientBillImportPreview } from '@/lib/live-api';
import {
  applyClientBillImport,
  downloadClientBillTemplate,
  formatPaisa,
  previewClientBillImport,
} from '@/lib/live-api';

const AREAS = [
  { key: 'BHABANIPUR', defaultBill: 650 },
  { key: 'MOCHAGORA', defaultBill: 500 },
] as const;

const VISIBLE_ROW_LIMIT = 100;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'অজানা ত্রুটি';
}

export function ClientBillImportModal({
  canImport,
  onClose,
  onApplied,
}: {
  canImport: boolean;
  onClose: () => void;
  onApplied: (message: string) => void;
}) {
  const [tab, setTab] = useState<'export' | 'import'>('export');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ClientBillImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');

  async function handleDownload(area: (typeof AREAS)[number]['key']) {
    setDownloading(area);
    setError('');
    try {
      await downloadClientBillTemplate(area);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setDownloading(null);
    }
  }

  async function handleFile(selected?: File) {
    setFile(selected ?? null);
    setPreview(null);
    setConfirmed(false);
    setError('');
    if (!selected) return;
    if (!/\.xlsx$/i.test(selected.name)) {
      setError('শুধু .xlsx ফাইল আপলোড করুন।');
      return;
    }

    setBusy(true);
    try {
      setPreview(await previewClientBillImport(selected));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleApply() {
    if (!preview || preview.updates.length === 0 || !confirmed) return;
    setBusy(true);
    setError('');
    try {
      const result = await applyClientBillImport(preview.updates);
      onApplied(`${result.updated} টি ক্লায়েন্টের মাসিক বিল আপডেট হয়েছে।`);
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="live-modal-backdrop" onMouseDown={onClose}>
      <div
        className="live-modal wide"
        role="dialog"
        aria-modal="true"
        aria-label="Import or export monthly bills"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="live-modal-head">
          <div>
            <h3>Import / Export · মাসিক বিল</h3>
            <p>এরিয়া অনুযায়ী এক্সেল ফাইল ডাউনলোড বা আপডেট আপলোড করুন</p>
          </div>
          <button
            className="live-modal-close"
            type="button"
            onClick={onClose}
            aria-label="বন্ধ করুন"
          >
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="bill-bulk-tabs" role="tablist">
          <button
            className={`demo-btn ${tab === 'export' ? 'primary' : ''}`}
            type="button"
            role="tab"
            aria-selected={tab === 'export'}
            onClick={() => setTab('export')}
          >
            <Icon name="download" size={14} /> Export
          </button>
          {canImport ? (
            <button
              className={`demo-btn ${tab === 'import' ? 'primary' : ''}`}
              type="button"
              role="tab"
              aria-selected={tab === 'import'}
              onClick={() => setTab('import')}
            >
              <Icon name="check" size={14} /> Import
            </button>
          ) : null}
        </div>

        {tab === 'export' ? (
          <div className="bill-bulk-section">
            <p className="bill-bulk-note">
              প্রতিটি এরিয়ার জন্য আলাদা <strong>.xlsx</strong> তৈরি হয়। Monthly Bill
              কলামে নির্ধারিত ডিফল্ট টাকা শুধু ফাইলে লেখা হয় — এক্সপোর্টের সময়
              ডেটাবেসে কোনো পরিবর্তন হয় না। ফাইল সম্পাদনা করে Import ট্যাবে আপলোড করুন।
            </p>
            <div className="bill-bulk-downloads">
              {AREAS.map((area) => (
                <div className="bill-bulk-card" key={area.key}>
                  <strong>{area.key}</strong>
                  <span>Default Monthly Bill: ৳{area.defaultBill}</span>
                  <button
                    className="demo-btn primary"
                    type="button"
                    disabled={downloading !== null}
                    onClick={() => void handleDownload(area.key)}
                  >
                    <Icon name="download" size={14} />
                    {downloading === area.key ? 'ডাউনলোড হচ্ছে…' : `${area.key} .xlsx`}
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="bill-bulk-section">
            <p className="bill-bulk-note">
              Username, Reference ID, Mobile Number, Address ও Monthly Bill কলামসহ
              .xlsx ফাইল আপলোড করুন। Reference ID (অথবা Username) দিয়ে ক্লায়েন্ট
              মিলানো হয়। প্রথমে প্রিভিউ দেখাবে, তারপর নিশ্চিত করলে ডেটাবেস আপডেট হবে।
            </p>

            <input
              className="bill-bulk-file"
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(event) => void handleFile(event.target.files?.[0])}
              aria-label="Excel ফাইল নির্বাচন করুন"
            />
            {file ? <p className="bill-bulk-file-name">ফাইল: {file.name}</p> : null}

            {busy ? <div className="live-loading"><div className="live-spinner" /> যাচাই হচ্ছে…</div> : null}

            {preview ? (
              <>
                <div className="bill-bulk-summary">
                  <div><span>মোট রো</span><strong>{preview.totalRows}</strong></div>
                  <div><span>বৈধ</span><strong>{preview.validRows}</strong></div>
                  <div><span>ত্রুটি</span><strong>{preview.errorRows}</strong></div>
                  <div><span>বদলাবে</span><strong>{preview.changedRows}</strong></div>
                  <div><span>অপরিবর্তিত</span><strong>{preview.unchangedRows}</strong></div>
                </div>

                {preview.rows.some((row) => row.errors.length > 0) ? (
                  <div className="bill-bulk-errors">
                    <strong>রো-ভিত্তিক ত্রুটি</strong>
                    <ul>
                      {preview.rows
                        .filter((row) => row.errors.length > 0)
                        .slice(0, 20)
                        .map((row) => (
                          <li key={row.row}>
                            Row {row.row}: {row.errors.join('; ')}
                          </li>
                        ))}
                    </ul>
                  </div>
                ) : null}

                <div className="demo-table-wrap bill-bulk-table">
                  <table className="demo-table">
                    <thead>
                      <tr>
                        <th>Row</th>
                        <th>Reference / Username</th>
                        <th>Client</th>
                        <th>Area</th>
                        <th>Current</th>
                        <th>New</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.slice(0, VISIBLE_ROW_LIMIT).map((row) => (
                        <tr key={row.row}>
                          <td>{row.row}</td>
                          <td className="mono">{row.referenceId || row.username || '—'}</td>
                          <td>{row.clientName ?? <span className="bill-bulk-bad">Not matched</span>}</td>
                          <td>{row.area ?? '—'}</td>
                          <td>
                            {row.currentMonthlyBillTaka === null
                              ? '—'
                              : formatPaisa(Math.round(row.currentMonthlyBillTaka * 100))}
                          </td>
                          <td>
                            {row.errors.length > 0
                              ? row.errors.join('; ')
                              : formatPaisa(Math.round(row.newMonthlyBillTaka * 100))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {preview.rows.length > VISIBLE_ROW_LIMIT ? (
                    <p className="bill-bulk-note">
                      প্রথম {VISIBLE_ROW_LIMIT} রো দেখানো হচ্ছে। মোট {preview.rows.length} রো যাচাই করা হয়েছে।
                    </p>
                  ) : null}
                </div>

                <label className="bill-bulk-check">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  <span>উপরের প্রিভিউ যাচাই করেছি</span>
                </label>
              </>
            ) : null}

            {error ? <div className="live-error">{error}</div> : null}

            <div className="live-form-actions">
              <button className="demo-btn" type="button" onClick={onClose}>
                বাতিল
              </button>
              <button
                className="demo-btn primary"
                type="button"
                disabled={busy || !preview || preview.updates.length === 0 || !confirmed}
                onClick={() => void handleApply()}
              >
                <Icon name="check" size={14} />
                {preview
                  ? `${preview.updates.length} আপডেট প্রয়োগ করুন`
                  : 'প্রয়োগ করুন'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
