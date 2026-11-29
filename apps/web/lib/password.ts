const PASSWORD_CHARS =
  'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*';

function randomInt(max: number): number {
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] % max;
  }
  return Math.floor(Math.random() * max);
}

/** Strong password with at least one upper, lower, digit and symbol. */
export function generatePassword(length = 16): string {
  const size = Math.max(12, Math.min(32, length));
  const required = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(24)],
    'abcdefghijkmnopqrstuvwxyz'[randomInt(24)],
    '23456789'[randomInt(8)],
    '!@#$%^&*'[randomInt(8)],
  ];

  const chars = [...required];
  while (chars.length < size) {
    chars.push(PASSWORD_CHARS[randomInt(PASSWORD_CHARS.length)]);
  }

  for (let index = chars.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [chars[index], chars[swap]] = [chars[swap], chars[index]];
  }

  return chars.join('');
}

export async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}
