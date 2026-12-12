'use client';

/** Resize a selected image to a small square avatar data URL. */
export async function fileToAvatarDataUrl(
  file: File,
  size = 256,
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please select a PNG, JPEG or WebP image');
  }
  if (file.size > 8 * 1024 * 1024) {
    throw new Error('Image is too large (max 8 MB before resize)');
  }

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not process this image');

  const scale = Math.max(size / bitmap.width, size / bitmap.height);
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  context.drawImage(
    bitmap,
    Math.round((size - width) / 2),
    Math.round((size - height) / 2),
    width,
    height,
  );
  bitmap.close?.();

  return canvas.toDataURL('image/webp', 0.86);
}
