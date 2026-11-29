import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type SmsAiCategory = 'UPSTREAM_OTP' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'OTHER';

export interface SmsAiClassification {
  category: SmsAiCategory;
  isOtp: boolean;
  otp: string | null;
  confidence: number;
  reason: string;
  provider: string;
  model: string | null;
  /** True when the caller should use the deterministic parser instead. */
  fallback: boolean;
  error?: string;
  /** Verified payment fields (only filled from validated SMS text). */
  isPayment: boolean;
  amountPaisa: number | null;
  trxId: string | null;
  referenceCode: string | null;
  senderMobile: string | null;
}

export interface ValidatedAiResult {
  category: SmsAiCategory;
  isOtp: boolean;
  otp: string | null;
  confidence: number;
  reason: string;
  fallback: boolean;
  isPayment: boolean;
  amountPaisa: number | null;
  trxId: string | null;
  referenceCode: string | null;
  senderMobile: string | null;
}

const EMPTY_PAYMENT = {
  isPayment: false,
  amountPaisa: null as number | null,
  trxId: null as string | null,
  referenceCode: null as string | null,
  senderMobile: null as string | null,
};

const CATEGORY_MAP: Record<string, SmsAiCategory> = {
  UPSTREAM_OTP: 'UPSTREAM_OTP',
  UPSTREAM: 'UPSTREAM_OTP',
  OTP: 'UPSTREAM_OTP',
  LOGIN_OTP: 'UPSTREAM_OTP',
  LOGIN: 'UPSTREAM_OTP',
  BKASH: 'BKASH',
  B_KASH: 'BKASH',
  NAGAD: 'NAGAD',
  ROCKET: 'ROCKET',
  DBBL: 'ROCKET',
  OTHER: 'OTHER',
};

const OTP_PATTERN = /^[A-Z0-9]{4,8}$/;

const BANGLA_DIGITS: Record<string, string> = {
  '০': '0',
  '১': '1',
  '২': '2',
  '৩': '3',
  '৪': '4',
  '৫': '5',
  '৬': '6',
  '৭': '7',
  '৮': '8',
  '৯': '9',
};

const ARABIC_DIGITS: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
};

function normalizeDigits(value: string): string {
  return value
    .replace(/[০-৯]/g, (digit) => BANGLA_DIGITS[digit] ?? digit)
    .replace(/[٠-٩]/g, (digit) => ARABIC_DIGITS[digit] ?? digit);
}

function normalizeCategory(value: unknown): SmsAiCategory {
  const raw = String(value ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z_]/g, '');
  const mapped = CATEGORY_MAP[raw];
  if (mapped) return mapped;

  const compact = raw.replace(/_/g, '');
  if (compact.includes('UPSTREAM') && compact.includes('OTP')) return 'UPSTREAM_OTP';
  if (compact.includes('BKASH')) return 'BKASH';
  if (compact.includes('NAGAD')) return 'NAGAD';
  if (compact.includes('ROCKET') || compact.includes('DBBL')) return 'ROCKET';
  return 'OTHER';
}

function clampConfidence(value: unknown): number {
  let number = Number(value);
  if (!Number.isFinite(number)) return 0;
  if (number > 1 && number <= 100) number /= 100;
  return Math.min(1, Math.max(0, number));
}

function text(value: unknown, max = 300): string {
  return String(value ?? '').trim().slice(0, max);
}

/** Returns the OTP only when it is a plausible code that exists in the SMS. */
function normalizeOtp(value: unknown, body: string): string | null {
  if (value === null || value === undefined) return null;
  const candidate = normalizeDigits(String(value))
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!OTP_PATTERN.test(candidate)) return null;
  if (!/[0-9]/.test(candidate)) return null;

  const upper = normalizeDigits(body).toUpperCase();
  const compact = upper.replace(/\s+/g, '');
  const escaped = candidate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const standalone = new RegExp(`(?<![A-Z0-9])${escaped}(?![A-Z0-9])`);
  if (!standalone.test(upper) && !standalone.test(compact)) return null;

  return candidate;
}

function normalizeAiAmount(value: unknown, body: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const cleaned = normalizeDigits(String(value))
    .replace(/(?:BDT|Tk\.?|৳|Taka)/gi, '')
    .replace(/,/g, '')
    .trim();
  const number = Number(cleaned);
  if (!Number.isFinite(number) || number <= 0 || number > 10_000_000) return null;

  const normalizedBody = normalizeDigits(body).replace(/,/g, '');
  const variants = [String(number), number.toFixed(2)];
  if (Number.isInteger(number)) variants.push(number.toFixed(0));
  if (!variants.some((candidate) => normalizedBody.includes(candidate))) return null;

  return Math.round(number * 100);
}

function normalizeAiToken(
  value: unknown,
  body: string,
  min: number,
  max: number,
): string | null {
  const candidate = String(value ?? '')
    .trim()
    .replace(/^[#:.\s]+|[#:.\s]+$/g, '');
  if (!new RegExp(`^[A-Za-z0-9_-]{${min},${max}}$`).test(candidate)) return null;

  const normalizedBody = normalizeDigits(body).toUpperCase();
  if (!normalizedBody.includes(candidate.toUpperCase())) return null;
  return candidate;
}

function normalizeAiMobile(value: unknown, body: string): string | null {
  let digits = normalizeDigits(String(value ?? '')).replace(/\D/g, '');
  if (digits.startsWith('88') && digits.length === 13) digits = digits.slice(2);
  if (digits.startsWith('880') && digits.length === 13) digits = digits.slice(3);
  if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`;
  if (!/^01[3-9]\d{8}$/.test(digits)) return null;

  const bodyDigits = normalizeDigits(body).replace(/\D/g, '');
  return bodyDigits.includes(digits) || bodyDigits.includes(digits.slice(1))
    ? digits
    : null;
}

function sanitizePaymentFields(
  record: Record<string, unknown>,
  category: SmsAiCategory,
  body: string,
  confidence: number,
  minConfidence: number,
): Pick<
  ValidatedAiResult,
  'isPayment' | 'amountPaisa' | 'trxId' | 'referenceCode' | 'senderMobile'
> {
  if (!['BKASH', 'NAGAD', 'ROCKET'].includes(category)) return { ...EMPTY_PAYMENT };
  if (confidence < minConfidence) return { ...EMPTY_PAYMENT };

  const flag = record.is_payment ?? record.isPayment;
  const isPayment =
    flag === true || String(flag ?? '').trim().toLowerCase() === 'true';
  if (!isPayment) return { ...EMPTY_PAYMENT };

  const amountPaisa = normalizeAiAmount(
    record.amount ?? record.amount_bdt ?? record.amountPaisa,
    body,
  );
  const trxId = normalizeAiToken(
    record.trx_id ?? record.trxId ?? record.transaction_id,
    body,
    6,
    32,
  );
  const referenceCode = normalizeAiToken(
    record.reference ?? record.reference_code ?? record.ref,
    body,
    3,
    16,
  );
  const senderMobile = normalizeAiMobile(
    record.sender_mobile ?? record.senderMobile,
    body,
  );

  return {
    isPayment: Boolean(amountPaisa || trxId),
    amountPaisa,
    trxId,
    referenceCode,
    senderMobile,
  };
}

/**
 * Validates the model output before it can ever reach the upstream login.
 * The AI is untrusted: it must return a category, and any OTP must be a
 * 4–8 character alphanumeric code that appears verbatim in the original SMS.
 */
export function sanitizeAiResult(
  raw: unknown,
  body: string,
  minConfidence: number,
): ValidatedAiResult {
  if (!raw || typeof raw !== 'object') {
    return {
      category: 'OTHER',
      isOtp: false,
      otp: null,
      confidence: 0,
      reason: 'AI returned an invalid response',
      fallback: true,
      ...EMPTY_PAYMENT,
    };
  }

  const record = raw as Record<string, unknown>;
  const category = normalizeCategory(record.category);
  const confidence = clampConfidence(record.confidence);
  const reason = text(record.reason ?? '');
  const claimedOtp =
    record.otp ?? record.otp_code ?? record.otpCode ?? record.code ?? null;

  if (category === 'BKASH' || category === 'NAGAD' || category === 'ROCKET') {
    return {
      category,
      isOtp: false,
      otp: null,
      confidence,
      reason: reason || `${category} message — no upstream login OTP`,
      fallback: false,
      ...sanitizePaymentFields(record, category, body, confidence, minConfidence),
    };
  }

  if (category === 'OTHER') {
    return {
      category,
      isOtp: false,
      otp: null,
      confidence,
      reason: reason || 'Not an upstream OTP',
      fallback: false,
      ...EMPTY_PAYMENT,
    };
  }

  // Category is UPSTREAM_OTP from here.
  const isOtpFlag = record.is_otp ?? record.isOtp;
  const explicitlyNotOtp =
    isOtpFlag === false ||
    String(isOtpFlag ?? '').trim().toLowerCase() === 'false';

  if (explicitlyNotOtp) {
    return {
      category,
      isOtp: false,
      otp: null,
      confidence,
      reason: reason || 'AI marked this as not an OTP',
      fallback: true,
      ...EMPTY_PAYMENT,
    };
  }

  if (confidence < minConfidence) {
    return {
      category,
      isOtp: false,
      otp: null,
      confidence,
      reason: `AI confidence ${confidence.toFixed(2)} below ${minConfidence.toFixed(2)}`,
      fallback: true,
      ...EMPTY_PAYMENT,
    };
  }

  const otp = normalizeOtp(claimedOtp, body);
  if (!otp) {
    return {
      category,
      isOtp: false,
      otp: null,
      confidence,
      reason: reason || 'AI OTP was missing, ambiguous, or not present in the SMS',
      fallback: true,
      ...EMPTY_PAYMENT,
    };
  }

  return {
    category,
    isOtp: true,
    otp,
    confidence,
    reason: reason || 'Upstream login OTP',
    fallback: false,
    ...EMPTY_PAYMENT,
  };
}

function extractJson(textResponse: string): unknown {
  const cleaned = textResponse
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) {
    throw new Error('AI response did not contain a JSON object');
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

@Injectable()
export class SmsAiClassifierService {
  private readonly logger = new Logger('SmsAiClassifier');

  constructor(private readonly config: ConfigService) {}

  isEnabled(): boolean {
    return this.settings().enabled;
  }

  private settings() {
    const provider = (this.config.get<string>('AI_PROVIDER') || 'gemini')
      .trim()
      .toLowerCase();

    const key =
      this.config.get<string>('AI_API_KEY') ||
      (provider === 'gemini'
        ? this.config.get<string>('GEMINI_API_KEY')
        : provider === 'openai'
          ? this.config.get<string>('OPENAI_API_KEY')
          : provider === 'deepseek'
            ? this.config.get<string>('DEEPSEEK_API_KEY')
            : provider === 'opencode-go' || provider === 'opencode'
              ? this.config.get<string>('OPENCODE_API_KEY')
              : '') ||
      '';

    const explicitlyDisabled = ['false', '0', 'no', 'off'].includes(
      (this.config.get<string>('AI_CLASSIFIER_ENABLED') || '')
        .trim()
        .toLowerCase(),
    );
    const isOpenCode = provider === 'opencode-go' || provider === 'opencode';
    const enabled =
      !explicitlyDisabled &&
      provider !== 'none' &&
      provider !== 'disabled' &&
      Boolean(key);

    const defaults: Record<string, string> = {
      gemini: 'gemini-2.0-flash',
      openai: 'gpt-4o-mini',
      deepseek: 'deepseek-chat',
      // OpenCode Go model IDs are listed at
      // https://opencode.ai/inference/go/v1/models — override with AI_MODEL.
      'opencode-go': 'deepseek-v4.1-flash',
      opencode: 'deepseek-v4.1-flash',
    };

    const model =
      this.config.get<string>('AI_MODEL') || defaults[provider] || 'gemini-2.0-flash';

    const baseUrl = (
      this.config.get<string>('AI_BASE_URL') ||
      (provider === 'gemini'
        ? 'https://generativelanguage.googleapis.com'
        : provider === 'deepseek'
          ? 'https://api.deepseek.com'
          : provider === 'opencode-go'
            ? 'https://opencode.ai/inference/go'
            : provider === 'opencode'
              ? 'https://opencode.ai/inference'
              : 'https://api.openai.com')
    ).replace(/\/+$/, '');

    const opencodeSession =
      this.config.get<string>('AI_OPENCODE_SESSION') ||
      'ses_isp_sms_classifier';

    const userAgent =
      this.config.get<string>('AI_USER_AGENT') ||
      'JR-Communication-SMS-AI/1.0';

    const timeoutMsRaw = Number(this.config.get<string>('AI_TIMEOUT_MS'));
    const timeoutMs =
      Number.isFinite(timeoutMsRaw) && timeoutMsRaw >= 1000
        ? Math.min(timeoutMsRaw, 20_000)
        : 5_000;

    const minConfidenceRaw = Number(this.config.get<string>('AI_MIN_CONFIDENCE'));
    const minConfidence =
      Number.isFinite(minConfidenceRaw) && minConfidenceRaw >= 0 && minConfidenceRaw <= 1
        ? minConfidenceRaw
        : 0.65;

    const panelName =
      this.config.get<string>('UPSTREAM_PANEL_NAME') || 'Triangle';

    return {
      provider,
      key,
      enabled,
      model,
      baseUrl,
      timeoutMs,
      minConfidence,
      panelName,
      isOpenCode,
      opencodeSession,
      userAgent,
    };
  }

  private prompt(sender: string | null, body: string, panelName: string) {
    return `You are an SMS classifier for an ISP billing system. The SMS is forwarded unmodified from the operator's phone.

Upstream ISP panel: ${panelName}

Categories:
- UPSTREAM_OTP: a login, sign-in, verification, or one-time password for the upstream ISP panel.
- BKASH: bKash transaction, payment, cash-in, cash-out, balance, or bKash verification code.
- NAGAD: Nagad transaction, payment, balance, or Nagad verification code.
- ROCKET: Rocket (DBBL) transaction, payment, balance, or Rocket verification code.
- OTHER: promotional, informational, or unrelated SMS.

Rules:
1. A bKash/Nagad/Rocket OTP is NOT an upstream OTP. Classify it as that MFS category.
2. For UPSTREAM_OTP, extract ONLY the exact login/verification code (4-8 letters/digits). Ignore account/ID numbers, Trx IDs, reference numbers, phone/wallet numbers, amounts, dates, and expiry durations.
3. The extracted OTP must appear verbatim in the SMS. If there are multiple possible codes or you are unsure, return is_otp=false and otp=null.
4. The SMS may be in English, Bengali, or Banglish. Bengali digits must be understood (e.g. ১২৩৪৫৬).
5. Return confidence 0.0-1.0.
6. For BKASH/NAGAD/ROCKET Receive/Send Money, Cash In, Cash Out, or Merchant Payment messages, set is_payment=true and extract amount (BDT), trx_id, reference, and sender_mobile. Use null when a value is not clearly present. Never invent a value.
7. A Reference is the short 4-digit code in the SMS; it is NOT the Trx ID.
8. For an MFS OTP, balance notice, promotion, or unrelated message: is_payment=false and all payment fields null.

Return ONLY this JSON object (no markdown, no extra text):
{"category":"UPSTREAM_OTP|BKASH|NAGAD|ROCKET|OTHER","is_otp":true|false,"otp":"code or null","is_payment":true|false,"amount":"250.00","trx_id":"ABC123XY","reference":"1000","sender_mobile":"01712345678","confidence":0.0,"reason":"brief explanation"}

Examples:
- Sender: UpstreamAuth | "Your login verification code is 489210." -> {"category":"UPSTREAM_OTP","is_otp":true,"otp":"489210","is_payment":false,"amount":null,"trx_id":null,"reference":null,"sender_mobile":null,"confidence":0.99,"reason":"login verification code"}
- Sender: LISP | "Your ID is 123456 and your one time password is 654321." -> {"category":"UPSTREAM_OTP","is_otp":true,"otp":"654321","is_payment":false,"amount":null,"trx_id":null,"reference":null,"sender_mobile":null,"confidence":0.98,"reason":"one time password, ID ignored"}
- Sender: bKash | "You have received Tk 250.00 from 01712345678. Trx ID ABC123XY. Ref 1000." -> {"category":"BKASH","is_otp":false,"otp":null,"is_payment":true,"amount":"250.00","trx_id":"ABC123XY","reference":"1000","sender_mobile":"01712345678","confidence":0.99,"reason":"bKash receive payment"}
- Sender: bKash | "Your bKash verification code is 123456." -> {"category":"BKASH","is_otp":false,"otp":null,"is_payment":false,"amount":null,"trx_id":null,"reference":null,"sender_mobile":null,"confidence":0.99,"reason":"bKash code, not a payment"}
- Sender: Rocket | "TxnID: 1234567890. You have received BDT 500.00 from 01812345678. Ref. 1001." -> {"category":"ROCKET","is_otp":false,"otp":null,"is_payment":true,"amount":"500.00","trx_id":"1234567890","reference":"1001","sender_mobile":"01812345678","confidence":0.98,"reason":"Rocket receive payment"}
- Sender: 01339912544 | "আপনার OTP হলো ১২৩৪৫৬" -> {"category":"UPSTREAM_OTP","is_otp":true,"otp":"123456","is_payment":false,"amount":null,"trx_id":null,"reference":null,"sender_mobile":null,"confidence":0.97,"reason":"Bengali OTP"}

SMS sender: ${sender ?? 'unknown'}
SMS text:
${body}`;
  }

  private async callGemini(
    baseUrl: string,
    model: string,
    key: string,
    prompt: string,
    signal: AbortSignal,
  ): Promise<string> {
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 500,
          responseMimeType: 'application/json',
        },
      }),
      signal,
    });

    if (!response.ok) {
      throw new Error(`Gemini HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return (payload.candidates?.[0]?.content?.parts ?? [])
      .map((part) => part.text ?? '')
      .join('');
  }

  private async callOpenAiCompatible(
    baseUrl: string,
    model: string,
    key: string,
    prompt: string,
    signal: AbortSignal,
    options: {
      opencode?: boolean;
      session?: string;
      userAgent?: string;
    } = {},
  ): Promise<string> {
    // OpenCode expects /openai/v1/chat/completions; other OpenAI-compatible
    // providers use /v1/chat/completions.
    const url = options.opencode
      ? `${baseUrl}/openai/v1/chat/completions`
      : `${baseUrl}/v1/chat/completions`;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
      'User-Agent':
        options.userAgent || 'JR-Communication-SMS-AI/1.0',
    };
    if (options.opencode) {
      headers['x-opencode-session'] =
        options.session || 'ses_isp_sms_classifier';
    }

    const body: Record<string, unknown> = {
      model,
      temperature: 0,
      max_tokens: 500,
      messages: [
        {
          role: 'system',
          content:
            'You are a strict SMS classifier. Return only valid JSON matching the requested schema.',
        },
        { role: 'user', content: prompt },
      ],
    };

    // OpenCode's gateway may translate models that do not support OpenAI's
    // JSON mode, so rely on the strict prompt and local JSON extraction there.
    if (!options.opencode) {
      body.response_format = { type: 'json_object' };
    }

    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!response.ok) {
      throw new Error(`AI HTTP ${response.status}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return payload.choices?.[0]?.message?.content ?? '';
  }

  /**
   * Returns null when AI classification is disabled/not configured; the
   * caller then uses the deterministic parser. On any failure, returns a
   * fallback result with the error so the caller can still process the SMS.
   */
  async classify(input: {
    sender: string | null;
    body: string;
  }): Promise<SmsAiClassification | null> {
    const settings = this.settings();
    if (!settings.enabled) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    const prompt = this.prompt(input.sender, input.body, settings.panelName);

    try {
      const rawText =
        settings.provider === 'gemini'
          ? await this.callGemini(
              settings.baseUrl,
              settings.model,
              settings.key,
              prompt,
              controller.signal,
            )
          : await this.callOpenAiCompatible(
              settings.baseUrl,
              settings.model,
              settings.key,
              prompt,
              controller.signal,
              {
                opencode: settings.isOpenCode,
                session: settings.opencodeSession,
                userAgent: settings.userAgent,
              },
            );

      const raw = extractJson(rawText);
      const validated = sanitizeAiResult(raw, input.body, settings.minConfidence);

      return {
        ...validated,
        provider: settings.provider,
        model: settings.model,
      };
    } catch (error) {
      const message = (error as Error)?.message || 'AI classification failed';
      this.logger.warn(`AI classifier failed: ${message}`);

      return {
        category: 'OTHER',
        isOtp: false,
        otp: null,
        confidence: 0,
        reason: 'AI unavailable — deterministic classifier used',
        provider: settings.provider,
        model: settings.model,
        fallback: true,
        error: message.slice(0, 300),
        ...EMPTY_PAYMENT,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
