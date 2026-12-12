import type { AuthUser } from './api';
import { API_URL, getAccessToken, refreshSession } from './api';
import { logFrontendError } from './error-logger';

export interface ApiClient {
  id: string;
  publicId: string;
  paymentCode: string | null;
  name: string;
  mobile: string;
  altMobile?: string | null;
  address?: string | null;
  status: string;
  /** Derived: active clients whose subscription has expired show "expired". */
  effectiveStatus?: string;
  billingType: string;
  pppoeUsername?: string | null;
  ipAddress?: string | null;
  photoPath?: string | null;
  hasPppoePassword: boolean;
  hasNid: boolean;
  hasUpstreamUuid?: boolean;
  upstreamProvisioning?: {
    status: 'completed' | 'failed' | 'skipped';
    message: string | null;
  };
  duePaisa: number;
  area?: { id: string; name: string } | null;
  billingProfile?: {
    billingType: string;
    monthlyAmountOverride: number | null;
    discount: number;
    dueDay: number;
    graceDays: number;
    autoRenew: boolean;
    autoRecharge: boolean;
  } | null;
  subscriptions: Array<{
    id: string;
    startAt: string;
    expireAt: string | null;
    status: string;
    package: { id: string; name: string; speedMbps: number | null; localPrice: number };
  }>;
}

export interface ClientList {
  data: ApiClient[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ApiArea {
  id: string;
  name: string;
  district?: string | null;
  thana?: string | null;
  _count?: { clients: number };
}

export interface ApiPackage {
  id: string;
  name: string;
  speedMbps?: number | null;
  localPrice: number;
  upstreamPrice: number | null;
  cbp: number;
  status: string;
  _count?: { subscriptions: number };
}

export interface ApiPayment {
  id: string;
  clientId: string;
  invoiceId?: string | null;
  method: string;
  provider: string;
  accountType: string;
  receiverNumber?: string | null;
  channel: string;
  amount: number;
  trxId: string | null;
  senderNumber?: string | null;
  referenceCode?: string | null;
  paidAt?: string | null;
  status: string;
  verifiedAt?: string | null;
  verifiedBy?: string | null;
  rejectReason?: string | null;
  createdAt: string;
  client?: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
    mobile: string;
  };
  invoice?: { id: string; number: string; total: number; dueAmount: number } | null;
}

export interface PaymentList {
  data: ApiPayment[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ApiInvoice {
  id: string;
  number: string;
  clientId: string;
  subtotal: number;
  discount: number;
  taxRate: number;
  taxAmount: number;
  total: number;
  paidAmount: number;
  dueAmount: number;
  status: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  dueDate?: string | null;
  createdAt: string;
  notes?: string | null;
  client?: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
    mobile?: string;
  };
  items?: Array<{
    id: string;
    description: string;
    quantity: number;
    unitPrice: number;
    amount: number;
  }>;
  payments?: ApiPayment[];
  rechargeJobs?: Array<{
    id: string;
    status: string;
    durationDays: number | null;
  }>;
}

export interface InvoiceSummary {
  totalInvoicedPaisa: number;
  paidPaisa: number;
  duePaisa: number;
  overduePaisa: number;
  invoiceCount: number;
  byStatus: Array<{
    status: string;
    count: number;
    totalPaisa: number;
    paidPaisa: number;
    duePaisa: number;
  }>;
}

export interface InvoiceList {
  data: ApiInvoice[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface CollectionReport {
  totalPaisa: number;
  count: number;
  byMethod: Array<{ method: string; count: number; totalPaisa: number }>;
}

export interface DueReport {
  totalDuePaisa: number;
  count: number;
  top: Array<{
    id: string;
    number: string;
    dueAmount: number;
    dueDate: string | null;
    client: {
      id: string;
      name: string;
      publicId: string;
      paymentCode: string | null;
      area?: { name: string } | null;
    };
  }>;
}

export interface ProfitReport {
  collectedPaisa: number;
  vatPaisa: number;
  revenuePaisa: number;
  upstreamCostPaisa: number;
  grossMarginPaisa: number;
}

export interface MonthlyCollection {
  data: Array<{ month: string; totalPaisa: number }>;
}

export class LiveApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = 'LiveApiError';
  }
}

export async function liveFetch<T>(
  path: string,
  options: RequestInit = {},
  retry = true,
): Promise<T> {
  const token = getAccessToken();
  let payload: unknown = null;
  if (typeof options.body === 'string') {
    try {
      payload = JSON.parse(options.body);
    } catch {
      payload = options.body;
    }
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      ...options,
      headers: {
        // FormData must set its own multipart boundary.
        ...(options.body instanceof FormData
          ? {}
          : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    void logFrontendError({
      title: `Network error: ${path.split('?')[0]}`,
      message: error instanceof Error ? error.message : 'Network request failed',
      stack: error instanceof Error ? error.stack : null,
      route: path,
      method: options.method ?? 'GET',
      payload,
      severity: 'error',
    });
    throw error;
  }

  if (response.status === 401 && retry) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return liveFetch<T>(path, options, false);
    }
  }

  const text = await response.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }

  if (!response.ok) {
    const message = Array.isArray(data?.message)
      ? data.message.join(', ')
      : data?.message || `Request failed (${response.status})`;
    if (response.status >= 400 && ![401, 403].includes(response.status)) {
      void logFrontendError({
        title: `API ${response.status}: ${path.split('?')[0]}`,
        message,
        route: path,
        method: options.method ?? 'GET',
        payload,
        severity: response.status >= 500 ? 'error' : 'warning',
      });
    }
    throw new LiveApiError(message, response.status);
  }

  return data as T;
}

export function getClients(params: {
  page?: number;
  limit?: number;
  status?: string;
  areaId?: string;
  online?: string;
  search?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<ClientList>(`/clients?${query.toString()}`);
}

export function getClient(id: string) {
  return liveFetch<ApiClient>(`/clients/${id}`);
}

export function createClient(payload: Record<string, unknown>) {
  return liveFetch<ApiClient>('/clients', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateClient(id: string, payload: Record<string, unknown>) {
  return liveFetch<ApiClient>(`/clients/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function revealClient(id: string, field: 'pppoe' | 'nid') {
  return liveFetch<{ field: string; value: string }>(`/clients/${id}/reveal`, {
    method: 'POST',
    body: JSON.stringify({ field }),
  });
}

export interface ClientBillImportRow {
  row: number;
  username: string;
  referenceId: string;
  mobileNumber: string;
  address: string;
  currentMonthlyBillTaka: number | null;
  newMonthlyBillTaka: number;
  clientId: string | null;
  clientName: string | null;
  area: string | null;
  changed: boolean;
  errors: string[];
}

export interface ClientBillImportPreview {
  fileName: string;
  sheetName: string;
  totalRows: number;
  validRows: number;
  errorRows: number;
  changedRows: number;
  unchangedRows: number;
  rows: ClientBillImportRow[];
  updates: Array<{ row: number; clientId: string; monthlyAmountPaisa: number }>;
}

export interface ClientBillApplyResult {
  updated: number;
}

/** Download a generated .xlsx with a one-off authenticated fetch. */
export async function downloadClientBillTemplate(
  area: 'BHABANIPUR' | 'MOCHAGORA',
) {
  const path = `/clients/bulk/template?area=${encodeURIComponent(area)}`;
  const fetchOnce = (token: string | null) =>
    fetch(`${API_URL}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });

  let response = await fetchOnce(getAccessToken());
  if (response.status === 401 && (await refreshSession())) {
    response = await fetchOnce(getAccessToken());
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    const message = Array.isArray(data?.message)
      ? data.message.join(', ')
      : data?.message || `Download failed (${response.status})`;
    throw new LiveApiError(message, response.status);
  }

  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = `monthly-bills-${area.toLowerCase()}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function previewClientBillImport(file: File) {
  const form = new FormData();
  form.append('file', file);
  return liveFetch<ClientBillImportPreview>('/clients/bulk/import/preview', {
    method: 'POST',
    body: form,
  });
}

export function applyClientBillImport(
  updates: ClientBillImportPreview['updates'],
) {
  return liveFetch<ClientBillApplyResult>('/clients/bulk/import/apply', {
    method: 'POST',
    body: JSON.stringify({ updates }),
  });
}

export interface ClientStats {
  total: number;
  active: number;
  expired: number;
  inactive: number;
  free: number;
  archived: number;
}

export function getClientStats(areaId?: string) {
  const query = areaId ? `?areaId=${encodeURIComponent(areaId)}` : '';
  return liveFetch<ClientStats>(`/clients/stats${query}`);
}

export interface ClientDeletionRequestRecord {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  reason: string | null;
  createdAt: string;
  approvedAt: string | null;
  client: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
    status: string;
    area: { name: string } | null;
  };
  requestedBy: {
    id: string;
    name: string;
    loginId: string | null;
    role?: { name: string } | null;
  };
  approvedBy: {
    id: string;
    name: string;
    loginId: string | null;
    role?: { name: string } | null;
  } | null;
}

export function requestClientDeletion(clientId: string, reason?: string) {
  return liveFetch<ClientDeletionRequestRecord & { alreadyPending: boolean }>(
    `/clients/${clientId}/deletion-request`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export function getClientDeletionRequests(status = 'all') {
  return liveFetch<ClientDeletionRequestRecord[]>(
    `/clients/deletion-requests?status=${encodeURIComponent(status)}`,
  );
}

export function approveClientDeletion(requestId: string, note?: string) {
  return liveFetch<ClientDeletionRequestRecord>(
    `/clients/deletion-requests/${requestId}/approve`,
    { method: 'POST', body: JSON.stringify({ note }) },
  );
}

export function rejectClientDeletion(requestId: string, note?: string) {
  return liveFetch<ClientDeletionRequestRecord>(
    `/clients/deletion-requests/${requestId}/reject`,
    { method: 'POST', body: JSON.stringify({ note }) },
  );
}

export function deleteClient(id: string) {
  return liveFetch<{ success: boolean }>(`/clients/${id}`, { method: 'DELETE' });
}

export function provisionClientUpstream(id: string) {
  return liveFetch<ApiClient>(`/clients/${id}/provision-upstream`, {
    method: 'POST',
  });
}

export interface ClientRechargePayment {
  id: string;
  amount: number;
  trxId: string | null;
  senderNumber: string | null;
  method: string;
  provider: string;
  accountType: string;
  channel: string;
  status: string;
  referenceCode: string | null;
  paidAt: string | null;
  createdAt: string;
  smsVerification: {
    id: string;
    status: string;
    sender: string | null;
    trxId: string | null;
    referenceCode: string | null;
    createdAt: string;
  } | null;
}

export interface ClientRechargeJob {
  id: string;
  amount: number;
  durationDays: number | null;
  status: string;
  attempts: number;
  upstreamRef: string | null;
  lastError: string | null;
  createdAt: string;
}

export interface ClientRechargeHistory {
  client: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
    mobile: string;
    status: string;
  };
  payments: ClientRechargePayment[];
  recharges: ClientRechargeJob[];
}

export function getClientRechargeHistory(id: string) {
  return liveFetch<ClientRechargeHistory>(`/clients/${id}/recharge-history`);
}

export function resetClientPassword(id: string, password: string) {
  return liveFetch<{
    success: boolean;
    loginId: string;
    mobile: string;
    createdAccount: boolean;
  }>(`/clients/${id}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function getAreas() {
  return liveFetch<ApiArea[]>('/areas');
}

export interface ApiAreaSummaryRow {
  areaId: string | null;
  areaName: string;
  upstreamAreaId: string | null;
  total: number;
  active: number;
  online: number;
  offline: number;
  expired: number;
  inactive: number;
  capturedAt: string;
}

export interface ApiAreaSummary {
  rows: ApiAreaSummaryRow[];
  totals: {
    total: number;
    active: number;
    online: number;
    offline: number;
    expired: number;
    inactive: number;
  };
  capturedAt: string | null;
}

export function getAreaSummary() {
  return liveFetch<ApiAreaSummary>('/areas/summary');
}

export function getPackages() {
  return liveFetch<ApiPackage[]>('/packages');
}

export function getPayments(params: {
  page?: number;
  limit?: number;
  status?: string;
  clientId?: string;
  search?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<PaymentList>(`/payments?${query.toString()}`);
}

export interface VerifyPaymentResult {
  payment: ApiPayment;
  invoice?: ApiInvoice | null;
  rechargeJob?: {
    id: string;
    status: string;
    durationDays: number | null;
    lastError: string | null;
  } | null;
  idempotent?: boolean;
}

export interface ResumePendingRechargesResult {
  queued: number;
  pending: number;
  skipped: number;
  backfilled: number;
}

export function verifyPayment(id: string) {
  return liveFetch<VerifyPaymentResult>(`/payments/${id}/verify`, {
    method: 'POST',
    body: '{}',
  });
}

export function resumePendingRecharges(clientId?: string) {
  return liveFetch<ResumePendingRechargesResult>(
    '/payments/resume-pending-recharges',
    {
      method: 'POST',
      body: JSON.stringify(clientId ? { clientId } : {}),
    },
  );
}

export function rejectPayment(id: string, reason: string) {
  return liveFetch(`/payments/${id}/reject`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function getInvoices(params: {
  page?: number;
  limit?: number;
  status?: string;
  clientId?: string;
  search?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<InvoiceList>(`/invoices?${query.toString()}`);
}

export function getInvoice(id: string) {
  return liveFetch<ApiInvoice>(`/invoices/${id}`);
}

export function createInvoice(payload: Record<string, unknown>) {
  return liveFetch<ApiInvoice>('/invoices', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function waiveInvoice(id: string, reason?: string) {
  return liveFetch<ApiInvoice>(`/invoices/${id}/waive`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export function sendInvoice(id: string) {
  return liveFetch<{ sent: boolean; reason?: string }>(`/invoices/${id}/send`, {
    method: 'POST',
    body: '{}',
  });
}

export function getInvoiceSummary() {
  return liveFetch<InvoiceSummary>('/invoices/summary');
}

export function createPayment(payload: Record<string, unknown>) {
  return liveFetch<ApiPayment>('/payments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getUnmatchedPayments(params: { page?: number; limit?: number } = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined) query.set(key, String(value));
  });
  return liveFetch<LogPage<ApiPayment>>(`/payments/unmatched?${query.toString()}`);
}

export function refundPayment(id: string) {
  return liveFetch<ApiPayment>(`/payments/${id}/refund`, {
    method: 'POST',
    body: '{}',
  });
}

export function matchPayment(id: string, invoiceId?: string, clientId?: string) {
  return liveFetch<ApiPayment>(`/payments/${id}/match`, {
    method: 'POST',
    body: JSON.stringify({
      ...(invoiceId ? { invoiceId } : {}),
      ...(clientId ? { clientId } : {}),
    }),
  });
}

export function getCollectionReport() {
  return liveFetch<CollectionReport>('/reports/collection');
}

export function getDueReport() {
  return liveFetch<DueReport>('/reports/due');
}

export function getMonthlyCollection() {
  return liveFetch<MonthlyCollection>('/reports/monthly-collection');
}

export function getProfitReport(from?: string, to?: string) {
  const query = new URLSearchParams();
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return liveFetch<ProfitReport>(`/reports/profit${suffix}`);
}

export interface PermissionOption {
  key: string;
  description: string | null;
}

export interface ManagedRole {
  id: string;
  name: string;
  level: number;
  isSystem?: boolean;
  rolePermissions?: Array<{ permissionKey: string }>;
}

export interface ManagedUser {
  id: string;
  name: string;
  mobile: string;
  loginId: string | null;
  userCode: string | null;
  email: string | null;
  photoPath?: string | null;
  status: string;
  lastLoginAt: string | null;
  createdAt: string;
  role: {
    id: string;
    name: string;
    level: number;
    rolePermissions: Array<{ permissionKey: string }>;
  };
  permissionOverrides: Array<{
    permissionKey: string;
    effect: 'allow' | 'deny';
  }>;
  areaScopes: Array<{ area: { id: string; name: string } }>;
}

export interface UserLoginLog {
  id: string;
  userId: string | null;
  clientId: string | null;
  loginId: string;
  role: string | null;
  ip: string | null;
  userAgent: string | null;
  success: boolean;
  createdAt: string;
  client?: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
  } | null;
}

export interface AuditLogEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  before: string | null;
  after: string | null;
  ip: string | null;
  createdAt: string;
  actor?: {
    id: string;
    name: string;
    loginId: string | null;
    role: { name: string };
  } | null;
}

export interface LogPage<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface SmsInboundRecord {
  id: string;
  sender: string | null;
  body: string;
  kind: string;
  provider: string | null;
  amountPaisa: number;
  trxId: string | null;
  referenceCode: string | null;
  senderMobile: string | null;
  status: string;
  error: string | null;
  receivedAt: string | null;
  createdAt: string;
  payment: {
    id: string;
    status: string;
    amount: number;
    invoice?: { id: string; number: string } | null;
    rechargeJobs?: Array<{
      id: string;
      status: string;
      durationDays: number | null;
      lastError: string | null;
    }>;
  } | null;
}

export function getSmsInbound(params: {
  page?: number;
  limit?: number;
  status?: string;
  kind?: string;
  search?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<SmsInboundRecord>>(`/webhooks/sms?${query.toString()}`);
}

export function matchSmsPayment(id: string, clientId: string) {
  return liveFetch<{
    matched: boolean;
    paymentId: string;
    clientName: string;
    status: string;
    rechargeQueued: boolean;
    rechargeJob?: {
      id: string;
      status: string;
      durationDays: number | null;
    } | null;
  }>(`/webhooks/sms/${id}/match`, {
    method: 'POST',
    body: JSON.stringify({ clientId }),
  });
}

export interface UpstreamSyncResult {
  status: 'completed' | 'otp_required' | 'failed' | 'busy' | 'locked' | 'cooldown';
  lastUpdatedAt: string | null;
  packages: { fetched: number; created: number; updated: number };
  areas: { fetched: number; created: number; updated: number };
  clients: {
    fetched: number;
    created: number;
    updated: number;
    archived?: number;
  };
  errors: string[];
  note?: string;
  retryAfterSeconds?: number;
}

export function syncUpstream() {
  return liveFetch<UpstreamSyncResult>('/upstream/sync', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export interface UpstreamBalanceState {
  amountPaisa: number | null;
  currency: 'BDT';
  capturedAt: string | null;
  lastCheckedAt: string | null;
  source: string | null;
  status: 'ok' | 'cached' | 'not_connected' | 'session_expired' | 'unparsed' | 'error';
  message?: string;
  balanceKey?: string | null;
}

export function getUpstreamBalance() {
  return liveFetch<UpstreamBalanceState>('/upstream/balance');
}

export function refreshUpstreamBalance() {
  return liveFetch<UpstreamBalanceState>('/upstream/balance/refresh', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

// ---------------------------------------------------- Sync status & errors

export interface SyncRunRecord {
  id: string;
  trigger: string;
  triggeredBy: string | null;
  status: 'running' | 'completed' | 'failed' | 'locked' | string;
  currentStep: string;
  stepMessage: string | null;
  progress: number;
  startedAt: string;
  finishedAt: string | null;
  stats: UpstreamSyncResult | null;
  lastError: string | null;
}

export interface SyncOtpWindow {
  id: string;
  status: 'pending' | 'verifying' | string;
  trigger: string;
  requestedAt: string;
  expiresAt: string;
  secondsRemaining: number;
}

export interface SyncStatusResponse {
  run: SyncRunRecord | null;
  errorCount: number;
  lockUntil: string | null;
  cooldownUntil?: string | null;
  cooldownSecondsRemaining?: number;
  lastSmsAt?: string | null;
  sessionExpiresAt?: string | null;
  otpWindow?: SyncOtpWindow | null;
}

export function getSyncStatus() {
  return liveFetch<SyncStatusResponse>('/sync/status');
}

export interface SyncErrorRecord {
  id: string;
  runId: string | null;
  step: string;
  code: string;
  message: string;
  detail: string | null;
  httpStatus: number | null;
  createdAt: string;
  resolvedAt: string | null;
}

export function getSyncErrors(params: {
  page?: number;
  limit?: number;
  code?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<SyncErrorRecord>>(`/sync/errors?${query.toString()}`);
}

export function refreshUpstream() {
  return liveFetch<UpstreamSyncResult>('/upstream/refresh', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function getUsers(role?: string, archived = false) {
  const params = new URLSearchParams();
  if (role) params.set('role', role);
  if (archived) params.set('archived', 'true');
  const query = params.toString() ? `?${params.toString()}` : '';
  return liveFetch<ManagedUser[]>(`/users${query}`);
}

export function deleteUser(id: string) {
  return liveFetch<{ success: boolean }>(`/users/${id}`, {
    method: 'DELETE',
  });
}

export function restoreUser(id: string) {
  return liveFetch<ManagedUser>(`/users/${id}/restore`, {
    method: 'POST',
  });
}

export function updateManagedUser(
  id: string,
  payload: {
    name?: string;
    mobile?: string;
    loginId?: string;
    email?: string;
    photoData?: string;
  },
) {
  return liveFetch<ManagedUser>(`/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function getClientLogins(params: {
  page?: number;
  limit?: number;
  clientId?: string;
  search?: string;
  letter?: string;
  from?: string;
  to?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<UserLoginLog>>(`/logs/client-logins?${query.toString()}`);
}

export function getUserLogins(params: {
  page?: number;
  limit?: number;
  role?: string;
  userId?: string;
  search?: string;
  letter?: string;
  from?: string;
  to?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<UserLoginLog>>(`/logs/user-logins?${query.toString()}`);
}

export interface RechargeJobRecord {
  id: string;
  clientId: string;
  invoiceId: string | null;
  paymentId: string | null;
  packageId: string | null;
  amount: number;
  durationDays: number | null;
  upstreamCostPaisa: number;
  status: string;
  attempts: number;
  lastError: string | null;
  upstreamRef: string | null;
  createdAt: string;
  client?: { id: string; name: string; publicId: string; paymentCode: string | null } | null;
  invoice?: { id: string; number: string } | null;
  payment?: {
    id: string;
    trxId: string | null;
    referenceCode: string | null;
    provider: string;
    accountType: string;
  } | null;
}

export interface LedgerEntryRecord {
  id: string;
  transactionId: string;
  clientId: string | null;
  debit: number;
  credit: number;
  refType: string | null;
  refId: string | null;
  description: string | null;
  createdAt: string;
  account: { code: string; name: string; type: string };
  client?: { id: string; name: string; publicId: string; paymentCode: string | null } | null;
}

export function getRechargeHistory(params: {
  page?: number;
  limit?: number;
  clientId?: string;
  status?: string;
  from?: string;
  to?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<RechargeJobRecord>>(
    `/reports/recharge-jobs?${query.toString()}`,
  );
}

export function retryRechargeJob(id: string) {
  return liveFetch<{
    success: boolean;
    job: {
      id: string;
      status: string;
      attempts: number;
      lastError: string | null;
      durationDays: number | null;
      createdAt: string;
    };
  }>(`/upstream/recharge-jobs/${encodeURIComponent(id)}/retry`, {
    method: 'POST',
  });
}

export interface BulkRechargeCreated {
  clientId: string;
  clientName: string;
  invoiceId: string;
  invoiceNumber: string;
  jobId: string;
  amountPaisa: number;
}

export interface BulkRechargeResult {
  success: boolean;
  message: string;
  total: number;
  dueAddedPaisa: number;
  created: BulkRechargeCreated[];
  errors: Array<{
    clientId: string;
    clientName: string;
    message: string;
  }>;
}

export type BulkRechargeDays = 1 | 3 | 7 | 10;

export interface BulkRechargeJobView {
  jobId: string;
  status: 'pending' | 'running' | 'submitting' | 'completed' | 'failed' | string;
  message: string;
  result: BulkRechargeResult | null;
  error: string | null;
  attempts: number;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export function submitBulkRecharge(payload: {
  clientIds: string[];
  days: BulkRechargeDays;
  status?: string;
  areaIds?: string[];
  requestId: string;
}) {
  return liveFetch<{
    jobId: string;
    status: string;
    message: string;
  }>('/upstream/bulk-recharge', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getBulkRechargeStatus(jobId: string) {
  return liveFetch<BulkRechargeJobView>(
    `/upstream/bulk-recharge/${encodeURIComponent(jobId)}`,
  );
}

export function getLedgerHistory(params: {
  page?: number;
  limit?: number;
  clientId?: string;
  from?: string;
  to?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<LedgerEntryRecord>>(`/reports/ledger?${query.toString()}`);
}

export function getAuditLogs(params: {
  page?: number;
  limit?: number;
  actorId?: string;
  module?: string;
  entityType?: string;
  search?: string;
  letter?: string;
  from?: string;
  to?: string;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<AuditLogEntry>>(`/logs/audit?${query.toString()}`);
}

export function getRoles() {
  return liveFetch<ManagedRole[]>('/users/roles');
}

export function getPermissions() {
  return liveFetch<PermissionOption[]>('/users/permissions');
}

export function createManagedUser(payload: Record<string, unknown>) {
  return liveFetch<ManagedUser>('/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function saveUserPermissions(
  id: string,
  overrides: Array<{ permissionKey: string; effect: 'allow' | 'deny' }>,
) {
  return liveFetch<ManagedUser>(`/users/${id}/permissions`, {
    method: 'PUT',
    body: JSON.stringify({ overrides }),
  });
}

export function setUserStatus(id: string, status: 'active' | 'disabled') {
  return liveFetch<ManagedUser>(`/users/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
}

export function resetUserPassword(id: string, password: string) {
  return liveFetch<{ success: boolean }>(`/users/${id}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export interface ImpersonationResult {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: AuthUser;
  impersonatedBy: {
    id: string;
    name: string;
    role: string;
  };
}

export function impersonateUser(id: string) {
  return liveFetch<ImpersonationResult>(`/auth/impersonate/user/${id}`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function impersonateClient(id: string) {
  return liveFetch<ImpersonationResult>(`/auth/impersonate/client/${id}`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export interface Branding {
  name: string;
  logoDataUrl: string | null;
}

export function getBranding() {
  return liveFetch<Branding>('/settings/branding');
}

export function updateBranding(payload: Record<string, unknown>) {
  return liveFetch<Branding>('/settings/branding', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export interface TaxSettings {
  id?: string;
  enabled: boolean;
  rateBps: number;
  inclusive: boolean;
  label: string;
}

export interface PaymentSettings {
  id: string;
  type: string;
  merchantNumber: string | null;
  label: string | null;
  instructions: string | null;
  merchantActive: boolean;
  personalNumber: string | null;
  personalLabel: string | null;
  personalInstructions: string | null;
  personalActive: boolean;
  isActive: boolean;
  updatedAt?: string;
}

export interface BkashSettings {
  id: string | null;
  apiBaseUrl: string;
  environment: 'sandbox' | 'live';
  enabled: boolean;
  hasAppKey: boolean;
  hasAppSecret: boolean;
  hasUsername: boolean;
  hasPassword: boolean;
  webhookUrl: string;
  hasWebhookSecret: boolean;
  webhookSecretHint: string | null;
  webhookEnabled: boolean;
  webhookStatus: 'configured' | 'not_configured';
  updatedAt?: string | null;
}

export interface BkashSettingsPayload {
  apiBaseUrl: string;
  environment: 'sandbox' | 'live';
  enabled: boolean;
  appKey?: string;
  appSecret?: string;
  username?: string;
  password?: string;
  webhookSecret?: string;
  webhookEnabled: boolean;
}

export interface SmsSettings {
  id: string;
  provider: string;
  apiEndpoint: string | null;
  senderId: string | null;
  isActive: boolean;
  hasApiKey: boolean;
  updatedAt?: string;
}

export interface AutoRechargeSettings {
  enabled: boolean;
  approvalThresholdPaisa: number;
  smsAutoRechargeEnabled: boolean;
}

export interface PortalSummary {
  client: ApiClient;
  totalDuePaisa: number;
  recentInvoices: ApiInvoice[];
  recentPayments: ApiPayment[];
}

export interface PortalPaymentAccount {
  provider: string;
  accountType: 'merchant' | 'personal';
  number: string;
  label?: string | null;
  instructions?: string | null;
}

export interface PortalPaymentMethods {
  available: boolean;
  accounts?: PortalPaymentAccount[];
  method?: string;
  merchantNumber?: string;
  label?: string;
  instructions?: string;
}

export function getTaxSettings() {
  return liveFetch<TaxSettings>('/settings/tax');
}

export function updateTaxSettings(payload: Record<string, unknown>) {
  return liveFetch<TaxSettings>('/settings/tax', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function getPaymentSettings() {
  return liveFetch<PaymentSettings[]>('/settings/payment');
}

export function updatePaymentSettings(payload: Record<string, unknown>) {
  return liveFetch<PaymentSettings>('/settings/payment', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function getBkashSettings() {
  return liveFetch<BkashSettings>('/settings/bkash');
}

export function updateBkashSettings(payload: BkashSettingsPayload) {
  return liveFetch<BkashSettings>('/settings/bkash', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function getSmsSettings() {
  return liveFetch<SmsSettings[]>('/settings/sms');
}

export function updateSmsSettings(payload: Record<string, unknown>) {
  return liveFetch<SmsSettings>('/settings/sms', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export function getAutoRechargeSettings() {
  return liveFetch<AutoRechargeSettings>('/settings/auto-recharge');
}

export function updateAutoRechargeSettings(payload: Record<string, unknown>) {
  return liveFetch<AutoRechargeSettings>('/settings/auto-recharge', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export interface ExecutionModeSettings {
  mode: 'api' | 'ai';
  previous?: 'api' | 'ai';
}

export function getExecutionMode() {
  return liveFetch<{ mode: 'api' | 'ai' }>('/settings/execution-mode');
}

export function setExecutionMode(mode: 'api' | 'ai') {
  return liveFetch<ExecutionModeSettings>('/settings/execution-mode', {
    method: 'PUT',
    body: JSON.stringify({ mode }),
  });
}

export type AiPlan = 'playwright' | 'llm';
export type AiProvider = 'openai' | 'opencode-go' | 'opencode';
export type LlmStatus =
  | 'ok'
  | 'missing'
  | 'invalid_key'
  | 'no_credit'
  | 'rate_limited'
  | 'unknown';

export interface AiStatus {
  plan: AiPlan;
  hasKey: boolean;
  provider: AiProvider;
  baseUrl: string;
  model: string;
  session: string;
  apiKeyPreview: string | null;
  lastStatus: LlmStatus;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface AiPlanUpdateResult {
  plan: AiPlan;
  previous: AiPlan;
  check: { status: LlmStatus; message: string } | null;
  status: AiStatus;
}

export interface LlmKeyCheck {
  status: LlmStatus;
  httpStatus: number | null;
  message: string;
}

export function getAiStatus() {
  return liveFetch<AiStatus>('/ai/status');
}

export function setAiPlan(plan: AiPlan) {
  return liveFetch<AiPlanUpdateResult>('/ai/plan', {
    method: 'PUT',
    body: JSON.stringify({ plan }),
  });
}

export function saveLlmKey(payload: {
  apiKey: string;
  provider?: AiProvider;
  baseUrl?: string;
  model?: string;
  session?: string;
}) {
  return liveFetch<{ check: LlmKeyCheck; status: AiStatus }>('/ai/llm-key', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function validateLlmKey() {
  return liveFetch<LlmKeyCheck>('/ai/llm-key/validate', {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function deleteLlmKey() {
  return liveFetch<AiStatus>('/ai/llm-key', { method: 'DELETE' });
}

export function createPackage(payload: Record<string, unknown>) {
  return liveFetch<ApiPackage>('/packages', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updatePackage(id: string, payload: Record<string, unknown>) {
  return liveFetch<ApiPackage>(`/packages/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function createArea(payload: Record<string, unknown>) {
  return liveFetch<ApiArea>('/areas', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getPortalSummary() {
  return liveFetch<PortalSummary>('/me/summary');
}

export function getPortalInvoices() {
  return liveFetch<ApiInvoice[]>('/me/invoices');
}

export function getPortalPayments() {
  return liveFetch<ApiPayment[]>('/me/payments');
}

export function getPortalPaymentMethods() {
  return liveFetch<PortalPaymentMethods>('/me/payment-methods');
}

export function submitPortalPayment(payload: Record<string, unknown>) {
  return liveFetch<ApiPayment>('/me/payments', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function formatPaisa(paisa: number, symbol = true): string {
  const taka = (paisa || 0) / 100;
  const formatted = new Intl.NumberFormat('en-BD', {
    maximumFractionDigits: 2,
  }).format(taka);
  return symbol ? `৳ ${formatted}` : formatted;
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function statusTone(status: string): string {
  const map: Record<string, string> = {
    active: 'green',
    verified: 'green',
    paid: 'green',
    pending: 'amber',
    due: 'amber',
    partial: 'amber',
    expired: 'red',
    overdue: 'red',
    rejected: 'red',
    refunded: 'red',
    inactive: 'amber',
    free: 'blue',
    archived: 'gray',
    draft: 'gray',
    waived: 'gray',
    queued: 'amber',
    completed: 'green',
    activated: 'green',
    failed: 'red',
    needs_manual: 'amber',
  };
  return map[status] || 'gray';
}

export function displayStatus(status: string): string {
  return status
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// ---------------------------------------------------- Package changes
export interface PackageChangeEvent {
  id: string;
  requestId: string | null;
  clientId: string;
  eventType: string;
  fromPackageName: string | null;
  toPackageName: string | null;
  actorId: string | null;
  actorRole: string | null;
  source: string;
  metadata: string | null;
  createdAt: string;
}

export interface PackageChangeRequestRecord {
  id: string;
  clientId: string;
  currentPackageName: string | null;
  currentUpstreamId: string | null;
  targetPackageId: string;
  targetPackageName: string;
  targetUpstreamId: string | null;
  rulesSnapshot: string | null;
  status: string;
  requestedById: string;
  approvedById: string | null;
  approvedAt: string | null;
  verifiedAt: string | null;
  completedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  client?: { id: string; name: string; publicId: string; paymentCode: string | null } | null;
  requestedBy?: { id: string; name: string; role: { name: string } } | null;
  approvedBy?: { id: string; name: string } | null;
  events?: PackageChangeEvent[];
}

export interface PackageChangeContext {
  client: {
    id: string;
    name: string;
    publicId: string;
    clientId: string;
    mobile: string;
    pppoeUsername: string | null;
    upstreamUuid: string | null;
  };
  currentPackage: {
    localPackageId: string | null;
    name: string | null;
    upstreamId: string | null;
    source: string;
    fetchedAt: string | null;
  };
  availablePackages: Array<{
    localPackageId: string;
    upstreamId: string | null;
    name: string;
    speedMbps: number | null;
    pricePaisa: number;
  }>;
  rules: { source: string; text: string; restrictions: string[] };
  session: { status: string; expiresAt: string | null };
  pendingRequest: PackageChangeRequestRecord | null;
}

export function getPackageChangeContext(clientId?: string) {
  const query = clientId ? `?clientId=${encodeURIComponent(clientId)}` : '';
  return liveFetch<PackageChangeContext>(`/package-changes/context${query}`);
}

export function createPackageChange(payload: {
  clientId?: string;
  targetPackageId: string;
  note?: string;
}) {
  return liveFetch<PackageChangeRequestRecord>('/package-changes', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function getPackageChanges(params: {
  status?: string;
  clientId?: string;
  page?: number;
  limit?: number;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<PackageChangeRequestRecord>>(
    `/package-changes?${query.toString()}`,
  );
}

export function getPackageChange(id: string) {
  return liveFetch<PackageChangeRequestRecord>(`/package-changes/${id}`);
}

export function approvePackageChange(id: string) {
  return liveFetch<PackageChangeRequestRecord>(`/package-changes/${id}/approve`, {
    method: 'POST',
    body: '{}',
  });
}

export function rejectPackageChange(id: string) {
  return liveFetch<PackageChangeRequestRecord>(`/package-changes/${id}/reject`, {
    method: 'POST',
    body: '{}',
  });
}

export function cancelPackageChange(id: string) {
  return liveFetch<PackageChangeRequestRecord>(`/package-changes/${id}/cancel`, {
    method: 'POST',
    body: '{}',
  });
}

export function getPackageChangeHistory(clientId: string) {
  return liveFetch<PackageChangeEvent[]>(
    `/package-changes/history/${encodeURIComponent(clientId)}`,
  );
}

// ---------------------------------------------------- Tickets
export type TicketStatus = 'open' | 'in_progress' | 'closed';

export interface ApiTicket {
  id: string;
  ticketId: string;
  clientId: string;
  category: string;
  priority: string;
  description: string;
  assignedStaffId: string | null;
  status: TicketStatus;
  resolutionNote: string | null;
  resolvedAt: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  client?: {
    id: string;
    name: string;
    publicId: string;
    paymentCode: string | null;
    mobile: string;
    pppoeUsername: string | null;
  } | null;
  assignedStaff?: { id: string; name: string; loginId: string | null; userCode: string | null } | null;
  createdBy?: { id: string; name: string; role: { name: string } } | null;
  notes?: Array<{
    id: string;
    body: string;
    kind: string;
    createdAt: string;
    author?: { id: string; name: string; role: { name: string } } | null;
  }>;
}

export function getTickets(params: {
  status?: string;
  priority?: string;
  category?: string;
  clientId?: string;
  assignedStaffId?: string;
  search?: string;
  page?: number;
  limit?: number;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<ApiTicket>>(`/tickets?${query.toString()}`);
}

export function getTicket(id: string) {
  return liveFetch<ApiTicket>(`/tickets/${id}`);
}

export function createTicket(payload: {
  clientId: string;
  category: string;
  priority?: string;
  description: string;
  assignedStaffId?: string;
}) {
  return liveFetch<ApiTicket>('/tickets', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function updateTicket(id: string, payload: Record<string, unknown>) {
  return liveFetch<ApiTicket>(`/tickets/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function addTicketNote(id: string, body: string) {
  return liveFetch<ApiTicket>(`/tickets/${id}/notes`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
}

export function getTicketStats() {
  return liveFetch<{ open: number; in_progress: number; closed: number; urgent: number }>(
    '/tickets/stats',
  );
}

export function getAssignableStaff() {
  return liveFetch<Array<{ id: string; name: string; loginId: string | null; userCode: string | null }>>(
    '/tickets/assignable-staff',
  );
}

// ---------------------------------------------------- Unified error logs
export interface ApiErrorLog {
  id: string;
  tenantId: string | null;
  source: string;
  severity: string;
  errorTitle: string;
  message: string;
  stackTrace: string | null;
  routeOrEndpoint: string | null;
  httpMethod: string | null;
  requestPayload: string | null;
  userContext: string | null;
  isResolved: boolean;
  resolvedAt: string | null;
  resolvedById: string | null;
  createdAt: string;
}

export function getErrorLogs(params: {
  source?: string;
  severity?: string;
  resolved?: string;
  search?: string;
  page?: number;
  limit?: number;
} = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== '') query.set(key, String(value));
  });
  return liveFetch<LogPage<ApiErrorLog>>(`/error-logs?${query.toString()}`);
}

export function getErrorLog(id: string) {
  return liveFetch<ApiErrorLog>(`/error-logs/${id}`);
}

export function resolveErrorLog(id: string, resolved: boolean) {
  return liveFetch<ApiErrorLog>(`/error-logs/${id}/resolve`, {
    method: 'PATCH',
    body: JSON.stringify({ resolved }),
  });
}

export function getErrorLogStats() {
  return liveFetch<{ total: number; unresolved: number; frontend: number; backend: number }>(
    '/error-logs/stats',
  );
}
