'use client';

import { useEffect, useState } from 'react';

const PAGE_SIZES = [10, 50, 100, 500, 'all'] as const;
export type PageSize = (typeof PAGE_SIZES)[number] | number;

export function PaginationBar({
  page,
  totalPages,
  total,
  limit,
  onPageChange,
  onLimitChange,
  disabled,
}: {
  page: number;
  totalPages: number;
  total: number;
  limit: PageSize;
  onPageChange: (page: number) => void;
  onLimitChange: (limit: PageSize) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState(String(page));

  useEffect(() => {
    setDraft(String(page));
  }, [page]);

  const all = limit === 'all';
  const rows = all ? total : Number(limit) || 10;
  const start = total === 0 || all ? (total > 0 ? 1 : 0) : (page - 1) * rows + 1;
  const end = all ? total : Math.min(page * rows, total);

  function commit() {
    const parsed = Number(draft);
    if (!Number.isFinite(parsed) || parsed < 1) {
      setDraft(String(page));
      return;
    }
    const next = Math.min(Math.max(1, Math.trunc(parsed)), Math.max(1, totalPages));
    onPageChange(next);
    setDraft(String(next));
  }

  return (
    <div className="demo-pagination clients-pagination">
      <span>
        Showing {start}–{end} of {total}
      </span>
      <div className="demo-pagination-actions">
        <label className="page-size-control">
          <span>Rows</span>
          <select
            className="demo-select"
            value={String(limit)}
            disabled={disabled}
            onChange={(event) => {
              const value = event.target.value;
              onLimitChange(value === 'all' ? 'all' : Number(value));
            }}
            aria-label="Rows per page"
          >
            {PAGE_SIZES.map((size) => (
              <option key={String(size)} value={String(size)}>
                {size === 'all' ? 'All' : size}
              </option>
            ))}
          </select>
        </label>
        <button
          className="demo-page-btn"
          type="button"
          disabled={disabled || all || page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
        >
          Previous
        </button>
        <span className="page-jump-control">
          <span>Page</span>
          <input
            type="text"
            inputMode="numeric"
            value={draft}
            disabled={disabled || all}
            onChange={(event) => setDraft(event.target.value.replace(/[^0-9]/g, ''))}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === 'Enter') commit();
            }}
            aria-label="Go to page"
          />
          <span>/ {Math.max(1, totalPages)}</span>
        </span>
        <button
          className="demo-page-btn"
          type="button"
          disabled={disabled || all || page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
        >
          Next
        </button>
      </div>
    </div>
  );
}
