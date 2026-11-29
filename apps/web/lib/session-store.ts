import type { AuthUser } from './api';

const STORE_KEY = 'isp_sessions_v1';
const ACTIVE_KEY = 'isp_active_session';
const LEGACY_ACCESS = 'isp_access_token';
const LEGACY_REFRESH = 'isp_refresh_token';
const IMPERSONATION_KEY = 'isp_impersonation_map_v1';

export interface SessionSlot {
  id: string;
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
  loginId?: string | null;
  createdAt: number;
  updatedAt: number;
}

interface SessionStore {
  slots: SessionSlot[];
  lastActiveId?: string;
}

export interface ImpersonationEntry {
  previousSlotId: string;
  actorName: string;
  actorRole: string;
  targetName: string;
  targetRole: string;
  returnTo: string;
}

export interface ImpersonationState extends ImpersonationEntry {
  targetSlotId: string;
}

function isBrowser() {
  return typeof window !== 'undefined';
}

function newId() {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function readStore(): SessionStore {
  if (!isBrowser()) return { slots: [] };
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { slots: [] };
    const parsed = JSON.parse(raw) as SessionStore;
    if (!parsed || !Array.isArray(parsed.slots)) return { slots: [] };
    return {
      slots: parsed.slots.filter(
        (slot) =>
          slot &&
          typeof slot.id === 'string' &&
          slot.user &&
          typeof slot.user.id === 'string' &&
          typeof slot.accessToken === 'string',
      ),
      lastActiveId: parsed.lastActiveId,
    };
  } catch {
    return { slots: [] };
  }
}

function writeStore(store: SessionStore) {
  if (!isBrowser()) return;
  localStorage.setItem(STORE_KEY, JSON.stringify(store));
}

function readActiveId(): string | null {
  if (!isBrowser()) return null;
  try {
    return sessionStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function writeActiveId(id: string | null) {
  if (!isBrowser()) return;
  try {
    if (id) sessionStorage.setItem(ACTIVE_KEY, id);
    else sessionStorage.removeItem(ACTIVE_KEY);
  } catch {
    // sessionStorage can be unavailable in privacy modes; the slot still works.
  }
}

function removeLegacyTokens() {
  if (!isBrowser()) return;
  localStorage.removeItem(LEGACY_ACCESS);
  localStorage.removeItem(LEGACY_REFRESH);
}

export function listSessions(): SessionSlot[] {
  return [...readStore().slots].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getActiveSession(): SessionSlot | null {
  const store = readStore();
  if (!store.slots.length) return null;

  const tabId = readActiveId();
  let slot = tabId ? store.slots.find((item) => item.id === tabId) : undefined;
  if (!slot && store.lastActiveId) {
    slot = store.slots.find((item) => item.id === store.lastActiveId);
  }
  if (!slot) {
    slot = [...store.slots].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
  if (slot) writeActiveId(slot.id);
  return slot ?? null;
}

export function setActiveSession(id: string): boolean {
  const store = readStore();
  const slot = store.slots.find((item) => item.id === id);
  if (!slot) return false;
  writeActiveId(slot.id);
  store.lastActiveId = slot.id;
  writeStore(store);
  return true;
}

/** Supports ?session=<slotId> links used to open another account in a tab. */
export function consumeSessionParam(): string | null {
  if (!isBrowser()) return null;
  const url = new URL(window.location.href);
  const id = url.searchParams.get('session');
  if (!id) return null;

  url.searchParams.delete('session');
  window.history.replaceState(
    {},
    '',
    `${url.pathname}${url.search}${url.hash}`,
  );

  return setActiveSession(id) ? id : null;
}

export function storeSession(input: {
  accessToken: string;
  refreshToken: string;
  user: AuthUser;
  loginId?: string | null;
  setActive?: boolean;
}): SessionSlot {
  const store = readStore();
  const now = Date.now();
  const setActive = input.setActive !== false;

  let slot = store.slots.find(
    (item) =>
      item.user.id === input.user.id &&
      item.user.role === input.user.role &&
      item.user.tenantId === input.user.tenantId,
  );

  if (slot) {
    slot.user = input.user;
    slot.accessToken = input.accessToken;
    slot.refreshToken = input.refreshToken;
    slot.loginId = input.loginId ?? slot.loginId ?? null;
    slot.updatedAt = now;
  } else {
    slot = {
      id: newId(),
      user: input.user,
      accessToken: input.accessToken,
      refreshToken: input.refreshToken,
      loginId: input.loginId ?? null,
      createdAt: now,
      updatedAt: now,
    };
    store.slots.push(slot);
  }

  if (setActive || !store.lastActiveId) {
    store.lastActiveId = slot.id;
  }
  writeStore(store);
  if (setActive) {
    writeActiveId(slot.id);
    removeLegacyTokens();
  }
  return slot;
}

/** Backward-compatible token update for the active slot. */
export function updateActiveTokens(accessToken: string, refreshToken: string) {
  const active = getActiveSession();
  if (!active) {
    if (isBrowser()) {
      localStorage.setItem(LEGACY_ACCESS, accessToken);
      localStorage.setItem(LEGACY_REFRESH, refreshToken);
    }
    return null;
  }

  const store = readStore();
  const slot = store.slots.find((item) => item.id === active.id);
  if (!slot) return null;
  slot.accessToken = accessToken;
  slot.refreshToken = refreshToken;
  slot.updatedAt = Date.now();
  store.lastActiveId = slot.id;
  writeStore(store);
  return slot;
}

export function getLegacyAccessToken(): string | null {
  if (!isBrowser()) return null;
  return localStorage.getItem(LEGACY_ACCESS);
}

export function getLegacyRefreshToken(): string | null {
  if (!isBrowser()) return null;
  return localStorage.getItem(LEGACY_REFRESH);
}

export function migrateLegacySession(
  accessToken: string,
  user: AuthUser,
  loginId?: string | null,
) {
  const store = readStore();
  if (store.slots.length === 0) {
    return storeSession({
      accessToken,
      refreshToken: getLegacyRefreshToken() ?? '',
      user,
      loginId,
      setActive: true,
    });
  }
  removeLegacyTokens();
  return null;
}

export function removeActiveSession(): {
  removed: SessionSlot | null;
  next: SessionSlot | null;
} {
  const active = getActiveSession();
  if (!active) {
    removeLegacyTokens();
    writeActiveId(null);
    return { removed: null, next: null };
  }

  const store = readStore();
  store.slots = store.slots.filter((slot) => slot.id !== active.id);
  const next = [...store.slots].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
  store.lastActiveId = next?.id;
  writeStore(store);
  writeActiveId(next?.id ?? null);
  if (!next) removeLegacyTokens();
  return { removed: active, next };
}

export function removeSession(id: string): {
  removed: SessionSlot | null;
  next: SessionSlot | null;
} {
  const active = getActiveSession();
  const store = readStore();
  const removed = store.slots.find((slot) => slot.id === id) ?? null;
  if (!removed) return { removed: null, next: active };

  store.slots = store.slots.filter((slot) => slot.id !== id);
  const next =
    active?.id === id
      ? [...store.slots].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
      : active;
  store.lastActiveId = next?.id;
  writeStore(store);
  if (active?.id === id) writeActiveId(next?.id ?? null);
  removeImpersonationForSlot(id);
  if (!store.slots.length) removeLegacyTokens();
  return { removed, next };
}

export function clearAllSessions() {
  if (!isBrowser()) return;
  localStorage.removeItem(STORE_KEY);
  localStorage.removeItem(LEGACY_ACCESS);
  localStorage.removeItem(LEGACY_REFRESH);
  localStorage.removeItem(IMPERSONATION_KEY);
  writeActiveId(null);
}

function readImpersonationMap(): Record<string, ImpersonationEntry> {
  if (!isBrowser()) return {};
  try {
    const raw = localStorage.getItem(IMPERSONATION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, ImpersonationEntry>)
      : {};
  } catch {
    return {};
  }
}

function writeImpersonationMap(map: Record<string, ImpersonationEntry>) {
  if (!isBrowser()) return;
  localStorage.setItem(IMPERSONATION_KEY, JSON.stringify(map));
}

export function setImpersonation(targetSlotId: string, entry: ImpersonationEntry) {
  const map = readImpersonationMap();
  map[targetSlotId] = entry;
  writeImpersonationMap(map);
}

export function getImpersonationForSlot(
  slotId: string | null,
): ImpersonationState | null {
  if (!slotId) return null;
  const entry = readImpersonationMap()[slotId];
  return entry ? { ...entry, targetSlotId: slotId } : null;
}

export function getActiveImpersonation(): ImpersonationState | null {
  const active = getActiveSession();
  return active ? getImpersonationForSlot(active.id) : null;
}

export function removeImpersonationForSlot(slotId: string) {
  const map = readImpersonationMap();
  if (!(slotId in map)) return;
  delete map[slotId];
  writeImpersonationMap(map);
}

export function clearAllImpersonations() {
  if (!isBrowser()) return;
  localStorage.removeItem(IMPERSONATION_KEY);
}
