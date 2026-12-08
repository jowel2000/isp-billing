import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';

export interface BrowserSessionState {
  accessToken: string;
  refreshToken: string | null;
  /** Raw localStorage value of lisp_trusted_browser_tokens (JSON string). */
  trustedBrowserTokens: string | null;
  /** Optional cookies captured from a previous browser context. */
  cookies?: Record<string, string>;
}

export interface BrowserLoginOptions {
  /** Panel base URL, e.g. https://lisp.triangle.com.bd */
  baseUrl: string;
  username: string;
  password: string;
  /**
   * Called after the panel asks for an OTP. Must resolve with the 6-digit
   * code (typically polled from the SMS webhook table) or null on timeout.
   */
  getOtp: () => Promise<string | null>;
  headless?: boolean;
  /** Overall browser timeout budget (ms). */
  timeoutMs?: number;
  onProgress?: (step: string, message: string) => void | Promise<void>;
  /** Runs after a successful login, before the browser is closed. */
  afterLogin?: (page: Page) => Promise<void>;
  /** Reuse a still-valid upstream session instead of asking for a new OTP. */
  session?: BrowserSessionState;
}

export interface BrowserLoginResult {
  accessToken: string;
  refreshToken: string | null;
  /** Raw localStorage value of lisp_trusted_browser_tokens (JSON string). */
  trustedBrowserTokens: string | null;
  cookies: Record<string, string>;
  /** True when the provided session was accepted without a new login. */
  reused: boolean;
  currentUrl: string;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function readBrowserTokens(page: Page) {
  return page.evaluate(() => {
    const ls = (globalThis as unknown as {
      localStorage: { getItem(key: string): string | null };
    }).localStorage;
    return {
      accessToken: ls.getItem('access_token') || ls.getItem('token'),
      refreshToken: ls.getItem('refreshToken') || ls.getItem('refresh_token'),
      trusted: ls.getItem('lisp_trusted_browser_tokens'),
    };
  });
}

async function readBrowserCookies(context: BrowserContext): Promise<Record<string, string>> {
  const cookies = await context.cookies().catch(() => []);
  return Object.fromEntries(cookies.map((cookie) => [cookie.name, cookie.value]));
}

/**
 * Logs into the Triangle panel using a real headless Chromium (Playwright).
 *
 * Why: the panel's HTTP login/verify rejects plain fetch requests (511) even
 * with the correct OTP — it appears to bind the challenge to a real browser
 * context. A real browser login works reliably. After login we capture the
 * JWT from localStorage and hand it to the lightweight HTTP client, so only
 * the login step needs a browser.
 */
export async function browserLogin(options: BrowserLoginOptions): Promise<BrowserLoginResult> {
  const {
    baseUrl,
    username,
    password,
    getOtp,
    headless = true,
    timeoutMs = 180_000,
    onProgress,
    afterLogin,
  } = options;

  const base = baseUrl.replace(/\/+$/, '');
  let browser: Browser | null = null;

  const progress = async (step: string, message: string) => {
    try {
      await onProgress?.(step, message);
    } catch {
      // progress reporting must never break the login
    }
  };

  const deadline = Date.now() + timeoutMs;
  const remaining = (max: number) => Math.max(1000, Math.min(max, deadline - Date.now()));

  try {
    browser = await chromium.launch({
      headless,
      args: [
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--disable-extensions',
      ],
    });

    const context: BrowserContext = await browser.newContext({
      userAgent: DEFAULT_UA,
      viewport: { width: 1280, height: 800 },
      locale: 'en-US',
      // The panel calculates custom recharge ranges from the browser's local
      // "today". Keep it aligned with the operators' Dhaka dates so a new
      // client's first recharge starts on the same day the API planned.
      timezoneId: 'Asia/Dhaka',
    });

    // Block heavy assets to keep login fast and light.
    await context.route('**/*', (route) => {
      const type = route.request().resourceType();
      if (type === 'image' || type === 'font' || type === 'media') {
        return route.abort();
      }
      return route.continue();
    });

    const page: Page = await context.newPage();
    page.setDefaultTimeout(remaining(30_000));

    // Reuse a stored session by injecting its localStorage tokens/cookies and
    // probing an authenticated page. The caller refreshes an expired access
    // token when possible, so this path normally avoids a new OTP.
    if (options.session?.accessToken) {
      let reuse: {
        accessToken: string;
        refreshToken: string | null;
        trustedBrowserTokens: string | null;
      } | null = null;

      try {
        await progress('capturing_session', 'Checking stored upstream session...');
        await page.goto(`${base}/login/`, {
          waitUntil: 'domcontentloaded',
          timeout: remaining(30_000),
        });
        await page.evaluate((session) => {
          const ls = (globalThis as unknown as {
            localStorage: {
              setItem(key: string, value: string): void;
            };
          }).localStorage;
          ls.setItem('access_token', session.accessToken);
          ls.setItem('token', session.accessToken);
          if (session.refreshToken) {
            ls.setItem('refreshToken', session.refreshToken);
            ls.setItem('refresh_token', session.refreshToken);
          }
          if (session.trustedBrowserTokens) {
            ls.setItem('lisp_trusted_browser_tokens', session.trustedBrowserTokens);
          }
        }, options.session);

        if (options.session.cookies && Object.keys(options.session.cookies).length) {
          const host = new URL(base).hostname;
          await context.addCookies(
            Object.entries(options.session.cookies).map(([name, value]) => ({
              name,
              value,
              domain: host,
              path: '/',
            })),
          );
        }

        await page.goto(`${base}/client`, {
          waitUntil: 'domcontentloaded',
          timeout: remaining(30_000),
        });
        await page.waitForLoadState('networkidle', { timeout: remaining(20_000) }).catch(() => undefined);
        const loginFormCount = await page.locator('#username').count().catch(() => 0);
        const reusedTokens = await readBrowserTokens(page);

        if (
          !page.url().includes('/login') &&
          loginFormCount === 0 &&
          reusedTokens.accessToken
        ) {
          reuse = {
            accessToken: reusedTokens.accessToken,
            refreshToken: reusedTokens.refreshToken,
            trustedBrowserTokens: reusedTokens.trusted,
          };
        }
      } catch {
        // Invalid/expired stored session — clear it and use OTP login below.
      }

      if (reuse) {
        await progress('capturing_session', 'Reusing upstream session...');
        // afterLogin performs the real work (recharge). Its business errors
        // (for example insufficient upstream balance) must propagate: catching
        // them here would clear a healthy session and trigger another login
        // and OTP for the same operation.
        if (afterLogin) await afterLogin(page);

        // The panel may refresh or rotate tokens while the recharge runs.
        // Capture the latest pair instead of the pre-recharge snapshot.
        const latestTokens = await readBrowserTokens(page).catch(() => null);
        return {
          accessToken: latestTokens?.accessToken || reuse.accessToken,
          refreshToken: latestTokens?.refreshToken ?? reuse.refreshToken,
          trustedBrowserTokens:
            latestTokens?.trusted ?? reuse.trustedBrowserTokens,
          cookies: await readBrowserCookies(context),
          reused: true,
          currentUrl: page.url(),
        };
      }

      await context.clearCookies().catch(() => undefined);
      await page
        .evaluate(() =>
          (globalThis as unknown as {
            localStorage: { clear(): void };
          }).localStorage.clear(),
        )
        .catch(() => undefined);
    }

    await progress('browser_login', 'Opening upstream login page...');
    await page.goto(`${base}/login/`, { waitUntil: 'domcontentloaded', timeout: remaining(30_000) });

    // Wait for the login form to hydrate.
    await page.waitForSelector('#username', { timeout: remaining(20_000) });
    await page.fill('#username', username);
    await page.fill('#password', password);

    await progress('browser_login', 'Submitting credentials...');

    // Capture the login response for diagnostics (never log credentials).
    let loginResponseSnippet = '';
    const loginResponse = page
      .waitForResponse(
        (res) => res.url().includes('/api/v1/login') && res.request().method() === 'POST',
        { timeout: remaining(30_000) },
      )
      .then(async (res) => {
        try {
          loginResponseSnippet = (await res.text()).slice(0, 200);
        } catch {
          // ignore body read failures
        }
        return res;
      })
      .catch(() => null);

    await page.click('button[type="submit"]');
    await loginResponse;
    await page.waitForLoadState('networkidle', { timeout: remaining(20_000) }).catch(() => undefined);

    // The SPA navigates to /verify-otp/ asynchronously after the login API
    // responds, so wait for either the OTP page or a token before deciding.
    await Promise.race([
      page
        .waitForURL((url) => url.toString().includes('verify-otp'), {
          timeout: remaining(20_000),
        })
        .catch(() => null),
      page
        .waitForFunction(
          () => {
            const ls = (globalThis as unknown as {
              localStorage: { getItem(key: string): string | null };
            }).localStorage;
            return Boolean(ls.getItem('access_token') || ls.getItem('token'));
          },
          undefined,
          { timeout: remaining(20_000) },
        )
        .catch(() => null),
    ]);

    const otpInputs = page.locator('input[type="text"]');
    let inputCount = 0;
    try {
      inputCount = await otpInputs.count();
    } catch {
      inputCount = 0;
    }
    const onOtpPage = page.url().includes('verify-otp') || inputCount >= 6;

    if (onOtpPage) {
      await otpInputs
        .first()
        .waitFor({ state: 'visible', timeout: remaining(15_000) })
        .catch(() => undefined);
      await progress('waiting_otp', 'Waiting for OTP SMS...');
      const otp = await getOtp();
      if (!otp) throw new Error('OTP_NOT_RECEIVED');

      await progress('verifying_otp', 'Entering the OTP in the browser...');
      await otpInputs.first().click();
      await page.keyboard.type(otp, { delay: 70 });

      await Promise.all([
        page
          .waitForResponse((res) => res.url().includes('/api/v1/verify-login-otp'), {
            timeout: remaining(30_000),
          })
          .catch(() => null),
        page.click('button:has-text("Verify & Continue")'),
      ]);

      await page.waitForLoadState('networkidle', { timeout: remaining(20_000) }).catch(() => undefined);

      // Give the SPA a moment to persist tokens to localStorage.
      await page.waitForFunction(
        () => {
          const ls = (globalThis as unknown as {
            localStorage: { getItem(key: string): string | null };
          }).localStorage;
          return Boolean(ls.getItem('access_token') || ls.getItem('token'));
        },
        undefined,
        { timeout: remaining(15_000) },
      ).catch(() => undefined);
    }

    // The SPA can keep the /verify-otp/ URL briefly while already rendering the
    // dashboard, so never fail on the URL alone. Only the token matters.
    await progress('capturing_session', 'Capturing session tokens...');
    const tokens = await readBrowserTokens(page);

    if (!tokens.accessToken) {
      const pageText = await page
        .locator('body')
        .innerText()
        .catch(() => '');
      throw new Error(
        `LOGIN_SUCCEEDED_BUT_NO_TOKEN | url=${page.url()} | loginResponse=${loginResponseSnippet} | page=${pageText
          .replace(/\s+/g, ' ')
          .slice(0, 160)}`,
      );
    }

    if (afterLogin) {
      await afterLogin(page);
    }

    // The panel may refresh or rotate tokens while the recharge runs.
    const latestTokens = await readBrowserTokens(page).catch(() => null);
    return {
      accessToken: latestTokens?.accessToken || tokens.accessToken,
      refreshToken: latestTokens?.refreshToken ?? tokens.refreshToken,
      trustedBrowserTokens: latestTokens?.trusted ?? tokens.trusted,
      cookies: await readBrowserCookies(context),
      reused: false,
      currentUrl: page.url(),
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => undefined);
    }
  }
}
