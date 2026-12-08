const DHAKA_TIME_ZONE = 'Asia/Dhaka';

/** First recharge may auto-start from today only for payments this recent. */
export const FIRST_RECHARGE_WINDOW_DAYS = 7;

/** YYYY-MM-DD for "today" in the operators' Dhaka time zone. */
export function dhakaDateString(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: DHAKA_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const value = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? '';

  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function isWithinFirstRechargeWindow(
  referenceAt: Date,
  now: Date = new Date(),
): boolean {
  const age = now.getTime() - referenceAt.getTime();
  if (!Number.isFinite(age) || age < 0) return false;
  return age <= FIRST_RECHARGE_WINDOW_DAYS * 24 * 60 * 60 * 1000;
}
