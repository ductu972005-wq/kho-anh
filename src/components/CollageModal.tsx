import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  LayoutGrid,
  Loader2,
  Shuffle,
  Type,
  X,
} from 'lucide-react';
import type { PhotoDoc } from '../types';
import { saveBlobToDevice } from '../utils/imageProcessor';

interface CollageModalProps {
  photos: PhotoDoc[];
  initialSelectedIds: string[];
  photoUrls: Record<string, string>;
  onRequestLoadImage: (photoId: string) => Promise<string | null>;
  onSaveCollage: (blob: Blob, meta: { width: number; height: number; title: string }) => Promise<void>;
  onClose: () => void;
}

type LayoutKind = 'grid' | 'horizontal' | 'vertical' | 'hero-left' | 'hero-top';
type FrameAspect = '1:1' | '4:5' | '3:4' | '16:9' | '9:16';

const FRAME_ASPECTS: { key: FrameAspect; label: string; w: number; h: number }[] = [
  { key: '1:1', label: '1:1 Vuông', w: 1600, h: 1600 },
  { key: '4:5', label: '4:5 Dọc', w: 1440, h: 1800 },
  { key: '3:4', label: '3:4 Chân dung', w: 1440, h: 1920 },
  { key: '16:9', label: '16:9 Ngang', w: 1920, h: 1080 },
  { key: '9:16', label: '9:16 Story', w: 1080, h: 1920 },
];

const BG_SWATCHES = ['#FFFFFF', '#F8F7F4', '#141413', '#FDE8DF', '#E0F2FE', '#FCE7F3'] as const;

interface CellRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function computeCells(
  count: number,
  layout: LayoutKind,
  W: number,
  H: number,
  gap: number
): CellRect[] {
  const pad = gap;
  const innerW = W - pad * 2;
  const innerH = H - pad * 2;
  if (count <= 0) return [];
  if (count === 1) return [{ x: pad, y: pad, w: innerW, h: innerH }];

  if (layout === 'horizontal') {
    const cw = (innerW - gap * (count - 1)) / count;
    return Array.from({ length: count }, (_, i) => ({
      x: pad + i * (cw + gap),
      y: pad,
      w: cw,
      h: innerH,
    }));
  }

  if (layout === 'vertical') {
    const ch = (innerH - gap * (count - 1)) / count;
    return Array.from({ length: count }, (_, i) => ({
      x: pad,
      y: pad + i * (ch + gap),
      w: innerW,
      h: ch,
    }));
  }

  if (layout === 'hero-left' && count >= 3) {
    const leftW = innerW * 0.56 - gap / 2;
    const rightW = innerW - leftW - gap;
    const rightCount = count - 1;
    const rh = (innerH - gap * (rightCount - 1)) / rightCount;
    const cells: CellRect[] = [{ x: pad, y: pad, w: leftW, h: innerH }];
    for (let i = 0; i < rightCount; i += 1) {
      cells.push({
        x: pad + leftW + gap,
        y: pad + i * (rh + gap),
        w: rightW,
        h: rh,
      });
    }
    return cells;
  }

  if (layout === 'hero-top' && count >= 3) {
    const topH = innerH * 0.58 - gap / 2;
    const botH = innerH - topH - gap;
    const botCount = count - 1;
    const bw = (innerW - gap * (botCount - 1)) / botCount;
    const cells: CellRect[] = [{ x: pad, y: pad, w: innerW, h: topH }];
    for (let i = 0; i < botCount; i += 1) {
      cells.push({
        x: pad + i * (bw + gap),
        y: pad + topH + gap,
        w: bw,
        h: botH,
      });
    }
    return cells;
  }

  // Balanced grid layout
  const cols = count === 2 ? 2 : count <= 4 ? 2 : 3;
  const rows = Math.ceil(count / cols);
  const ch = (innerH - gap * (rows - 1)) / rows;
  const cells: CellRect[] = [];
  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    const remaining = count - idx;
    const colsInRow = r === rows - 1 ? remaining : cols;
    const cw = (innerW - gap * (colsInRow - 1)) / colsInRow;
    for (let c = 0; c < colsInRow; c += 1) {
      cells.push({
        x: pad + c * (cw + gap),
        y: pad + r * (ch + gap),
        w: cw,
        h: ch,
      });
      idx += 1;
    }
  }
  return cells;
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cell: CellRect,
  radius: number
) {
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(cell.x, cell.y, cell.w, cell.h, radius);
  ctx.clip();

  const imgRatio = img.naturalWidth / Math.max(1, img.naturalHeight);
  const cellRatio = cell.w / Math.max(1, cell.h);
  let dw = cell.w;
  let dh = cell.h;
  let dx = cell.x;
  let dy = cell.y;

  if (imgRatio > cellRatio) {
    dw = cell.h * imgRatio;
    dx = cell.x - (dw - cell.w) / 2;
  } else {
    dh = cell.w / imgRatio;
    dy = cell.y - (dh - cell.h) / 2;
  }

  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

export function CollageModal({
  photos,
  initialSelectedIds,
  photoUrls,
  onRequestLoadImage,
  onSaveCollage,
  onClose,
}: CollageModalProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    if (initialSelectedIds.length >= 2) return initialSelectedIds.slice(0, 6);
    return photos.slice(0, Math.min(4, photos.length)).map((p) => p.id);
  });
  const [step, setStep] = useState<'pick' | 'compose'>(
    initialSelectedIds.length >= 2 ? 'compose' : 'pick'
  );

  const [layout, setLayout] = useState<LayoutKind>('grid');
  const [aspect, setAspect] = useState<FrameAspect>('1:1');
  const [gap, setGap] = useState(18);
  const [radius, setRadius] = useState(16);
  const [bgColor, setBgColor] = useState<string>('#FFFFFF');
  const [overlayText, setOverlayText] = useState('');
  const [textPos, setTextPos] = useState<'top' | 'center' | 'bottom'>('bottom');
  const [loadedImgs, setLoadedImgs] = useState<Record<string, HTMLImageElement>>({});
  const [loadingImgs, setLoadingImgs] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Ensure selected images are downloaded and decoded into HTMLImageElement
  useEffect(() => {
    if (step !== 'compose' || selectedIds.length === 0) return;
    let cancelled = false;
    setLoadingImgs(true);

    void (async () => {
      const nextMap: Record<string, HTMLImageElement> = { ...loadedImgs };
      await Promise.all(
        selectedIds.map(async (id) => {
          if (nextMap[id]) return;
          const url = photoUrls[id] || (await onRequestLoadImage(id));
          if (!url || cancelled) return;
          await new Promise<void>((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
              nextMap[id] = img;
              resolve();
            };
            img.onerror = () => resolve();
            img.src = url;
          });
        })
      );
      if (!cancelled) {
        setLoadedImgs(nextMap);
        setLoadingImgs(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [step, selectedIds, photoUrls, onRequestLoadImage]);

  const aspectDims = useMemo(
    () => FRAME_ASPECTS.find((f) => f.key === aspect) || FRAME_ASPECTS[0],
    [aspect]
  );

  const renderCollageToCanvas = useCallback(
    (canvas: HTMLCanvasElement, targetW: number, targetH: number) => {
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.fillStyle = bgColor;
      ctx.fillRect(0, 0, targetW, targetH);

      const scaleFactor = targetW / 1600;
      const scaledGap = Math.round(gap * scaleFactor);
      const scaledRadius = Math.round(radius * scaleFactor);

      const activeImgs = selectedIds
        .map((id) => loadedImgs[id])
        .filter((img): img is HTMLImageElement => Boolean(img));

      const cells = computeCells(activeImgs.length, layout, targetW, targetH, scaledGap);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      activeImgs.forEach((img, idx) => {
        const cell = cells[idx];
        if (cell) drawCoverImage(ctx, img, cell, scaledRadius);
      });

      const trimmed = overlayText.trim();
      if (trimmed) {
        const fontPx = Math.max(24, Math.round(54 * scaleFactor));
        ctx.save();
        ctx.font = `700 ${fontPx}px "Be Vietnam Pro", -apple-system, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        const metrics = ctx.measureText(trimmed);
        const boxW = Math.min(targetW * 0.9, metrics.width + fontPx * 1.1);
        const boxH = fontPx * 1.65;
        const cx = targetW / 2;
        const cy =
          textPos === 'top'
            ? targetH * 0.1
            : textPos === 'center'
            ? targetH * 0.5
            : targetH * 0.9;

        ctx.fillStyle = 'rgba(20, 20, 19, 0.78)';
        ctx.beginPath();
        ctx.roundRect(cx - boxW / 2, cy - boxH / 2, boxW, boxH, Math.round(18 * scaleFactor));
        ctx.fill();

        ctx.fillStyle = '#FFFFFF';
        ctx.fillText(trimmed, cx, cy, targetW * 0.84);
        ctx.restore();
      }
    },
    [bgColor, gap, radius, selectedIds, loadedImgs, layout, overlayText, textPos]
  );

  // Live preview render
  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || step !== 'compose') return;
    const previewScale = 0.5;
    renderCollageToCanvas(
      canvas,
      Math.round(aspectDims.w * previewScale),
      Math.round(aspectDims.h * previewScale)
    );
  }, [step, aspectDims, renderCollageToCanvas]);

  const exportFullHdBlob = async (): Promise<{ blob: Blob; width: number; height: number }> => {
    const out = document.createElement('canvas');
    renderCollageToCanvas(out, aspectDims.w, aspectDims.h);
    const blob = await new Promise<Blob>((resolve, reject) => {
      out.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Không xuất được ảnh ghép.'))),
        'image/jpeg',
        0.9
      );
    });
    return { blob, width: aspectDims.w, height: aspectDims.h };
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const { blob, width, height } = await exportFullHdBlob();
      const title = overlayText.trim()
        ? `Ảnh ghép - ${overlayText.trim().slice(0, 60)}`
        : `Ảnh ghép ${selectedIds.length} tấm`;
      await onSaveCollage(blob, { width, height, title });
      onClose();
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownload = async () => {
    setIsDownloading(true);
    try {
      const { blob } = await exportFullHdBlob();
      await saveBlobToDevice(blob, `anh-ghep-${Date.now()}.jpg`, overlayText || 'anh-ghep-hd');
    } finally {
      setIsDownloading(false);
    }
  };

  const togglePick = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 6) return prev;
      return [...prev, id];
    });
  };

  return (
    <div
      className="fixed inset-0 z-[55] flex flex-col bg-[#F8F7F4] text-[#141413]"
      role="dialog"
      aria-modal="true"
      aria-label="Ghép ảnh"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-2 border-b border-[#E8E5DF] bg-white px-4 py-3">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#575652] hover:bg-[#F1EFEA]"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
          <div>
            <h2 className="text-base font-bold leading-tight">Ghép ảnh Full HD</h2>
            <p className="text-[11px] text-[#787670]">
              {step === 'pick'
                ? `Chọn từ 2 đến 6 ảnh (đã chọn ${selectedIds.length}/6)`
                : `${selectedIds.length} ảnh • ${aspectDims.w}×${aspectDims.h}`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {step === 'pick' ? (
            <button
              type="button"
              disabled={selectedIds.length < 2}
              onClick={() => setStep('compose')}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#D95D39] px-4 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-[#C24F2E] disabled:opacity-40"
            >
              <LayoutGrid className="h-4 w-4" />
              <span>Tiếp tục ({selectedIds.length})</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => setStep('pick')}
                className="rounded-xl border border-[#DDD9D0] bg-white px-3 py-2 text-xs font-medium text-[#4A4945] hover:bg-[#F1EFEA]"
              >
                Đổi ảnh
              </button>
              <button
                type="button"
                disabled={isSaving || isDownloading || loadingImgs}
                onClick={() => void handleDownload()}
                className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#DDD9D0] bg-white text-[#141413] hover:bg-[#F1EFEA] disabled:opacity-40"
                title="Tải ảnh ghép về máy"
              >
                {isDownloading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Download className="h-4 w-4" />
                )}
              </button>
              <button
                type="button"
                disabled={isSaving || loadingImgs}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#141413] px-3.5 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-[#2A2A28] disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Check className="h-4 w-4" />
                )}
                <span>{isSaving ? 'Đang lưu...' : 'Lưu Drive'}</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Step 1: Pick 2-6 photos */}
      {step === 'pick' ? (
        <div className="flex-1 overflow-y-auto p-4 pb-safe">
          {photos.length < 2 ? (
            <div className="mx-auto mt-16 max-w-sm rounded-3xl border border-dashed border-[#D8D4CA] bg-white p-8 text-center text-sm text-[#6B6A66]">
              Bạn cần có ít nhất <strong>2 ảnh</strong> trong kho để dùng tính năng ghép ảnh.
            </div>
          ) : (
            <div className="mx-auto max-w-4xl grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
              {photos.map((p) => {
                const orderIdx = selectedIds.indexOf(p.id);
                const isPicked = orderIdx >= 0;
                const url = photoUrls[p.id];
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => togglePick(p.id)}
                    className={`relative aspect-square overflow-hidden rounded-2xl bg-[#EAE7E0] transition-all ${
                      isPicked ? 'ring-3 ring-[#D95D39] ring-offset-2' : ''
                    }`}
                  >
                    {url ? (
                      <img
                        src={url}
                        alt={p.title || p.fileName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-[#787670] p-2 truncate">
                        {p.title || p.fileName}
                      </div>
                    )}
                    <span
                      className={`absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                        isPicked
                          ? 'bg-[#D95D39] text-white'
                          : 'border-2 border-white bg-black/35 text-transparent'
                      }`}
                    >
                      {isPicked ? orderIdx + 1 : '0'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* Step 2: Compose Collage */
        <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
          {/* Live Canvas Stage */}
          <div className="flex flex-1 min-h-0 items-center justify-center bg-[#ECEAE4] p-4 overflow-hidden">
            {loadingImgs ? (
              <div className="flex flex-col items-center gap-2 text-[#575652]">
                <Loader2 className="h-7 w-7 animate-spin text-[#D95D39]" />
                <span className="text-xs">Đang nạp ảnh HD để ghép...</span>
              </div>
            ) : (
              <canvas
                ref={previewCanvasRef}
                className="max-h-full max-w-full rounded-xl shadow-xl object-contain"
              />
            )}
          </div>

          {/* Collage Settings Panel */}
          <div className="border-t lg:border-t-0 lg:border-l border-[#E8E5DF] bg-white p-4 pb-safe lg:w-96 overflow-y-auto space-y-4">
            {/* Layout presets */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#575652]">Bố cục ghép</span>
                <button
                  type="button"
                  onClick={() =>
                    setSelectedIds((prev) => {
                      if (prev.length < 2) return prev;
                      return [...prev.slice(1), prev[0]];
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#F4F2EC] px-2.5 py-1 text-[11px] font-medium text-[#141413] hover:bg-[#EAE7E0]"
                >
                  <Shuffle className="h-3 w-3" />
                  <span>Đổi vị trí ảnh</span>
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ['grid', 'Lưới đều'],
                    ['horizontal', 'Hàng ngang'],
                    ['vertical', 'Dọc liên tiếp'],
                    ...(selectedIds.length >= 3
                      ? ([
                          ['hero-left', '1 lớn trái'],
                          ['hero-top', '1 lớn trên'],
                        ] as const)
                      : []),
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setLayout(key)}
                    className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                      layout === key
                        ? 'bg-[#141413] text-white'
                        : 'bg-[#F4F2EC] text-[#4A4945] hover:bg-[#EAE7E0]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Frame Aspect */}
            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-[#575652]">Khung tỷ lệ</span>
              <div className="flex flex-wrap gap-1.5">
                {FRAME_ASPECTS.map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setAspect(f.key)}
                    className={`rounded-xl px-2.5 py-1.5 text-xs font-medium ${
                      aspect === f.key
                        ? 'bg-[#D95D39] text-white'
                        : 'bg-[#F4F2EC] text-[#4A4945] hover:bg-[#EAE7E0]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Gap, Radius & Background */}
            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1 text-[#575652]">
                <div className="flex justify-between">
                  <span>Viền ảnh</span>
                  <span className="font-mono-tech">{gap}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={48}
                  value={gap}
                  onChange={(e) => setGap(Number(e.target.value))}
                  className="w-full accent-[#D95D39]"
                />
              </label>
              <label className="space-y-1 text-[#575652]">
                <div className="flex justify-between">
                  <span>Bo góc</span>
                  <span className="font-mono-tech">{radius}px</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={48}
                  value={radius}
                  onChange={(e) => setRadius(Number(e.target.value))}
                  className="w-full accent-[#D95D39]"
                />
              </label>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#575652]">Màu nền khung</span>
              <div className="flex items-center gap-2">
                {BG_SWATCHES.map((swatch) => (
                  <button
                    key={swatch}
                    type="button"
                    onClick={() => setBgColor(swatch)}
                    style={{ backgroundColor: swatch }}
                    className={`h-6 w-6 rounded-full border border-[#D4D0C7] ${
                      bgColor === swatch ? 'ring-2 ring-[#141413] ring-offset-1' : ''
                    }`}
                    aria-label={`Chọn màu nền ${swatch}`}
                  />
                ))}
              </div>
            </div>

            {/* Collage Text Overlay */}
            <div className="space-y-2 border-t border-[#EFECE6] pt-3">
              <label className="flex items-center gap-1.5 text-xs font-semibold text-[#575652]">
                <Type className="h-3.5 w-3.5" />
                <span>Chữ chèn lên ảnh ghép (tùy chọn)</span>
              </label>
              <input
                type="text"
                maxLength={60}
                value={overlayText}
                onChange={(e) => setOverlayText(e.target.value)}
                placeholder="Ví dụ: Kỷ niệm Đà Lạt 2026..."
                className="w-full rounded-xl border border-[#DDD9D0] bg-[#FAF9F6] px-3 py-2 text-xs sm:text-sm text-[#141413] focus:border-[#141413] focus:bg-white focus:outline-none"
              />
              {overlayText.trim() && (
                <div className="flex items-center gap-1.5 text-[11px]">
                  {(
                    [
                      ['top', 'Trên cùng'],
                      ['center', 'Chính giữa'],
                      ['bottom', 'Bên dưới'],
                    ] as const
                  ).map(([pos, label]) => (
                    <button
                      key={pos}
                      type="button"
                      onClick={() => setTextPos(pos)}
                      className={`rounded-lg px-2.5 py-1 font-medium ${
                        textPos === pos ? 'bg-[#141413] text-white' : 'bg-[#F4F2EC] text-[#4A4945]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
