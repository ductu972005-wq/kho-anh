import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Download,
  FlipHorizontal,
  Loader2,
  Plus,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import type { PhotoDoc } from '../types';
import { saveBlobToDevice } from '../utils/imageProcessor';

interface PhotoEditorModalProps {
  photo: PhotoDoc;
  imageUrl: string;
  onSaveEdited: (blob: Blob, meta: { width: number; height: number; title: string }) => Promise<void>;
  onClose: () => void;
}

type EditorTab = 'crop' | 'filter' | 'text';
type AspectKey = 'free' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16';

interface CropRect {
  x: number; // 0..1 normalized
  y: number; // 0..1 normalized
  w: number; // 0..1 normalized
  h: number; // 0..1 normalized
}

interface TextLayer {
  id: string;
  text: string;
  x: number; // 0..1 normalized inside crop area
  y: number; // 0..1 normalized inside crop area
  color: string;
  bgStyle: 'none' | 'dark' | 'light';
  fontSize: number; // relative 18..72
  bold: boolean;
}

const FILTER_PRESETS = [
  { id: 'original', label: 'Gốc', brightness: 100, contrast: 100, saturate: 100, sepia: 0, grayscale: 0, hueRotate: 0 },
  { id: 'vivid', label: 'Tươi sáng', brightness: 108, contrast: 114, saturate: 132, sepia: 0, grayscale: 0, hueRotate: 0 },
  { id: 'warm', label: 'Ấm áp', brightness: 104, contrast: 106, saturate: 115, sepia: 28, grayscale: 0, hueRotate: 0 },
  { id: 'vintage', label: 'Phim cũ', brightness: 98, contrast: 112, saturate: 80, sepia: 45, grayscale: 0, hueRotate: 0 },
  { id: 'bw', label: 'Trắng đen', brightness: 105, contrast: 125, saturate: 0, sepia: 0, grayscale: 100, hueRotate: 0 },
  { id: 'dramatic', label: 'Tương phản', brightness: 95, contrast: 138, saturate: 118, sepia: 0, grayscale: 0, hueRotate: 0 },
  { id: 'cool', label: 'Mát mẻ', brightness: 104, contrast: 108, saturate: 105, sepia: 0, grayscale: 0, hueRotate: -14 },
] as const;

interface ColorFilterParams {
  brightness: number;
  contrast: number;
  saturate: number;
  sepia: number;
  grayscale: number;
  hueRotate: number;
}

/**
 * Pixel-level W3C Filter Effects implementation (brightness, contrast, saturate,
 * sepia, grayscale, hue-rotate) so iOS Safari — which silently ignores ctx.filter —
 * produces the exact same exported JPEG as the live CSS-filtered preview.
 */
function applyColorFiltersToCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  params: ColorFilterParams
): void {
  const { brightness, contrast, saturate, sepia, grayscale, hueRotate } = params;
  const isIdentity =
    brightness === 100 &&
    contrast === 100 &&
    saturate === 100 &&
    sepia === 0 &&
    grayscale === 0 &&
    hueRotate === 0;
  if (isIdentity) return;

  const imgData = ctx.getImageData(0, 0, width, height);
  const d = imgData.data;

  const bFactor = brightness / 100;
  const cFactor = contrast / 100;
  const sFactor = saturate / 100;
  const pFactor = sepia / 100;
  const gFactor = grayscale / 100;
  const hasHue = hueRotate !== 0;

  // Precompute W3C saturate matrix
  const sr0 = 0.213 + 0.787 * sFactor;
  const sr1 = 0.715 - 0.715 * sFactor;
  const sr2 = 0.072 - 0.072 * sFactor;
  const sg0 = 0.213 - 0.213 * sFactor;
  const sg1 = 0.715 + 0.285 * sFactor;
  const sg2 = 0.072 - 0.072 * sFactor;
  const sb0 = 0.213 - 0.213 * sFactor;
  const sb1 = 0.715 - 0.715 * sFactor;
  const sb2 = 0.072 + 0.928 * sFactor;

  // Precompute W3C sepia matrix
  const ip = 1 - pFactor;
  const pr0 = 0.393 + 0.607 * ip;
  const pr1 = 0.769 - 0.769 * ip;
  const pr2 = 0.189 - 0.189 * ip;
  const pg0 = 0.349 - 0.349 * ip;
  const pg1 = 0.686 + 0.314 * ip;
  const pg2 = 0.168 - 0.168 * ip;
  const pb0 = 0.272 - 0.272 * ip;
  const pb1 = 0.534 - 0.534 * ip;
  const pb2 = 0.131 + 0.869 * ip;

  // Precompute W3C grayscale matrix
  const ig = 1 - gFactor;
  const gr0 = 0.2126 + 0.7874 * ig;
  const gr1 = 0.7152 - 0.7152 * ig;
  const gr2 = 0.0722 - 0.0722 * ig;
  const gg0 = 0.2126 - 0.2126 * ig;
  const gg1 = 0.7152 + 0.2848 * ig;
  const gg2 = 0.0722 - 0.0722 * ig;
  const gb0 = 0.2126 - 0.2126 * ig;
  const gb1 = 0.7152 - 0.7152 * ig;
  const gb2 = 0.0722 + 0.9278 * ig;

  // Precompute W3C hue-rotate matrix
  const rad = (hueRotate * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hr0 = 0.213 + cos * 0.787 - sin * 0.213;
  const hr1 = 0.715 - cos * 0.715 - sin * 0.715;
  const hr2 = 0.072 - cos * 0.072 + sin * 0.928;
  const hg0 = 0.213 - cos * 0.213 + sin * 0.143;
  const hg1 = 0.715 + cos * 0.285 + sin * 0.14;
  const hg2 = 0.072 - cos * 0.072 - sin * 0.283;
  const hb0 = 0.213 - cos * 0.213 - sin * 0.787;
  const hb1 = 0.715 - cos * 0.715 + sin * 0.715;
  const hb2 = 0.072 + cos * 0.928 + sin * 0.072;

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (brightness !== 100) {
      r *= bFactor;
      g *= bFactor;
      b *= bFactor;
    }

    if (contrast !== 100) {
      r = (r - 127.5) * cFactor + 127.5;
      g = (g - 127.5) * cFactor + 127.5;
      b = (b - 127.5) * cFactor + 127.5;
    }

    if (saturate !== 100) {
      const nr = sr0 * r + sr1 * g + sr2 * b;
      const ng = sg0 * r + sg1 * g + sg2 * b;
      const nb = sb0 * r + sb1 * g + sb2 * b;
      r = nr;
      g = ng;
      b = nb;
    }

    if (sepia !== 0) {
      const nr = pr0 * r + pr1 * g + pr2 * b;
      const ng = pg0 * r + pg1 * g + pg2 * b;
      const nb = pb0 * r + pb1 * g + pb2 * b;
      r = nr;
      g = ng;
      b = nb;
    }

    if (grayscale !== 0) {
      const nr = gr0 * r + gr1 * g + gr2 * b;
      const ng = gg0 * r + gg1 * g + gg2 * b;
      const nb = gb0 * r + gb1 * g + gb2 * b;
      r = nr;
      g = ng;
      b = nb;
    }

    if (hasHue) {
      const nr = hr0 * r + hr1 * g + hr2 * b;
      const ng = hg0 * r + hg1 * g + hg2 * b;
      const nb = hb0 * r + hb1 * g + hb2 * b;
      r = nr;
      g = ng;
      b = nb;
    }

    d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
    d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
    d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
  }

  ctx.putImageData(imgData, 0, 0);
}

const TEXT_COLORS = [
  '#FFFFFF',
  '#141413',
  '#FACC15',
  '#FF6B4A',
  '#38BDF8',
  '#F472B6',
  '#4ADE80',
] as const;

const ASPECT_OPTIONS: { key: AspectKey; label: string; ratio: number | null }[] = [
  { key: 'free', label: 'Tự do', ratio: null },
  { key: '1:1', label: '1:1', ratio: 1 },
  { key: '4:3', label: '4:3', ratio: 4 / 3 },
  { key: '3:4', label: '3:4', ratio: 3 / 4 },
  { key: '16:9', label: '16:9', ratio: 16 / 9 },
  { key: '9:16', label: '9:16', ratio: 9 / 16 },
];

export function PhotoEditorModal({
  photo,
  imageUrl,
  onSaveEdited,
  onClose,
}: PhotoEditorModalProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>('crop');
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);

  // Transform & crop
  const [rotation, setRotation] = useState(0); // 0, 90, 180, 270
  const [flipH, setFlipH] = useState(false);
  const [aspectKey, setAspectKey] = useState<AspectKey>('free');
  const [crop, setCrop] = useState<CropRect>({ x: 0, y: 0, w: 1, h: 1 });

  // Filters
  const [filterId, setFilterId] = useState<string>('original');
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [saturate, setSaturate] = useState(100);
  const [sepia, setSepia] = useState(0);
  const [grayscale, setGrayscale] = useState(0);
  const [hueRotate, setHueRotate] = useState(0);

  // Text layers
  const [texts, setTexts] = useState<TextLayer[]>([]);
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const previewWrapRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    kind: 'move-crop' | 'resize-nw' | 'resize-ne' | 'resize-sw' | 'resize-se' | 'move-text';
    startX: number;
    startY: number;
    initialCrop: CropRect;
    textId?: string;
    initialTextPos?: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setImgEl(img);
    img.src = imageUrl;
  }, [imageUrl]);

  const orientedDims = (() => {
    if (!imgEl) return { w: 1, h: 1 };
    const swapped = rotation % 180 !== 0;
    return {
      w: swapped ? imgEl.naturalHeight : imgEl.naturalWidth,
      h: swapped ? imgEl.naturalWidth : imgEl.naturalHeight,
    };
  })();

  const applyAspectRatio = useCallback(
    (key: AspectKey) => {
      setAspectKey(key);
      const opt = ASPECT_OPTIONS.find((o) => o.key === key);
      if (!opt || opt.ratio === null) return;

      const imgRatio = orientedDims.w / Math.max(1, orientedDims.h);
      const target = opt.ratio;
      let w = 1;
      let h = 1;
      if (target > imgRatio) {
        w = 0.92;
        h = (w * imgRatio) / target;
      } else {
        h = 0.92;
        w = (h * target) / imgRatio;
      }
      w = Math.min(1, Math.max(0.15, w));
      h = Math.min(1, Math.max(0.15, h));
      setCrop({
        x: (1 - w) / 2,
        y: (1 - h) / 2,
        w,
        h,
      });
    },
    [orientedDims.h, orientedDims.w]
  );

  const handleResetAll = () => {
    setRotation(0);
    setFlipH(false);
    setAspectKey('free');
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    setFilterId('original');
    setBrightness(100);
    setContrast(100);
    setSaturate(100);
    setSepia(0);
    setGrayscale(0);
    setHueRotate(0);
    setTexts([]);
    setSelectedTextId(null);
  };

  const applyPreset = (preset: (typeof FILTER_PRESETS)[number]) => {
    setFilterId(preset.id);
    setBrightness(preset.brightness);
    setContrast(preset.contrast);
    setSaturate(preset.saturate);
    setSepia(preset.sepia);
    setGrayscale(preset.grayscale);
    setHueRotate(preset.hueRotate);
  };

  const handleAddText = () => {
    const newLayer: TextLayer = {
      id: `txt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      text: 'Kỷ niệm đẹp',
      x: 0.5,
      y: 0.82,
      color: '#FFFFFF',
      bgStyle: 'dark',
      fontSize: 34,
      bold: true,
    };
    setTexts((prev) => [...prev, newLayer]);
    setSelectedTextId(newLayer.id);
    setActiveTab('text');
  };

  const updateSelectedText = (patch: Partial<TextLayer>) => {
    if (!selectedTextId) return;
    setTexts((prev) =>
      prev.map((t) => (t.id === selectedTextId ? { ...t, ...patch } : t))
    );
  };

  const selectedText = texts.find((t) => t.id === selectedTextId) || null;

  // Pointer drag handlers for interactive crop box & draggable text
  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragStateRef.current;
    const wrap = previewWrapRef.current;
    if (!drag || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const dx = (e.clientX - drag.startX) / rect.width;
    const dy = (e.clientY - drag.startY) / rect.height;

    if (drag.kind === 'move-text' && drag.textId && drag.initialTextPos) {
      const nx = Math.min(0.95, Math.max(0.05, drag.initialTextPos.x + dx));
      const ny = Math.min(0.95, Math.max(0.05, drag.initialTextPos.y + dy));
      setTexts((prev) =>
        prev.map((t) => (t.id === drag.textId ? { ...t, x: nx, y: ny } : t))
      );
      return;
    }

    const c = drag.initialCrop;
    const minSize = 0.15;

    if (drag.kind === 'move-crop') {
      const nx = Math.min(1 - c.w, Math.max(0, c.x + dx));
      const ny = Math.min(1 - c.h, Math.max(0, c.y + dy));
      setCrop({ ...c, x: nx, y: ny });
      return;
    }

    let x = c.x;
    let y = c.y;
    let w = c.w;
    let h = c.h;

    if (drag.kind === 'resize-se') {
      w = Math.min(1 - c.x, Math.max(minSize, c.w + dx));
      h = Math.min(1 - c.y, Math.max(minSize, c.h + dy));
    } else if (drag.kind === 'resize-nw') {
      const nx = Math.min(c.x + c.w - minSize, Math.max(0, c.x + dx));
      const ny = Math.min(c.y + c.h - minSize, Math.max(0, c.y + dy));
      w = c.x + c.w - nx;
      h = c.y + c.h - ny;
      x = nx;
      y = ny;
    } else if (drag.kind === 'resize-ne') {
      const ny = Math.min(c.y + c.h - minSize, Math.max(0, c.y + dy));
      w = Math.min(1 - c.x, Math.max(minSize, c.w + dx));
      h = c.y + c.h - ny;
      y = ny;
    } else if (drag.kind === 'resize-sw') {
      const nx = Math.min(c.x + c.w - minSize, Math.max(0, c.x + dx));
      w = c.x + c.w - nx;
      h = Math.min(1 - c.y, Math.max(minSize, c.h + dy));
      x = nx;
    }

    setAspectKey('free');
    setCrop({ x, y, w, h });
  };

  const handlePointerUp = () => {
    dragStateRef.current = null;
  };

  const cssFilter = `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturate}%) sepia(${sepia}%) grayscale(${grayscale}%) hue-rotate(${hueRotate}deg)`;

  const renderFinalBlob = async (): Promise<{ blob: Blob; width: number; height: number }> => {
    if (!imgEl) throw new Error('Ảnh chưa tải xong.');

    // Step 1: Render rotated & flipped full image onto an intermediate canvas
    const ow = orientedDims.w;
    const oh = orientedDims.h;
    const orientedCanvas = document.createElement('canvas');
    orientedCanvas.width = ow;
    orientedCanvas.height = oh;
    const octx = orientedCanvas.getContext('2d');
    if (!octx) throw new Error('Không khởi tạo được bộ xử lý ảnh.');

    octx.translate(ow / 2, oh / 2);
    octx.rotate((rotation * Math.PI) / 180);
    if (flipH) octx.scale(-1, 1);
    octx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);

    // Step 2: Crop & cap longest edge to 2048px Full HD
    const sx = Math.round(crop.x * ow);
    const sy = Math.round(crop.y * oh);
    const sw = Math.max(1, Math.round(crop.w * ow));
    const sh = Math.max(1, Math.round(crop.h * oh));

    const maxDim = 2048;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const outW = Math.max(1, Math.round(sw * scale));
    const outH = Math.max(1, Math.round(sh * scale));

    const outCanvas = document.createElement('canvas');
    outCanvas.width = outW;
    outCanvas.height = outH;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Không tạo được khung ảnh đầu ra.');

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, outW, outH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(orientedCanvas, sx, sy, sw, sh, 0, 0, outW, outH);

    // Step 2.5: Apply pixel-level brightness/contrast/color/sepia/grayscale/hue filters
    // Works reliably on ALL iOS Safari versions where ctx.filter is silently ignored!
    applyColorFiltersToCanvas(ctx, outW, outH, {
      brightness,
      contrast,
      saturate,
      sepia,
      grayscale,
      hueRotate,
    });

    // Step 3: Draw text layers scaled proportionally to output resolution (unfiltered crisp text)
    const baseUnit = Math.min(outW, outH) / 600;
    for (const layer of texts) {
      const content = layer.text.trim();
      if (!content) continue;

      // Convert layer coords (relative to whole preview) into cropped canvas coords
      const relX = (layer.x - crop.x) / Math.max(0.01, crop.w);
      const relY = (layer.y - crop.y) / Math.max(0.01, crop.h);
      const px = relX * outW;
      const py = relY * outH;
      const fontPx = Math.max(18, Math.round(layer.fontSize * baseUnit));

      ctx.save();
      ctx.font = `${layer.bold ? '700' : '500'} ${fontPx}px "Be Vietnam Pro", -apple-system, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      const lines = content.split('\n');
      const lineHeight = fontPx * 1.28;
      const maxLineW = Math.max(...lines.map((l) => ctx.measureText(l).width));
      const boxW = maxLineW + fontPx * 0.9;
      const boxH = lines.length * lineHeight + fontPx * 0.45;

      if (layer.bgStyle !== 'none') {
        const rx = px - boxW / 2;
        const ry = py - boxH / 2;
        const r = Math.min(18 * baseUnit, boxH / 3);
        ctx.fillStyle =
          layer.bgStyle === 'dark' ? 'rgba(15, 15, 14, 0.72)' : 'rgba(255, 255, 255, 0.88)';
        ctx.beginPath();
        ctx.roundRect(rx, ry, boxW, boxH, r);
        ctx.fill();
      } else {
        ctx.shadowColor = 'rgba(0,0,0,0.65)';
        ctx.shadowBlur = Math.max(4, fontPx * 0.16);
        ctx.shadowOffsetY = Math.max(1, fontPx * 0.06);
      }

      ctx.fillStyle = layer.color;
      lines.forEach((line, idx) => {
        const ly = py - ((lines.length - 1) * lineHeight) / 2 + idx * lineHeight;
        ctx.fillText(line, px, ly);
      });
      ctx.restore();
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
      outCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Không xuất được tệp ảnh HD.'))),
        'image/jpeg',
        0.9
      );
    });

    return { blob, width: outW, height: outH };
  };

  const handleSaveToDrive = async () => {
    setIsSaving(true);
    try {
      const { blob, width, height } = await renderFinalBlob();
      const baseTitle = (photo.title || photo.fileName.replace(/\.[^/.]+$/, '') || 'Ảnh').slice(0, 72);
      await onSaveEdited(blob, {
        width,
        height,
        title: `${baseTitle} (đã sửa)`,
      });
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownloadOnly = async () => {
    setIsDownloading(true);
    try {
      const { blob } = await renderFinalBlob();
      await saveBlobToDevice(blob, photo.fileName, `${photo.title || 'anh'}-da-sua`);
    } finally {
      setIsDownloading(false);
    }
  };

  // Render preview canvas with rotation & flip only (color filters run via GPU-accelerated CSS filter
  // on the canvas element for silky 60fps feedback on iPhone Safari!)
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || !imgEl) return;
    const ow = orientedDims.w;
    const oh = orientedDims.h;
    const maxPrev = 1000;
    const s = Math.min(1, maxPrev / Math.max(ow, oh));
    canvas.width = Math.max(1, Math.round(ow * s));
    canvas.height = Math.max(1, Math.round(oh * s));
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    if (flipH) ctx.scale(-1, 1);
    ctx.drawImage(
      imgEl,
      (-imgEl.naturalWidth * s) / 2,
      (-imgEl.naturalHeight * s) / 2,
      imgEl.naturalWidth * s,
      imgEl.naturalHeight * s
    );
    ctx.restore();
  }, [imgEl, rotation, flipH, orientedDims.w, orientedDims.h]);

  return (
    <div
      className="fixed inset-0 z-[55] flex flex-col bg-[#0E0E0D] text-white select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Chỉnh sửa ảnh"
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3 sm:px-5 py-3 bg-[#141413]">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 hover:bg-white/20"
            aria-label="Hủy chỉnh sửa"
          >
            <X className="h-5 w-5" />
          </button>
          <span className="text-sm font-semibold">Chỉnh sửa ảnh</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={isSaving}
            onClick={handleResetAll}
            className="inline-flex items-center gap-1 rounded-xl bg-white/10 px-2.5 py-2 text-xs text-white/85 hover:bg-white/20"
            title="Đặt lại như gốc"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Đặt lại</span>
          </button>

          <button
            type="button"
            disabled={!imgEl || isSaving || isDownloading}
            onClick={() => void handleDownloadOnly()}
            className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40"
            title="Tải ảnh đã sửa về máy"
            aria-label="Tải ảnh đã sửa về máy"
          >
            {isDownloading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Download className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            disabled={!imgEl || isSaving}
            onClick={() => void handleSaveToDrive()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#D95D39] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-[#C24F2E] disabled:opacity-50"
          >
            {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            <span>{isSaving ? 'Đang lưu...' : 'Lưu lên Drive'}</span>
          </button>
        </div>
      </div>

      {/* Preview Stage */}
      <div className="relative flex flex-1 min-h-0 items-center justify-center overflow-hidden p-4 sm:p-6">
        {!imgEl ? (
          <div className="flex flex-col items-center gap-2 text-white/70">
            <Loader2 className="h-7 w-7 animate-spin" />
            <span className="text-xs">Đang tải ảnh để chỉnh sửa...</span>
          </div>
        ) : (
          <div
            ref={previewWrapRef}
            className="relative inline-flex max-h-full max-w-full touch-none"
          >
            <canvas
              ref={previewCanvasRef}
              style={{ filter: cssFilter, WebkitFilter: cssFilter }}
              className="block max-h-[52dvh] sm:max-h-[58dvh] max-w-full rounded-lg object-contain"
            />

            {/* Interactive Crop Frame */}
            <div
              onPointerDown={(e) => {
                if (activeTab !== 'crop') return;
                e.stopPropagation();
                (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                dragStateRef.current = {
                  kind: 'move-crop',
                  startX: e.clientX,
                  startY: e.clientY,
                  initialCrop: crop,
                };
              }}
              className={`absolute border-2 ${
                activeTab === 'crop'
                  ? 'border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.58)] cursor-move'
                  : 'border-white/40 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)] pointer-events-none'
              }`}
              style={{
                left: `${crop.x * 100}%`,
                top: `${crop.y * 100}%`,
                width: `${crop.w * 100}%`,
                height: `${crop.h * 100}%`,
              }}
            >
              {/* Rule-of-thirds gridlines in crop mode */}
              {activeTab === 'crop' && (
                <>
                  <div className="pointer-events-none absolute inset-x-0 top-1/3 border-t border-white/30" />
                  <div className="pointer-events-none absolute inset-x-0 top-2/3 border-t border-white/30" />
                  <div className="pointer-events-none absolute inset-y-0 left-1/3 border-l border-white/30" />
                  <div className="pointer-events-none absolute inset-y-0 left-2/3 border-l border-white/30" />

                  {/* 4 Touch-friendly Corner Resize Handles */}
                  {(
                    [
                      ['resize-nw', '-left-2.5 -top-2.5 cursor-nwse-resize'],
                      ['resize-ne', '-right-2.5 -top-2.5 cursor-nesw-resize'],
                      ['resize-sw', '-left-2.5 -bottom-2.5 cursor-nesw-resize'],
                      ['resize-se', '-right-2.5 -bottom-2.5 cursor-nwse-resize'],
                    ] as const
                  ).map(([kind, pos]) => (
                    <div
                      key={kind}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                        dragStateRef.current = {
                          kind,
                          startX: e.clientX,
                          startY: e.clientY,
                          initialCrop: crop,
                        };
                      }}
                      className={`absolute ${pos} h-6 w-6 rounded-full border-2 border-[#141413] bg-white shadow`}
                    />
                  ))}
                </>
              )}
            </div>

            {/* Draggable Text Layers */}
            {texts.map((layer) => {
              const isSelected = layer.id === selectedTextId;
              return (
                <div
                  key={layer.id}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedTextId(layer.id);
                    setActiveTab('text');
                    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                    dragStateRef.current = {
                      kind: 'move-text',
                      startX: e.clientX,
                      startY: e.clientY,
                      initialCrop: crop,
                      textId: layer.id,
                      initialTextPos: { x: layer.x, y: layer.y },
                    };
                  }}
                  style={{
                    left: `${layer.x * 100}%`,
                    top: `${layer.y * 100}%`,
                    color: layer.color,
                    fontSize: `${Math.max(13, Math.round(layer.fontSize * 0.55))}px`,
                    fontWeight: layer.bold ? 700 : 500,
                    backgroundColor:
                      layer.bgStyle === 'dark'
                        ? 'rgba(15, 15, 14, 0.72)'
                        : layer.bgStyle === 'light'
                        ? 'rgba(255, 255, 255, 0.88)'
                        : 'transparent',
                    textShadow:
                      layer.bgStyle === 'none' ? '0 2px 6px rgba(0,0,0,0.75)' : 'none',
                  }}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 cursor-grab active:cursor-grabbing whitespace-pre-wrap rounded-lg px-2.5 py-1 text-center leading-snug ${
                    isSelected ? 'ring-2 ring-[#FF7A55] ring-offset-1 ring-offset-black/40' : ''
                  }`}
                >
                  {layer.text || 'Nhập chữ...'}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Controls Panel */}
      <div className="border-t border-white/10 bg-[#171716] px-4 pt-3 pb-safe space-y-3">
        {/* Tool Controls Content */}
        {activeTab === 'crop' && (
          <div className="space-y-3 max-w-xl mx-auto">
            <div className="flex items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setRotation((r) => (r + 90) % 360);
                  setCrop({ x: 0, y: 0, w: 1, h: 1 });
                }}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-medium hover:bg-white/20"
              >
                <RotateCw className="h-4 w-4" />
                <span>Xoay 90°</span>
              </button>
              <button
                type="button"
                onClick={() => setFlipH((f) => !f)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium ${
                  flipH ? 'bg-white text-black' : 'bg-white/10 hover:bg-white/20'
                }`}
              >
                <FlipHorizontal className="h-4 w-4" />
                <span>Lật ngang</span>
              </button>
            </div>

            <div className="flex items-center justify-center gap-1.5 overflow-x-auto no-scrollbar">
              {ASPECT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => applyAspectRatio(opt.key)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                    aspectKey === opt.key
                      ? 'bg-white text-[#141413]'
                      : 'bg-white/10 text-white/80 hover:bg-white/20'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {activeTab === 'filter' && (
          <div className="space-y-3 max-w-xl mx-auto">
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {FILTER_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(preset)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                    filterId === preset.id
                      ? 'bg-[#D95D39] text-white'
                      : 'bg-white/10 text-white/80 hover:bg-white/20'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-2 text-[11px] text-white/80">
              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Độ sáng</span>
                  <span className="font-mono-tech text-white">{brightness}%</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={170}
                  step={1}
                  value={brightness}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    setFilterId('custom');
                    setBrightness(Number(e.target.value));
                  }}
                  className="h-7 w-full cursor-pointer touch-pan-x accent-[#D95D39]"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Tương phản</span>
                  <span className="font-mono-tech text-white">{contrast}%</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={180}
                  step={1}
                  value={contrast}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    setFilterId('custom');
                    setContrast(Number(e.target.value));
                  }}
                  className="h-7 w-full cursor-pointer touch-pan-x accent-[#D95D39]"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Màu sắc</span>
                  <span className="font-mono-tech text-white">{saturate}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={200}
                  step={1}
                  value={saturate}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setFilterId('custom');
                    setSaturate(val);
                    if (val > 0 && grayscale > 0) setGrayscale(0);
                  }}
                  className="h-7 w-full cursor-pointer touch-pan-x accent-[#D95D39]"
                />
              </label>

              <label className="space-y-0.5">
                <div className="flex justify-between">
                  <span>Độ ấm</span>
                  <span className="font-mono-tech text-white">{sepia}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={85}
                  step={1}
                  value={sepia}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    setFilterId('custom');
                    setSepia(Number(e.target.value));
                  }}
                  className="h-7 w-full cursor-pointer touch-pan-x accent-[#D95D39]"
                />
              </label>
            </div>
          </div>
        )}

        {activeTab === 'text' && (
          <div className="space-y-2.5 max-w-xl mx-auto">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleAddText}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-[#D95D39] px-3 py-2 text-xs font-semibold text-white hover:bg-[#C24F2E]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Thêm chữ</span>
              </button>

              {selectedText ? (
                <>
                  <input
                    type="text"
                    maxLength={80}
                    value={selectedText.text}
                    onChange={(e) => updateSelectedText({ text: e.target.value })}
                    placeholder="Nhập chữ muốn chèn lên ảnh..."
                    className="flex-1 min-w-0 rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs sm:text-sm text-white placeholder:text-white/40 focus:border-white/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      setTexts((prev) => prev.filter((t) => t.id !== selectedText.id));
                      setSelectedTextId(null);
                    }}
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-red-500/20 text-red-300 hover:bg-red-600 hover:text-white"
                    aria-label="Xóa dòng chữ"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </>
              ) : (
                <p className="text-xs text-white/60">
                  Bấm <strong>Thêm chữ</strong> rồi kéo trực tiếp chữ đến vị trí bất kỳ trên ảnh.
                </p>
              )}
            </div>

            {selectedText && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  {TEXT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => updateSelectedText({ color: c })}
                      style={{ backgroundColor: c }}
                      className={`h-6 w-6 rounded-full border border-white/30 ${
                        selectedText.color === c ? 'ring-2 ring-[#FF7A55] ring-offset-1 ring-offset-[#171716]' : ''
                      }`}
                      aria-label={`Chọn màu ${c}`}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-1.5 text-[11px]">
                  {(
                    [
                      ['none', 'Không nền'],
                      ['dark', 'Nền tối'],
                      ['light', 'Nền sáng'],
                    ] as const
                  ).map(([bg, label]) => (
                    <button
                      key={bg}
                      type="button"
                      onClick={() => updateSelectedText({ bgStyle: bg })}
                      className={`rounded-lg px-2 py-1 font-medium ${
                        selectedText.bgStyle === bg
                          ? 'bg-white text-black'
                          : 'bg-white/10 text-white/80'
                      }`}
                    >
                      {label}
                    </button>
                  ))}

                  <input
                    type="range"
                    min={18}
                    max={68}
                    value={selectedText.fontSize}
                    onChange={(e) => updateSelectedText({ fontSize: Number(e.target.value) })}
                    className="w-20 accent-[#D95D39]"
                    aria-label="Cỡ chữ"
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Bottom Mode Switcher Tabs */}
        <div className="mx-auto flex max-w-sm items-center justify-around border-t border-white/10 pt-2">
          {(
            [
              ['crop', 'Cắt & Xoay', Crop],
              ['filter', 'Màu & Lọc', SlidersHorizontal],
              ['text', 'Thêm chữ', Type],
            ] as const
          ).map(([tab, label, Icon]) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setActiveTab(tab);
                if (tab === 'text' && texts.length === 0) {
                  handleAddText();
                }
              }}
              className={`flex flex-1 flex-col items-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition-colors ${
                activeTab === tab ? 'text-[#FF7A55]' : 'text-white/60 hover:text-white'
              }`}
            >
              <Icon className="h-4.5 w-4.5" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
