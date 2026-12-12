import { BadRequestException } from '@nestjs/common';

const PHOTO_PATTERN = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

/**
 * Profile pictures are stored as small base64 WebP/JPEG/PNG data URLs so they
 * travel with database backups. The browser resizes before upload; this is a
 * final server-side size/format guard.
 */
export function normalizePhotoData(
  raw: string | null | undefined,
): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;

  const value = raw.trim();
  if (!PHOTO_PATTERN.test(value)) {
    throw new BadRequestException('Photo must be a PNG, JPEG or WebP image');
  }
  if (value.length > 1_500_000) {
    throw new BadRequestException('Photo is too large (max ~1.1 MB)');
  }
  return value;
}
