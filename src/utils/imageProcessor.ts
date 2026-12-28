import type { PhotoQualityMode, ProcessedImage } from '../types';

const QUALITY_PRESETS: Record<
  PhotoQualityMode,
  { maxDim: number; maxChars: number; initialQuality: number; minQuality: number }
> = {
  // Crisp Full HD 2048px compressed for Google Drive (no 1MB Firestore limit)
  hd: {
    maxDim: 2048,
    maxChars: 2_200_000,
    initialQuality: 0.9,
    minQuality: 0.7,
  },
  // Lighter HD 1280px for weak mobile signal
  compact: {
    maxDim: 1280,
    maxChars: 450_000,
    initialQuality: 0.8,
    minQuality: 0.58,
  },
};

const MAX_THUMB_DIM = 320;
const MAX_THUMB_CHARS = 45_000;

function supportsWebP(): boolean {
  try {
    const c = document.createElement('canvas');
    c.width = 2;
    c.height = 2;
    return c.toDataURL('image/webp', 0.85).startsWith('data:image/webp;base64,');
  } catch {
    return false;
  }
}

const PREFERRED_MIME = typeof document !== 'undefined' && supportsWebP() ? 'image/webp' : 'image/jpeg';

async function loadImageSource(
  file: File
): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement if browser lacks option or format support
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error(`Không thể đọc tệp ảnh "${file.name}". Định dạng có thể chưa được trình duyệt hỗ trợ.`));
    };
    img.src = objectUrl;
  });
}

function renderToDataUrl(
  source: CanvasImageSource,
  srcWidth: number,
  srcHeight: number,
  maxDim: number,
  maxChars: number,
  initialQuality: number,
  minQuality = 0.5
): { dataUrl: string; width: number; height: number } {
  let targetScale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
  let width = Math.max(1, Math.round(srcWidth * targetScale));
  let height = Math.max(1, Math.round(srcHeight * targetScale));

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
  }

  const encode = (w: number, h: number, quality: number): string => {
    canvas.width = w;
    canvas.height = h;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, w, h);

    let out = canvas.toDataURL(PREFERRED_MIME, quality);
    if (!out.startsWith('data:image/webp;base64,') && !out.startsWith('data:image/jpeg;base64,')) {
      out = canvas.toDataURL('image/jpeg', quality);
    }
    return out;
  };

  let quality = initialQuality;
  let dataUrl = encode(width, height, quality);

  // Preserve HD resolution first by gently adjusting quality, only shrinking dimensions if needed
  let attempts = 0;
  while (dataUrl.length > maxChars && attempts < 10) {
    attempts += 1;
    if (quality > minQuality) {
      quality = Number(Math.max(minQuality, quality - 0.08).toFixed(2));
    } else {
      targetScale *= 0.85;
      width = Math.max(160, Math.round(srcWidth * targetScale));
      height = Math.max(160, Math.round(srcHeight * targetScale));
      quality = Math.min(initialQuality, minQuality + 0.14);
    }
    dataUrl = encode(width, height, quality);
  }

  if (dataUrl.length > maxChars) {
    throw new Error('Ảnh có kích thước quá lớn sau khi nén. Vui lòng chọn ảnh khác.');
  }

  return { dataUrl, width, height };
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  return Math.max(1, Math.round((base64.length * 3) / 4));
}

function cleanDefaultTitle(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^/.]+$/, '');
  const normalized = withoutExt.replace(/[_-]+/g, ' ').trim();
  return normalized.slice(0, 120);
}

export async function processPhonePhoto(
  file: File,
  mode: PhotoQualityMode = 'hd'
): Promise<ProcessedImage> {
  if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(file.name)) {
    throw new Error(`Tệp "${file.name}" không phải là ảnh hợp lệ.`);
  }

  const preset = QUALITY_PRESETS[mode];
  const loaded = await loadImageSource(file);
  try {
    const main = renderToDataUrl(
      loaded.source,
      loaded.width,
      loaded.height,
      preset.maxDim,
      preset.maxChars,
      preset.initialQuality,
      preset.minQuality
    );
    const thumb = renderToDataUrl(
      loaded.source,
      loaded.width,
      loaded.height,
      MAX_THUMB_DIM,
      MAX_THUMB_CHARS,
      0.7,
      0.48
    );

    const safeFileName = (file.name || 'anh-chup.jpg').trim().slice(0, 180) || 'anh-chup.jpg';
    const takenAt = Number.isFinite(file.lastModified) && file.lastModified > 0
      ? Math.floor(file.lastModified)
      : Date.now();

    return {
      localId: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
      imageData: main.dataUrl,
      thumbData: thumb.dataUrl,
      width: Math.min(10000, Math.max(1, main.width)),
      height: Math.min(10000, Math.max(1, main.height)),
      originalSize: Math.min(104_857_600, Math.max(0, Math.floor(file.size || 0))),
      compressedSize: estimateBase64Bytes(main.dataUrl),
      fileName: safeFileName,
      takenAt,
      title: cleanDefaultTitle(safeFileName),
      caption: '',
    };
  } finally {
    loaded.cleanup();
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  if (gb < 1024) {
    const formatted = gb >= 10 ? gb.toFixed(0) : gb.toFixed(1);
    return `${formatted.replace(/\.0$/, '')} GB`;
  }
  const tb = gb / 1024;
  return `${tb.toFixed(tb >= 10 ? 0 : 1).replace(/\.0$/, '')} TB`;
}

export function formatDateGroup(timestampMs: number): string {
  const date = new Date(timestampMs);
  const now = new Date();

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000);

  if (diffDays === 0) return 'Hôm nay';
  if (diffDays === 1) return 'Hôm qua';

  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('vi-VN', {
    weekday: diffDays < 7 && diffDays > 1 ? 'long' : undefined,
    day: 'numeric',
    month: 'long',
    year: sameYear ? undefined : 'numeric',
  });
}

export function formatFullDateTime(timestampMs: number): string {
  return new Date(timestampMs).toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function dataUrlToBlob(dataUrl: string): { blob: Blob; mime: string; ext: string } {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx >= 0 ? dataUrl.slice(0, commaIdx) : '';
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const mimeMatch = /data:(image\/[a-zA-Z0-9.+-]+);base64/i.exec(header);
  const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
  const ext = mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'jpg';

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { blob: new Blob([bytes], { type: mime }), mime, ext };
}

/**
 * Saves the stored HD photo directly back to the phone without re-compressing.
 * Uses native Web Share Sheet on iOS/mobile (enables 1-tap "Save Image" to Photos)
 * and falls back to lossless Blob download on desktop browsers.
 */
export async function saveBlobToDevice(
  blob: Blob,
  fileName: string,
  title?: string
): Promise<'shared' | 'downloaded'> {
  const mime = blob.type || 'image/jpeg';
  const ext = mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'jpg';
  const baseName = (title?.trim() || fileName.replace(/\.[^/.]+$/, '') || 'anh-chup-hd')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .slice(0, 80);
  const downloadName = `${baseName}.${ext}`;

  const isMobile =
    typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

  if (isMobile && typeof File !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], downloadName, { type: mime });
      if (!navigator.canShare || navigator.canShare({ files: [file] })) {
        await navigator.share({
          files: [file],
          title: title?.trim() || 'Ảnh HD từ Kho Ảnh',
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'shared';
      }
    }
  }

  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = downloadName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 10_000);
  return 'downloaded';
}

export async function triggerPhotoDownload(
  imageData: string,
  fileName: string,
  title?: string
): Promise<'shared' | 'downloaded'> {
  const { blob } = dataUrlToBlob(imageData);
  return saveBlobToDevice(blob, fileName, title);
}
