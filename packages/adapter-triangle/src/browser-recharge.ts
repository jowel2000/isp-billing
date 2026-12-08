import type { ElementHandle, Page } from 'playwright';
import { browserLogin, type BrowserLoginOptions, type BrowserLoginResult } from './browser-login';
import {
  UpstreamUiChangedError,
  type UiElementCandidate,
  type UiFallbackHooks,
} from './ui-fallback';

export interface BrowserRechargeOptions extends BrowserLoginOptions {
  /** Upstream client UUID. */
  uuid: string;
  /** Panel username (PPPoE / client id) shown on the recharge page. */
  panelUsername: string;
  /** Number of days to recharge. */
  days: number;
  /**
   * First recharge for a brand-new upstream client (no current expire date).
   * When the panel shows an empty expire date, the recharge starts from this
   * YYYY-MM-DD date instead of failing the UI-change/LLM path.
   */
  firstRechargeStartAt?: string;
  /** Shown when an empty expire date cannot be auto-started (e.g. old payment). */
  firstRechargeBlockedReason?: string;
  /** Optional LLM fallback hooks. Without them a selector failure aborts. */
  fallback?: UiFallbackHooks;
  /**
   * Re-reads the persisted API/AI + plan mode immediately before the
   * irreversible recharge click. Returning false aborts the job.
   */
  assertExecutionAllowed?: () => Promise<boolean>;
}

export interface BrowserRechargeDetails {
  days: number;
  deductionAmount: number | null;
  availableBalance: number | null;
  expireBefore: string | null;
  expireAfter: string | null;
  usedLlmFallback: boolean;
}

export interface BrowserRechargeResult {
  login: BrowserLoginResult;
  details: BrowserRechargeDetails;
}

interface FallbackState {
  usedLlmFallback: boolean;
  fallbacks: number;
}

const MAX_FALLBACKS = 6;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseMoney(text: string, labels: RegExp[]): number | null {
  for (const label of labels) {
    const match = text.match(label);
    if (!match) continue;
    const value = Number(String(match[1]).replace(/,/g, ''));
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function findDays(text: string): string | null {
  const match = text.match(/TOTAL\s*DURATION\s*[\n:]*\s*(\d{1,4})\s*DAYS/i);
  return match?.[1] ?? null;
}

function findExpireDate(text: string): string | null {
  const patterns = [
    /CURRENT\s+EXPIRE\s+DATE\s*[\n:]*\s*([0-9]{1,2} [A-Za-z]{3,9} [0-9]{4}(?:[ ,]+[0-9]{1,2}:[0-9]{2}\s?[AP]M)?)/i,
    // Never read the "Next Expire Date" field as the current expiry.
    /(?<!NEXT\s)EXPIRE\s+DATE\s*[\n:]*\s*([0-9]{1,2} [A-Za-z]{3,9} [0-9]{4})/i,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1];
  }
  return null;
}

function normalizeDate(raw: string): string | null {
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  const parsed = new Date(cleaned);
  if (Number.isNaN(parsed.getTime())) return null;
  const year = parsed.getFullYear();
  if (year < 2020 || year > 2035) return null;
  return cleaned;
}

export type ExpireLabelState = 'absent' | 'empty' | 'present';

function hasDateLikeToken(text: string): boolean {
  return (
    /\b\d{4}-\d{1,2}-\d{1,2}\b/.test(text) ||
    /\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b/.test(text) ||
    /\b\d{1,2}\s+[A-Za-z]{3,9},?\s+\d{4}\b/.test(text)
  );
}

/**
 * Distinguishes a genuinely empty expire date (new upstream client) from a
 * changed layout. Only an existing label with no date value is treated as a
 * first recharge; an absent/changed label still goes through the LLM fallback.
 */
export function expiryLabelState(text: string): ExpireLabelState {
  const label = /CURRENT\s+EXPIRE\s+DATE|(?<!NEXT\s)EXPIRE\s+DATE/i.exec(text);
  if (!label) return 'absent';

  const tail = text.slice(label.index, label.index + 320);
  const [firstLine, ...rest] = tail.split(/\r?\n/);
  const inline = firstLine
    .replace(/^.*?EXPIRE\s+DATE\s*[:\-]?\s*/i, '')
    .trim();

  if (inline && hasDateLikeToken(inline)) return 'present';

  for (const raw of rest.slice(0, 5)) {
    const line = raw.trim();
    if (!line) continue;
    // Stop at the next field so a later date (e.g. START DATE) is not
    // mistaken for the expire value.
    if (
      /^(START|NEXT|NAME|MOBILE|PACKAGE|PPPOE|IP\s*ADDRESS|AREA|STATUS|COMMISSIONING)\b/i.test(
        line,
      )
    ) {
      break;
    }
    if (hasDateLikeToken(line)) return 'present';
    if (/^(n\/?a|none|null|—|-)$/i.test(line)) break;
  }

  return 'empty';
}

export function parseRechargeStartDate(raw?: string | null): Date | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;

  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
}

export function calendarDayKey(date: Date): string {
  return `${date.getMonth() + 1}/${date.getDate()}/${date.getFullYear()}`;
}

function normalizeMoney(raw: string): string | null {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value <= 0 || value > 10_000_000) return null;
  return String(value);
}

function normalizeDays(raw: string): string | null {
  const value = Number(raw.replace(/[^0-9]/g, ''));
  if (!Number.isInteger(value) || value < 1 || value > 3650) return null;
  return String(value);
}

async function collectCandidates(
  page: Page,
): Promise<Array<{ candidate: UiElementCandidate; handle: ElementHandle }>> {
  const locator = page.locator(
    'button, [role="button"], [role="option"], [role="menuitem"], a, input[type="button"], input[type="submit"]',
  );

  const total = Math.min(await locator.count().catch(() => 0), 80);
  const handles: Array<{ candidate: UiElementCandidate; handle: ElementHandle }> = [];

  for (let index = 0; index < total; index += 1) {
    const element = locator.nth(index);
    if (!(await element.isVisible().catch(() => false))) continue;

    const info = await element
      .evaluate((node: any) => {
        const text = String(
          node.innerText ?? node.textContent ?? node.value ?? '',
        )
          .replace(/\s+/g, ' ')
          .trim();
        const aria = String(node.getAttribute?.('aria-label') ?? '').trim();
        const placeholder = String(node.getAttribute?.('placeholder') ?? '').trim();

        return {
          tag: String(node.tagName ?? '').toLowerCase(),
          role: node.getAttribute?.('role') ?? null,
          name: (text || aria || placeholder).slice(0, 100),
          placeholder: placeholder || null,
          type: node.getAttribute?.('type') ?? null,
          dataDay: node.getAttribute?.('data-day') ?? null,
        };
      })
      .catch(() => null);

    if (!info) continue;

    // Pin the actual DOM node so a re-render cannot shift the index onto a
    // different element between the LLM answer and the click.
    const handle = await element.elementHandle().catch(() => null);
    if (!handle) continue;

    handles.push({
      candidate: { index: handles.length, ...info },
      handle,
    });
    if (handles.length >= 40) break;
  }

  return handles;
}

async function clickViaFallback(
  page: Page,
  fallback: UiFallbackHooks,
  step: string,
  description: string,
  guard?: (candidate: UiElementCandidate) => boolean,
): Promise<boolean> {
  const handles = await collectCandidates(page);
  if (!handles.length) return false;

  const chosenIndex = await fallback.resolveElement({
    step,
    description,
    candidates: handles.map((handle) => handle.candidate),
  });

  if (
    chosenIndex === null ||
    !Number.isInteger(chosenIndex) ||
    chosenIndex < 0 ||
    chosenIndex >= handles.length
  ) {
    return false;
  }

  const chosen = handles[chosenIndex];
  if (guard && !guard(chosen.candidate)) return false;

  await chosen.handle.click({ timeout: 10_000 });
  return true;
}

async function escalate(
  page: Page,
  options: BrowserRechargeOptions,
  state: FallbackState,
  step: string,
  description: string,
  error: string,
  guard?: (candidate: UiElementCandidate) => boolean,
): Promise<void> {
  const fallback = options.fallback;
  if (!fallback) throw new UpstreamUiChangedError(step, error);

  if (state.fallbacks >= MAX_FALLBACKS) {
    throw new UpstreamUiChangedError(step, 'LLM fallback limit exceeded');
  }
  state.fallbacks += 1;

  let allowed = false;
  try {
    allowed = await fallback.onUiChanged({ step, error });
  } catch (switchError) {
    throw new UpstreamUiChangedError(
      step,
      `${error} | failover failed: ${messageOf(switchError)}`,
    );
  }

  if (!allowed) {
    throw new UpstreamUiChangedError(step, `${error} | LLM fallback unavailable`);
  }

  state.usedLlmFallback = true;
  const clicked = await clickViaFallback(page, fallback, step, description, guard).catch(
    () => false,
  );
  if (!clicked) {
    throw new UpstreamUiChangedError(step, `${error} | LLM could not locate element`);
  }
}

async function clickWithFallback(
  page: Page,
  options: BrowserRechargeOptions,
  state: FallbackState,
  step: string,
  description: string,
  scripted: () => Promise<void>,
  guard?: (candidate: UiElementCandidate) => boolean,
): Promise<void> {
  try {
    await scripted();
  } catch (error) {
    await escalate(page, options, state, step, description, messageOf(error), guard);
  }
}

async function readValueWithFallback(
  page: Page,
  options: BrowserRechargeOptions,
  state: FallbackState,
  kind: 'date' | 'money' | 'days',
  step: string,
  description: string,
  scripted: () => string | null,
  validate: (raw: string) => string | null,
): Promise<string> {
  const direct = scripted();
  if (direct) {
    const normalized = validate(direct);
    if (normalized) return normalized;
  }

  const fallback = options.fallback;
  if (!fallback) throw new UpstreamUiChangedError(step, 'value not found');
  if (state.fallbacks >= MAX_FALLBACKS) {
    throw new UpstreamUiChangedError(step, 'LLM fallback limit exceeded');
  }
  state.fallbacks += 1;

  let allowed = false;
  try {
    allowed = await fallback.onUiChanged({ step, error: 'expected value not found in page' });
  } catch (switchError) {
    throw new UpstreamUiChangedError(
      step,
      `value not found | failover failed: ${messageOf(switchError)}`,
    );
  }
  if (!allowed) throw new UpstreamUiChangedError(step, 'value not found | LLM unavailable');

  state.usedLlmFallback = true;
  const text = (await page.locator('body').innerText().catch(() => '')).slice(0, 4000);
  const raw = await fallback
    .resolveValue({ kind, step, description, text })
    .catch(() => null);
  if (!raw) throw new UpstreamUiChangedError(step, 'LLM could not extract the value');

  const normalized = validate(raw);
  if (!normalized) {
    throw new UpstreamUiChangedError(step, `LLM value rejected: ${raw.slice(0, 40)}`);
  }
  return normalized;
}

/** Opens the panel's duration dropdown (Radix needs pointer events). */
async function openDurationMenu(page: Page): Promise<void> {
  const menuIsVisible = async () => {
    const optionVisible = await page
      .getByRole('option', { name: /custom\s*range/i })
      .first()
      .isVisible()
      .catch(() => false);
    const listVisible = await page
      .locator('[role="menu"], [role="listbox"]')
      .first()
      .isVisible()
      .catch(() => false);
    return optionVisible || listVisible;
  };

  try {
    await page
      .getByRole('button', { name: /select\s+duration/i })
      .first()
      .click({ timeout: 6_000 });
  } catch {
    // Fall through to the pointer-event path below.
  }

  if (await menuIsVisible()) return;

  await page.evaluate(() => {
    const g = globalThis as unknown as {
      document: {
        querySelectorAll(selectors: string): ArrayLike<{
          innerText: string;
          dispatchEvent(event: unknown): void;
        }>;
      };
      PointerEvent: new (type: string, init: Record<string, unknown>) => unknown;
      MouseEvent: new (type: string, init: Record<string, unknown>) => unknown;
      window: unknown;
    };

    const btn = Array.from(g.document.querySelectorAll('button')).find((item) => {
      const label = String(item.innerText ?? '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      return label.includes('select') && label.includes('duration');
    });
    if (!btn) throw new Error('DURATION_BUTTON_NOT_FOUND');

    const ev = { bubbles: true, cancelable: true, view: g.window };
    btn.dispatchEvent(new g.PointerEvent('pointerdown', ev));
    btn.dispatchEvent(new g.MouseEvent('mousedown', ev));
    btn.dispatchEvent(new g.PointerEvent('pointerup', ev));
    btn.dispatchEvent(new g.MouseEvent('mouseup', ev));
    btn.dispatchEvent(new g.MouseEvent('click', ev));
  });

  await page.waitForTimeout(500);

  if (!(await menuIsVisible())) {
    throw new Error('duration menu did not open');
  }
}

/**
 * AI-mode recharge: performs the full upstream UI flow in a real browser.
 *
 * Safety:
 *  - Verifies the page actually belongs to the requested username.
 *  - Verifies the deduction amount and upstream balance before confirming.
 *  - Verifies the selected duration equals the requested number of days.
 *  - Waits for the real recharge POST and requires a 2xx response.
 *  - On a selector failure, asks the worker to fail over to LLM, then uses
 *    the LLM only to locate the element. Days/amount are still code-driven.
 */
export async function browserRecharge(
  options: BrowserRechargeOptions,
): Promise<BrowserRechargeResult> {
  let details: BrowserRechargeDetails | null = null;

  const login = await browserLogin({
    ...options,
    afterLogin: async (page) => {
      details = await performRecharge(page, options);
    },
  });

  if (!details) throw new Error('RECHARGE_NOT_EXECUTED');

  return { login, details };
}

async function waitForPanelUsername(
  page: Page,
  username: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await page.locator('body').innerText().catch(() => '');
    if (text.includes(username)) return;

    const values = await page
      .locator('input')
      .evaluateAll((nodes: any[]) => nodes.map((node) => String(node.value ?? '')).join(' '))
      .catch(() => '');
    if (values.includes(username)) return;

    await page.waitForTimeout(100);
  }
}

/**
 * The client card renders asynchronously. Wait briefly for the expire date to
 * settle, so a slow render is not mistaken for a new client with no expiry.
 */
async function readStableExpireText(page: Page, timeoutMs = 3_500): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  let text = await page.locator('body').innerText().catch(() => '');

  while (Date.now() < deadline) {
    if (findExpireDate(text)) return text;

    const state = expiryLabelState(text);
    if (state === 'present') return text; // unrecognized format -> LLM fallback

    await page.waitForTimeout(300);
    const next = await page.locator('body').innerText().catch(() => text);
    if (findExpireDate(next)) return next;
    if (state === 'empty' && expiryLabelState(next) === 'empty') return next;
    text = next;
  }

  return text;
}

async function clickCalendarDay(
  page: Page,
  dayKey: string,
  options: { allowNavigate?: boolean } = {},
): Promise<void> {
  const button = page.locator(`button[data-day="${dayKey}"]`).first();
  let visible = await button.count();

  if (options.allowNavigate) {
    for (let attempt = 0; attempt < 15 && !visible; attempt += 1) {
      const next = page
        .locator('button:has-text("›"), button[aria-label*="next" i]')
        .first();
      await next.click({ timeout: 5_000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      visible = await button.count();
    }
  }

  if (!visible) throw new Error(`CALENDAR_DAY_NOT_FOUND: ${dayKey}`);

  await button.click({ timeout: 10_000 });
  await page.waitForTimeout(400);
}

async function performRecharge(
  page: Page,
  options: BrowserRechargeOptions,
): Promise<BrowserRechargeDetails> {
  const state: FallbackState = { usedLlmFallback: false, fallbacks: 0 };
  const base = options.baseUrl.replace(/\/+$/, '');

  await page.goto(`${base}/client/recharge/?uuid=${encodeURIComponent(options.uuid)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 45_000,
  });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);

  // The panel renders client details shortly after the SPA's network settles.
  // Without this wait a correct page can be rejected as USERNAME_MISMATCH.
  await waitForPanelUsername(page, options.panelUsername);

  // ---- Pre-submit verification: correct account? -------------------------
  const pageText = await page.locator('body').innerText();
  const inputValues = await page
    .locator('input')
    .evaluateAll((nodes: any[]) => nodes.map((node) => String(node.value ?? '')).join(' '))
    .catch(() => '');

  if (!pageText.includes(options.panelUsername) && !inputValues.includes(options.panelUsername)) {
    throw new Error(`USERNAME_MISMATCH: page does not show ${options.panelUsername}`);
  }

  const balance = parseMoney(pageText, [
    /AVAILABLE\s+BALANCE\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
    /BALANCE\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
  ]);

  const expireText = await readStableExpireText(page);
  const directExpire = findExpireDate(expireText);
  const expireState = expiryLabelState(expireText);

  let expireBefore: string | null = null;
  let start: Date;
  let firstRecharge = false;

  if (directExpire) {
    const normalized = normalizeDate(directExpire);
    if (!normalized) throw new Error('EXPIRE_DATE_INVALID');
    expireBefore = normalized;
    start = new Date(normalized);
  } else if (expireState === 'empty') {
    // A brand-new upstream client has the label but no value yet. Start the
    // first recharge from an explicit date instead of asking the LLM to invent
    // one. Old payments are blocked by the API before this point.
    if (!options.firstRechargeStartAt) {
      throw new Error(
        `UPSTREAM_EXPIRY_MISSING: ${
          options.firstRechargeBlockedReason ??
          'upstream panel has no expire date; verify and recharge manually'
        }`,
      );
    }

    const parsedStart = parseRechargeStartDate(options.firstRechargeStartAt);
    if (!parsedStart) throw new Error('FIRST_RECHARGE_START_INVALID');
    start = parsedStart;
    firstRecharge = true;
    await options.onProgress?.(
      'first_recharge',
      `no current expire date; starting from ${options.firstRechargeStartAt}`,
    );
  } else {
    expireBefore = await readValueWithFallback(
      page,
      options,
      state,
      'date',
      'read_expire_date',
      'the current expire date shown on the client recharge page',
      () => findExpireDate(expireText),
      normalizeDate,
    );

    start = new Date(expireBefore);
  }

  if (Number.isNaN(start.getTime())) throw new Error('EXPIRE_DATE_INVALID');

  const end = new Date(start.getTime());
  end.setDate(end.getDate() + options.days);

  // ---- Choose Custom Range ------------------------------------------------
  await clickWithFallback(
    page,
    options,
    state,
    'select_duration',
    'the button that opens the recharge duration dropdown',
    () => openDurationMenu(page),
    (candidate) => /duration|select|range|recharge/i.test(candidate.name),
  );

  await clickWithFallback(
    page,
    options,
    state,
    'select_custom_range',
    'the "Custom Range" option inside the duration dropdown',
    async () => {
      await page
        .getByRole('option', { name: /custom\s*range/i })
        .first()
        .click({ timeout: 10_000 });
    },
    (candidate) => /custom|range/i.test(candidate.name),
  );

  // ---- Pick the end date ---------------------------------------------------
  // The panel's range picker always starts from max(today, current expiry).
  // For a new client that is today in Dhaka (browser timezone), so only the
  // end date has to be clicked.
  const endDay = calendarDayKey(end);

  const pickEndDate = async () => {
    await clickCalendarDay(page, endDay, { allowNavigate: true });
    // Let the panel recalculate the selected range before reading the total.
    await page.waitForTimeout(500);
  };

  if (firstRecharge) {
    try {
      await pickEndDate();
    } catch (error) {
      throw new Error(
        `UPSTREAM_EXPIRY_MISSING: could not select the first-recharge end date (${messageOf(error)})`,
      );
    }
  } else {
    await clickWithFallback(
      page,
      options,
      state,
      'pick_end_date',
      `the calendar day button for ${endDay} (data-day="${endDay}")`,
      pickEndDate,
      (candidate) =>
        candidate.dataDay
          ? candidate.dataDay === endDay
          : candidate.name.includes(endDay) ||
            candidate.name === String(end.getDate()),
    );
  }

  // The total duration appears after the panel recalculates the range.
  await page
    .waitForFunction(
      () => {
        const doc = (globalThis as unknown as {
          document: { body: { innerText: string } };
        }).document;
        return /TOTAL\s*DURATION/i.test(doc.body.innerText);
      },
      undefined,
      { timeout: 5_000 },
    )
    .catch(() => undefined);

  const periodText = await page.locator('body').innerText();
  let totalDays: string | null;

  if (firstRecharge) {
    totalDays = findDays(periodText);
    if (!totalDays) {
      throw new Error(
        'UPSTREAM_EXPIRY_MISSING: total duration was not shown after selecting the first-recharge dates',
      );
    }
  } else {
    totalDays = await readValueWithFallback(
      page,
      options,
      state,
      'days',
      'verify_total_duration',
      'the total duration in days shown for the selected recharge range',
      () => findDays(periodText),
      normalizeDays,
    );
  }

  if (Number(totalDays) !== options.days) {
    throw new Error(
      `DURATION_MISMATCH: expected ${options.days}, got ${totalDays}`,
    );
  }

  await clickWithFallback(
    page,
    options,
    state,
    'apply_range',
    'the button that applies the selected custom recharge range',
    async () => {
      await page
        .getByRole('button', { name: /apply\s*range/i })
        .first()
        .click({ timeout: 10_000 });
    },
    (candidate) =>
      /apply|range|update|save/i.test(candidate.name) &&
      !/cancel|close|back/i.test(candidate.name),
  );
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);

  // The deduction recalculates asynchronously after the range is applied. Wait
  // until either a positive amount or the balance notice is visible, so a slow
  // panel response is not mistaken for a UI change.
  await page
    .waitForFunction(
      () => {
        const doc = (globalThis as unknown as {
          document: { body: { innerText: string } };
        }).document;
        const text = doc.body.innerText;
        if (/no\s+sufficient\s+balance/i.test(text)) return true;
        const match = text.match(
          /DEDUCTABLE\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
        );
        return Boolean(
          match && Number(String(match[1]).replace(/,/g, '')) > 0,
        );
      },
      undefined,
      { timeout: 10_000 },
    )
    .catch(() => undefined);

  // An empty upstream wallet stops the panel from calculating a deduction: it
  // renders a "no sufficient balance" notice and leaves DEDUCTABLE AMOUNT at
  // 0.00. That is a balance problem, not a UI change, so never send it to the
  // LLM fallback (which correctly refuses to invent a value).
  const appliedText = await page.locator('body').innerText();
  if (/no\s+sufficient\s+balance/i.test(appliedText)) {
    throw new Error(
      `INSUFFICIENT_UPSTREAM_BALANCE: available ${
        balance !== null ? `${balance} BDT` : 'unknown'
      }`,
    );
  }

  // ---- Verify deduction amount & balance ---------------------------------
  const deductionText = await readValueWithFallback(
    page,
    options,
    state,
    'money',
    'read_deduction_amount',
    'the deductable amount in BDT shown on the recharge form',
    () =>
      parseMoney(appliedText, [
        /DEDUCTABLE\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
        /DEDUCTIBLE\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
        /DEDUCTION\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
      ])?.toString() ?? null,
    normalizeMoney,
  );

  const deduction = Number(deductionText);
  if (!Number.isFinite(deduction) || deduction <= 0) {
    throw new Error('DEDUCTION_AMOUNT_MISSING');
  }
  if (balance !== null && deduction > balance) {
    throw new Error(
      `INSUFFICIENT_UPSTREAM_BALANCE: need ${deduction}, available ${balance}`,
    );
  }

  // Final safety checks immediately before the irreversible action.
  const finalText = await page.locator('body').innerText();
  const finalDays = findDays(finalText);
  if (finalDays !== null && Number(finalDays) !== options.days) {
    throw new Error(`DURATION_CHANGED_BEFORE_CONFIRM: ${finalDays}`);
  }
  const finalDeduction = parseMoney(finalText, [
    /DEDUCTABLE\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
    /DEDUCTIBLE\s+AMOUNT\s*[\n:]*\s*([0-9.,]+)\s*BDT/i,
  ]);
  if (finalDeduction !== null && Math.abs(finalDeduction - deduction) > 0.01) {
    throw new Error(
      `DEDUCTION_CHANGED_BEFORE_CONFIRM: expected ${deduction}, got ${finalDeduction}`,
    );
  }
  if (!finalText.includes(options.panelUsername) && !inputValues.includes(options.panelUsername)) {
    throw new Error('USERNAME_MISMATCH_BEFORE_CONFIRM');
  }

  // ---- Final mode guard: the admin may have switched modes mid-job --------
  if (options.assertExecutionAllowed) {
    const allowed = await options
      .assertExecutionAllowed()
      .catch(() => false);
    if (!allowed) {
      throw new Error('EXECUTION_MODE_CHANGED_BEFORE_CONFIRM');
    }
  }

  // ---- Confirm and wait for the real API response -------------------------
  const responsePromise = page
    .waitForResponse(
      (res) =>
        res.url().includes('/api/v1/clients/recharge/') &&
        res.request().method() === 'POST',
      { timeout: 45_000 },
    )
    .catch(() => null);

  await clickWithFallback(
    page,
    options,
    state,
    'confirm_recharge',
    'the final "Confirm Recharge" button (the action that performs the recharge)',
    async () => {
      await page
        .getByRole('button', { name: /confirm\s*recharge/i })
        .first()
        .click({ timeout: 10_000 });
    },
    (candidate) =>
      /confirm|submit|proceed/i.test(candidate.name) &&
      !/cancel|close|back|delete/i.test(candidate.name),
  );

  const response = await responsePromise;
  if (!response) throw new Error('RECHARGE_NO_RESPONSE');
  if (response.status() < 200 || response.status() >= 300) {
    let body = '';
    try {
      body = (await response.text()).slice(0, 200);
    } catch {
      // ignore
    }
    throw new Error(`RECHARGE_HTTP_${response.status()}: ${body}`);
  }

  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);
  const afterText = await page.locator('body').innerText();
  const afterMatch = afterText.match(
    /CURRENT\s+EXPIRE\s+DATE\s*[\n:]*\s*([0-9]{1,2} [A-Za-z]{3,9} [0-9]{4}(?:[ ,]+[0-9]{1,2}:[0-9]{2}\s?[AP]M)?)/i,
  );

  return {
    days: options.days,
    deductionAmount: deduction,
    availableBalance: balance,
    expireBefore,
    expireAfter: afterMatch?.[1] ?? null,
    usedLlmFallback: state.usedLlmFallback,
  };
}
