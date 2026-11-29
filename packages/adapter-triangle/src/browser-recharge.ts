import type { Page } from 'playwright';
import { browserLogin, type BrowserLoginOptions, type BrowserLoginResult } from './browser-login';

export interface BrowserRechargeOptions extends BrowserLoginOptions {
  /** Upstream client UUID. */
  uuid: string;
  /** Panel username (PPPoE / client id) shown on the recharge page. */
  panelUsername: string;
  /** Number of days to recharge. */
  days: number;
}

export interface BrowserRechargeDetails {
  days: number;
  deductionAmount: number | null;
  availableBalance: number | null;
  expireBefore: string | null;
  expireAfter: string | null;
}

export interface BrowserRechargeResult {
  login: BrowserLoginResult;
  details: BrowserRechargeDetails;
}

function parseMoney(text: string, label: RegExp): number | null {
  const match = text.match(label);
  if (!match) return null;
  const value = Number(String(match[1]).replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

/**
 * AI-mode recharge: performs the full upstream UI flow in a real browser.
 *
 * Safety:
 *  - Verifies the page actually belongs to the requested username.
 *  - Verifies the deduction amount and upstream balance before confirming.
 *  - Verifies the selected duration equals the requested number of days.
 *  - Waits for the real recharge POST and requires a 2xx response.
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

async function performRecharge(
  page: Page,
  options: BrowserRechargeOptions,
): Promise<BrowserRechargeDetails> {
  const base = options.baseUrl.replace(/\/+$/, '');

  await page.goto(`${base}/client/recharge/?uuid=${encodeURIComponent(options.uuid)}`, {
    waitUntil: 'domcontentloaded',
    timeout: 45_000,
  });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);

  // ---- Pre-submit verification: correct account? -------------------------
  const pageText = await page.locator('body').innerText();
  if (!pageText.includes(options.panelUsername)) {
    throw new Error(`USERNAME_MISMATCH: page does not show ${options.panelUsername}`);
  }

  const balance = parseMoney(pageText, /AVAILABLE BALANCE\s*\n?\s*([0-9.,]+)\s*BDT/i);
  const expireMatch = pageText.match(
    /CURRENT EXPIRE DATE\s*\n?\s*([0-9]{2} [A-Za-z]{3} [0-9]{4}(?: [0-9]{2}:[0-9]{2} [AP]M)?)/i,
  );
  const expireBefore = expireMatch?.[1] ?? null;

  if (!expireBefore) throw new Error('EXPIRE_DATE_NOT_FOUND');
  const start = new Date(expireBefore);
  if (Number.isNaN(start.getTime())) throw new Error('EXPIRE_DATE_INVALID');

  const end = new Date(start.getTime());
  end.setDate(end.getDate() + options.days);

  // ---- Choose Custom Range ------------------------------------------------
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

    const btn = Array.from(g.document.querySelectorAll('button')).find(
      (item) => item.innerText.trim() === 'Select duration',
    );
    if (!btn) throw new Error('DURATION_BUTTON_NOT_FOUND');

    const ev = { bubbles: true, cancelable: true, view: g.window };
    btn.dispatchEvent(new g.PointerEvent('pointerdown', ev));
    btn.dispatchEvent(new g.MouseEvent('mousedown', ev));
    btn.dispatchEvent(new g.PointerEvent('pointerup', ev));
    btn.dispatchEvent(new g.MouseEvent('mouseup', ev));
    btn.dispatchEvent(new g.MouseEvent('click', ev));
  });

  await page.getByRole('option', { name: 'Custom Range' }).click({ timeout: 15_000 });

  // ---- Pick the end date (start is pre-selected from current expiry) ------
  const endDay = `${end.getMonth() + 1}/${end.getDate()}/${end.getFullYear()}`;
  const endButton = page.locator(`button[data-day="${endDay}"]`).first();
  let visible = await endButton.count();
  if (!visible) {
    // Move one month forward if the date is outside the visible calendar.
    const next = page.locator('button:has-text("›"), button[aria-label*="next" i]').first();
    await next.click({ timeout: 5_000 }).catch(() => undefined);
    visible = await endButton.count();
  }
  if (!visible) throw new Error(`END_DATE_NOT_FOUND: ${endDay}`);

  await endButton.click({ timeout: 10_000 });

  const periodText = await page.locator('body').innerText();
  const totalMatch = periodText.match(/TOTAL DURATION\s*\n?\s*(\d+)\s*DAYS/i);
  if (!totalMatch || Number(totalMatch[1]) !== options.days) {
    throw new Error(
      `DURATION_MISMATCH: expected ${options.days}, got ${totalMatch?.[1] ?? 'none'}`,
    );
  }

  await page.getByRole('button', { name: 'Apply Range' }).click({ timeout: 10_000 });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => undefined);

  // ---- Verify deduction amount & balance ---------------------------------
  const appliedText = await page.locator('body').innerText();
  const deduction = parseMoney(appliedText, /DEDUCTABLE AMOUNT\s*\n?\s*([0-9.,]+)\s*BDT/i);
  if (deduction === null || deduction <= 0) {
    throw new Error('DEDUCTION_AMOUNT_MISSING');
  }
  if (balance !== null && deduction > balance) {
    throw new Error(
      `INSUFFICIENT_UPSTREAM_BALANCE: need ${deduction}, available ${balance}`,
    );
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

  await page.getByRole('button', { name: 'Confirm Recharge' }).click({ timeout: 10_000 });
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
    /CURRENT EXPIRE DATE\s*\n?\s*([0-9]{2} [A-Za-z]{3} [0-9]{4}(?: [0-9]{2}:[0-9]{2} [AP]M)?)/i,
  );

  return {
    days: options.days,
    deductionAmount: deduction,
    availableBalance: balance,
    expireBefore,
    expireAfter: afterMatch?.[1] ?? null,
  };
}
