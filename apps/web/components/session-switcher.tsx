'use client';

import { useEffect, useRef, useState } from 'react';
import { revokeRefreshToken } from '@/lib/api';
import {
  getActiveSession,
  listSessions,
  removeSession,
  setActiveSession,
  type SessionSlot,
} from '@/lib/session-store';
import { Icon } from './icon';

function initials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('');
}

function pathFor(slot: SessionSlot) {
  return slot.user.role === 'client' ? '/portal' : '/dashboard';
}

export function SessionSwitcher() {
  const [open, setOpen] = useState(false);
  const [sessions, setSessions] = useState<SessionSlot[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  function refresh() {
    setSessions(listSessions());
    setActiveId(getActiveSession()?.id ?? null);
  }

  useEffect(() => {
    refresh();
    const onStorage = () => refresh();
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (!open) return;
    refresh();
    const onDocumentDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocumentDown);
    return () => document.removeEventListener('mousedown', onDocumentDown);
  }, [open]);

  function switchTo(id: string) {
    if (id === activeId) {
      setOpen(false);
      return;
    }
    const slot = listSessions().find((item) => item.id === id);
    if (!slot) return;

    // Never strand the admin tab inside a client portal; client sessions open
    // in their own tab (with the Back to Admin banner when impersonated).
    if (slot.user.role === 'client') {
      openInNewTab(id);
      return;
    }

    if (!setActiveSession(id)) return;
    window.location.href = pathFor(slot);
  }

  function openInNewTab(id: string) {
    const slot = listSessions().find((item) => item.id === id);
    if (!slot) return;
    window.open(
      `${pathFor(slot)}?session=${encodeURIComponent(id)}`,
      '_blank',
    );
    setOpen(false);
  }

  async function removeSlot(slot: SessionSlot) {
    if (slot.id === activeId) return;
    if (!window.confirm(`${slot.user.name}-এর session remove করবেন?`)) return;
    await revokeRefreshToken(slot.refreshToken);
    removeSession(slot.id);
    refresh();
  }

  if (!sessions.length) return null;

  return (
    <div className="session-switcher" ref={rootRef}>
      <button
        className="session-switcher-trigger"
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        title="Accounts / Sessions"
      >
        <Icon name="users" size={16} />
        <span className="session-count">{sessions.length}</span>
      </button>

      {open ? (
        <div className="session-menu" role="menu">
          <div className="session-menu-head">
            <strong>Accounts</strong>
            <span>{sessions.length} active</span>
          </div>

          <div className="session-menu-list">
            {sessions.map((slot) => (
              <div
                key={slot.id}
                className={`session-item ${slot.id === activeId ? 'active' : ''}`}
              >
                <button
                  className="session-main"
                  type="button"
                  onClick={() => switchTo(slot.id)}
                >
                  <span className="session-avatar">
                    {initials(slot.user.name) || 'U'}
                  </span>
                  <span className="session-meta">
                    <strong>{slot.user.name}</strong>
                    <small>
                      {slot.user.role.replace('_', ' ')}
                      {slot.loginId ? (
                        <>
                          {' · '}
                          <span data-no-translate>@{slot.loginId}</span>
                        </>
                      ) : null}
                    </small>
                  </span>
                </button>

                <button
                  className="session-icon-btn"
                  type="button"
                  title="Open in new tab"
                  onClick={() => openInNewTab(slot.id)}
                >
                  ↗
                </button>

                {slot.id !== activeId ? (
                  <button
                    className="session-icon-btn danger"
                    type="button"
                    title="Remove session"
                    onClick={() => void removeSlot(slot)}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
          </div>

          <a className="session-add" href="/login?add=1">
            <Icon name="plus" size={14} /> Add another account
          </a>
        </div>
      ) : null}
    </div>
  );
}
