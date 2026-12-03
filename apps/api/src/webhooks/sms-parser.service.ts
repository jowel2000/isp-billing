import { Injectable } from '@nestjs/common';

export interface ParsedSms {
  kind: 'payment' | 'otp' | 'unknown';
  provider: string | null;
  amountPaisa: number | null;
  trxId: string | null;
  referenceCode: string | null;
  senderMobile: string | null;
  otpCode: string | null;
  otpLike?: boolean;
  otpReason?: string;
  otpCandidates?: string[];
  blocked?: string;
  /** bKash/Nagad/Rocket flow inferred from the SMS text. */
  mfsChannel?: 'send_money' | 'cash_in' | 'cash_out' | 'merchant' | null;
  /**
   * Money direction from the message text. Only incoming payments may ever
   * auto-verify/recharge; outgoing SMS from the same phone must be ignored.
   */
  direction?: 'in' | 'out' | null;
}

interface OtpExtraction {
  code: string | null;
  reason?: 'OTP_NOT_FOUND' | 'OTP_AMBIGUOUS';
  candidates?: string[];
  confidence?: 'high' | 'low';
}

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

function normalize(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[০-৯]/g, (digit) => BANGLA_DIGITS[digit] ?? digit)
    .replace(/[٠-٩]/g, (digit) => ARABIC_DIGITS[digit] ?? digit)
    .replace(/[‐‑‒–—−]/g, '-');
}

function firstMatch(source: string, patterns: RegExp[]): string | null {
  for (const pattern of patterns) {
    const match = source.match(pattern);
    if (match?.[1]) return match[1].trim();
  }
  return null;
}

/**
 * Triangle sends both a 6-digit account/ID and a 6-digit OTP. The code next
 * to an OTP keyword wins; a lone plausible candidate is accepted as a
 * low-confidence fallback. Two or more candidates are never guessed.
 */
const OTP_KEYWORD = String.raw`(?:otp|o\.?t\.?p|one[\s-]*time(?:\s*(?:password|passcode|code|pin))?|verification\s*(?:code|pin)|login\s*(?:code|otp)|passcode|পাসওয়ার্ড|কোড|ওটিপি|যাচাই)`;

const OTP_KEYWORD_RE = new RegExp(OTP_KEYWORD, 'iu');
const OTP_NEAR = new RegExp(
  `${OTP_KEYWORD}[^0-9]{0,40}?(?=[A-Z0-9]*\\d)([A-Z0-9]{4,8})(?![A-Z0-9])`,
  'iu',
);

// 4–8 alphanumeric characters, at least one digit, not part of a longer token.
const OTP_ANY = /(?<![A-Z0-9])(?=[A-Z0-9]*\d)[A-Z0-9]{4,8}(?![A-Z0-9])/gi;
const OTP_SEPARATED = /(?<!\d)(\d{3})[ -](\d{3})(?!\d)/;

function isYear(code: string): boolean {
  return /^(19|20)\d{2}$/.test(code);
}

function isAmountNear(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 32), index);
  return /(?:BDT|Tk\.?|৳|amount|টাকা|paid|payment)\s*$/i.test(before);
}

function isPmtNear(text: string, index: number): boolean {
  const before = text.slice(Math.max(0, index - 16), index);
  return /(?:^|\s)pmt\s*#?\s*$/i.test(before);
}

export function extractOtpCode(body: string): OtpExtraction {
  const text = normalize(body ?? '');

  // 1) Code immediately after an OTP keyword wins (handles ID + OTP messages).
  const near = OTP_NEAR.exec(text);
  if (near?.[1]) {
    const code = near[1].toUpperCase();
    const codeIndex = (near.index ?? 0) + near[0].lastIndexOf(near[1]);
    if (!isYear(code) && !isAmountNear(text, codeIndex) && !isPmtNear(text, codeIndex)) {
      return { code, confidence: 'high' };
    }
  }

  // 2) Separated digits near a keyword: "123 456" / "123-456".
  if (OTP_KEYWORD_RE.test(text)) {
    const separated = text.match(OTP_SEPARATED);
    if (separated) {
      const code = `${separated[1]}${separated[2]}`;
      if (!isYear(code)) return { code, confidence: 'high' };
    }
  }

  // 3) Exactly one plausible standalone candidate -> low confidence.
  const candidates = [...text.matchAll(OTP_ANY)]
    .map((match) => ({
      code: match[0].toUpperCase(),
      index: match.index ?? 0,
    }))
    .filter(
      (candidate) =>
        !isYear(candidate.code) &&
        !isAmountNear(text, candidate.index) &&
        !isPmtNear(text, candidate.index),
    )
    .map((candidate) => candidate.code);

  const unique = [...new Set(candidates)];
  if (unique.length === 1) {
    return { code: unique[0], confidence: 'low' };
  }
  if (unique.length > 1) {
    return { code: null, reason: 'OTP_AMBIGUOUS', candidates: unique };
  }
  return { code: null, reason: 'OTP_NOT_FOUND' };
}

/**
 * Triangle sends its OTP from 09612770444 (user-confirmed). The number may
 * arrive with or without the country prefix.
 */
const TRIANGLE_SENDER_TAIL = '9612770444';

function isTriangleSender(sender: string): boolean {
  const digits = sender.replace(/\D/g, '');
  return digits === TRIANGLE_SENDER_TAIL || digits.endsWith(TRIANGLE_SENDER_TAIL);
}

@Injectable()
export class SmsParserService {
  parse(
    rawBody: string,
    rawSender: string | null | undefined,
    otpWindowActive = false,
  ): ParsedSms {
    const body = normalize(rawBody ?? '');
    const sender = normalize(rawSender ?? '');
    const source = `${sender} ${body}`;

    // Block rule: only a numbered payment marker ("pmt#123456" or
    // "pmt 123456") is ignored. A bare "pmt" word must not discard a real
    // bKash/Nagad/Rocket transaction SMS.
    if (/\bpmt\s*#?\s*\d{4,8}\b/i.test(body)) {
      return {
        kind: 'unknown',
        provider: null,
        amountPaisa: null,
        trxId: null,
        referenceCode: null,
        senderMobile: null,
        otpCode: null,
        blocked: 'pmt-marker',
      };
    }

    const extraction = extractOtpCode(body);
    const looksLikeOtp =
      isTriangleSender(sender) ||
      /(otp|verification code|one[\s-]*time|triangle|পাসওয়ার্ড|কোড|ওটিপি|যাচাই)/i.test(
        source,
      );
    const otpContext = looksLikeOtp || otpWindowActive;

    const triangle = isTriangleSender(sender);

    if (triangle) {
      // Safety: the Triangle number is OTP-only. It must NEVER be a payment.
      return {
        kind: otpContext && extraction.code ? 'otp' : 'unknown',
        provider: 'triangle',
        amountPaisa: null,
        trxId: null,
        referenceCode: null,
        senderMobile: null,
        otpCode: extraction.code,
        otpLike: true,
        otpReason: extraction.code ? undefined : extraction.reason,
        otpCandidates: extraction.candidates,
      };
    }

    const provider = this.detectProvider(source);
    const amount = firstMatch(body, [
      /(?:Tk\.?|Taka|BDT|৳|Amount)\s*[:=]?\s*([0-9,]+(?:\.\d{1,2})?)/i,
      /([0-9,]+(?:\.\d{1,2})?)\s*(?:টাকা|Tk\b|Taka\b|BDT\b)/i,
    ]);
    const trxId = firstMatch(body, [
      /(?:Trx\.?\s*(?:ID)?|Transaction\s*(?:ID|No\.?|Number)?|Txn\.?\s*(?:ID)?|TXN|ট্রানজেকশন(?:\s*আইডি)?)\s*[:#]?\s*([A-Za-z0-9_-]{6,32})/i,
    ]);
    const referenceCode = firstMatch(body, [
      /\b(?:Ref(?:erence)?|Rf)\.?\s*(?:ID|No\.?|Number|Code|নং|নম্বর)?\s*[:#-]?\s*([A-Za-z0-9]{3,16})\b/i,
      /\b(?:রেফারেন্স)\b\s*(?:আইডি|নং|নম্বর|কোড)?\s*[:#-]?\s*([A-Za-z0-9]{3,16})\b/i,
    ]);
    const senderMobile = this.extractMobile(body);
    const mfsChannel = this.detectChannel(body);
    const direction = this.detectDirection(body);

    // A real incoming payment wins over the generic "any 6-digit code while
    // an OTP window is active" rule. Outgoing transfers and promotional
    // messages must never create a payment/recharge.
    if (amount && trxId && (direction === 'in' || (direction === null && provider))) {
      const taka = Number(amount.replace(/,/g, ''));
      return {
        kind: 'payment',
        provider,
        amountPaisa: taka > 0 ? Math.round(taka * 100) : null,
        trxId,
        referenceCode,
        senderMobile,
        mfsChannel,
        direction,
        otpCode: null,
      };
    }

    if (otpContext && extraction.code) {
      return {
        kind: 'otp',
        provider: provider ?? 'triangle',
        amountPaisa: null,
        trxId: null,
        referenceCode: null,
        senderMobile: null,
        otpCode: extraction.code,
        otpLike: true,
      };
    }

    if (otpContext) {
      return {
        kind: 'unknown',
        provider,
        amountPaisa: null,
        trxId: null,
        referenceCode,
        senderMobile,
        otpCode: null,
        otpLike: true,
        otpReason: extraction.reason,
        otpCandidates: extraction.candidates,
      };
    }

    // An incoming transaction without a readable Trx ID is kept as a payment
    // so the inbox asks for manual review instead of silently dropping it.
    if (amount && direction === 'in') {
      const taka = Number(amount.replace(/,/g, ''));
      return {
        kind: 'payment',
        provider,
        amountPaisa: taka > 0 ? Math.round(taka * 100) : null,
        trxId,
        referenceCode,
        senderMobile,
        mfsChannel,
        direction,
        otpCode: null,
      };
    }

    return {
      kind: 'unknown',
      provider,
      amountPaisa: null,
      trxId: null,
      referenceCode,
      senderMobile,
      direction,
      otpCode: null,
    };
  }

  /**
   * Classifies the money flow from the message body. The forwarded phone may
   * receive both incoming and outgoing bKash/Nagad/Rocket SMS, so an outgoing
   * transfer must never be treated as a customer payment.
   */
  private detectDirection(body: string): 'in' | 'out' | null {
    if (
      /(?:you\s+have\s+received|cash\s*in|payment\s+received|received\s+(?:tk|taka|bdt|৳)|(?:tk|taka|bdt|৳)\s*[\d.,]+\s*(?:has\s+been|is|was)?\s*(?:received|credited|deposited)|(?:credit(?:ed)?\s+(?:of|to)|deposit(?:ed)?)|আপনি.{0,30}(?:পেয়েছেন|জমা)|পেয়েছেন|ক্যাশ\s*ইন)/i.test(
        body,
      )
    ) {
      return 'in';
    }
    if (
      /(?:you\s+have\s+sent|cash\s*out|send\s*money|sent\s+(?:tk|taka|bdt|৳)|(?:tk|taka|bdt|৳)\s*[\d.,]+\s*(?:has\s+been|is|was)?\s*(?:sent|paid|deducted|withdrawn|transferred)|payment\s+(?:of\s+)?(?:tk|taka|bdt|৳)?|paid\s+(?:tk|taka|bdt|৳)|withdraw|রিচার্জ\s*করেছেন|আপনি.{0,30}(?:পাঠিয়েছেন|পরিশোধ)|পাঠিয়েছেন|ক্যাশ\s*আউট)/i.test(
        body,
      )
    ) {
      return 'out';
    }
    return null;
  }

  private detectProvider(source: string): string | null {
    const lower = source.toLowerCase();
    if (lower.includes('bkash') || lower.includes('বিকাশ')) return 'bkash';
    if (lower.includes('nagad') || lower.includes('নগদ')) return 'nagad';
    if (
      lower.includes('rocket') ||
      lower.includes('রকেট') ||
      lower.includes('dbbl') ||
      lower.includes('ডিবিবিএল') ||
      /\b16216\b/.test(lower)
    ) {
      return 'rocket';
    }
    return null;
  }

  private detectChannel(
    body: string,
  ): 'send_money' | 'cash_in' | 'cash_out' | 'merchant' | null {
    if (/(?:cash\s*in|ক্যাশ\s*ইন)/i.test(body)) return 'cash_in';
    if (/(?:cash\s*out|ক্যাশ\s*আউট)/i.test(body)) return 'cash_out';
    if (/(?:send\s*money|সেন্ড\s*মানি)/i.test(body)) return 'send_money';
    if (/(?:merchant|মার্চেন্ট|payment)/i.test(body)) return 'merchant';
    return null;
  }

  private extractMobile(body: string): string | null {
    const candidates: string[] = [];

    const near = body.match(
      /(?:from|থেকে)\s*(?:\+?88)?0?[-\s]?(1[3-9](?:[-\s]?\d){8})/i,
    );
    if (near?.[1]) candidates.push(near[1]);

    const generic = body.match(
      /(?<![A-Za-z0-9])(?:\+?88)?0?[-\s]?(1[3-9](?:[-\s]?\d){8})(?![A-Za-z0-9])/g,
    );
    if (generic) {
      for (const match of generic) {
        const digits = match.replace(/\D/g, '');
        candidates.push(digits);
      }
    }

    for (const raw of candidates) {
      let digits = raw.replace(/\D/g, '');
      if (digits.startsWith('88') && digits.length === 13) digits = digits.slice(2);
      if (digits.startsWith('880') && digits.length === 13) digits = digits.slice(3);
      if (digits.length === 10 && digits.startsWith('1')) digits = `0${digits}`;
      if (/^01[3-9]\d{8}$/.test(digits)) return digits;
    }

    return null;
  }
}
