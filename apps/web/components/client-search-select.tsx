'use client';

import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '@/lib/live-api';
import { getClient, getClients } from '@/lib/live-api';
import { Icon } from './icon';

interface ClientSearchSelectProps {
  value: string;
  onChange: (client: ApiClient | null) => void;
  placeholder?: string;
}

/**
 * Searchable client combobox. The panel is anchored below the trigger and
 * never flips upward; keyboard arrows/Enter and mouse selection both work.
 */
export function ClientSearchSelect({
  value,
  onChange,
  placeholder = 'সব ক্লায়েন্ট',
}: ClientSearchSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [options, setOptions] = useState<ApiClient[]>([]);
  const [selected, setSelected] = useState<ApiClient | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!value) {
      setSelected(null);
      return;
    }
    if (selected?.id === value) return;

    let active = true;
    getClient(value)
      .then((client) => {
        if (active) setSelected(client);
      })
      .catch(() => {
        if (active) setSelected(null);
      });
    return () => {
      active = false;
    };
  }, [value, selected?.id]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      getClients({ search: query.trim() || undefined, limit: 20 })
        .then((result) => {
          if (active) {
            setOptions(result.data);
            setActiveIndex(0);
          }
        })
        .catch(() => {
          if (active) setOptions([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 250);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    const onDocumentDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocumentDown);
    return () => document.removeEventListener('mousedown', onDocumentDown);
  }, [open]);

  useEffect(() => {
    if (open) {
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const flat: Array<ApiClient | null> = [null, ...options];

  function choose(client: ApiClient | null) {
    setSelected(client);
    onChange(client);
    setOpen(false);
    setQuery('');
  }

  function openPanel() {
    setOpen(true);
    setActiveIndex(0);
  }

  return (
    <div className="client-search-select" ref={rootRef}>
      <button
        className="client-search-trigger"
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPanel())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openPanel();
          }
        }}
      >
        <Icon name="search" size={15} />
        <span className="client-search-value">
          {selected ? (
            <>
              <strong>{selected.name}</strong>
              <small data-no-translate>
                {selected.publicId}
                {selected.paymentCode ? ` · Ref ${selected.paymentCode}` : ''}
              </small>
            </>
          ) : (
            placeholder
          )}
        </span>
        <Icon name="chevron-right" size={14} />
      </button>

      {open ? (
        <div className="client-search-panel">
          <div className="client-search-input">
            <Icon name="search" size={14} />
            <input
              ref={inputRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="নাম, Client ID, username বা মোবাইল…"
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  setActiveIndex((index) => Math.min(flat.length - 1, index + 1));
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  setActiveIndex((index) => Math.max(0, index - 1));
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  choose(flat[activeIndex] ?? null);
                } else if (event.key === 'Escape') {
                  setOpen(false);
                }
              }}
            />
          </div>

          <div className="client-search-list" role="listbox">
            <button
              type="button"
              role="option"
              aria-selected={!value}
              className={`client-search-option ${activeIndex === 0 ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(0)}
              onClick={() => choose(null)}
            >
              <strong>সব ক্লায়েন্ট</strong>
              <small>ফিল্টার ছাড়া সব এন্ট্রি</small>
            </button>

            {options.map((client, index) => {
              const itemIndex = index + 1;
              return (
                <button
                  key={client.id}
                  type="button"
                  role="option"
                  aria-selected={value === client.id}
                  className={`client-search-option ${
                    activeIndex === itemIndex ? 'active' : ''
                  }`}
                  onMouseEnter={() => setActiveIndex(itemIndex)}
                  onClick={() => choose(client)}
                >
                  <strong>{client.name}</strong>
                  <small data-no-translate>
                    {client.publicId}
                    {client.paymentCode ? ` · Ref ${client.paymentCode}` : ''}
                    {client.pppoeUsername ? ` · ${client.pppoeUsername}` : ''}
                  </small>
                </button>
              );
            })}

            {loading ? (
              <div className="client-search-empty">খোঁজা হচ্ছে…</div>
            ) : options.length === 0 ? (
              <div className="client-search-empty">কোনো ক্লায়েন্ট পাওয়া যায়নি</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
