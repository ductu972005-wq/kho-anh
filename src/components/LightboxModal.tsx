import { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  FileImage,
  FolderOpen,
  HardDrive,
  Heart,
  Info,
  Loader2,
  Maximize2,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { AlbumDoc, PhotoDoc } from '../types';
import { formatBytes, formatFullDateTime } from '../utils/imageProcessor';

interface LightboxModalProps {
  photos: PhotoDoc[];
  currentIndex: number;
  albums: AlbumDoc[];
  imageUrl?: string;
  onRequestLoadImage: (photoId: string) => Promise<string | null>;
  onDownloadPhoto: (photo: PhotoDoc) => Promise<void>;
  onEditPhoto: (photo: PhotoDoc, resolvedUrl: string) => void;
  onNavigate: (index: number) => void;
  onClose: () => void;
  onToggleFavorite: (photo: PhotoDoc) => Promise<void>;
  onUpdatePhoto: (
    photo: PhotoDoc,
    patch: { title: string; caption: string; albumId: string }
  ) => Promise<void>;
  onRequestDeletePhoto: (photo: PhotoDoc) => void;
}

export function LightboxModal({
  photos,
  currentIndex,
  albums,
  imageUrl,
  onRequestLoadImage,
  onDownloadPhoto,
  onEditPhoto,
  onNavigate,
  onClose,
  onToggleFavorite,
  onUpdatePhoto,
  onRequestDeletePhoto,
}: LightboxModalProps) {
  const photo = photos[currentIndex];
  const [showInfo, setShowInfo] = useState(false);
  const [title, setTitle] = useState(photo?.title ?? '');
  const [caption, setCaption] = useState(photo?.caption ?? '');
  const [albumId, setAlbumId] = useState(photo?.albumId ?? '');
  const [isSaving, setIsSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(imageUrl || photo?.imageData || null);
  const [loadFailed, setLoadFailed] = useState(false);

  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (!photo) return;
    setTitle(photo.title);
    setCaption(photo.caption);
    setAlbumId(photo.albumId);
    setSavedNotice(false);
    setLoadFailed(false);

    if (imageUrl || photo.imageData) {
      setLoadedUrl(imageUrl || photo.imageData);
      return;
    }

    let cancelled = false;
    setLoadedUrl(null);
    void onRequestLoadImage(photo.id).then((url) => {
      if (cancelled) return;
      if (url) {
        setLoadedUrl(url);
      } else {
        setLoadFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [photo?.id, imageUrl, photo?.imageData, onRequestLoadImage]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditing =
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT');
      if (e.key === 'Escape') {
        if (showInfo) setShowInfo(false);
        else onClose();
      } else if (!isEditing && e.key === 'ArrowLeft' && currentIndex > 0) {
        onNavigate(currentIndex - 1);
      } else if (!isEditing && e.key === 'ArrowRight' && currentIndex < photos.length - 1) {
        onNavigate(currentIndex + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentIndex, photos.length, showInfo, onClose, onNavigate]);

  if (!photo) return null;

  const isDirty =
    title.trim() !== photo.title ||
    caption.trim() !== photo.caption ||
    albumId !== photo.albumId;

  const handleSaveMeta = async () => {
    setIsSaving(true);
    try {
      await onUpdatePhoto(photo, {
        title: title.trim().slice(0, 90),
        caption: caption.trim().slice(0, 500),
        albumId,
      });
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
    } finally {
      setIsSaving(false);
    }
  };

  const handleDownload = async () => {
    setIsDownloading(true);
    try {
      await onDownloadPhoto(photo);
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#0C0C0B] text-white"
      role="dialog"
      aria-modal="true"
      aria-label="Xem ảnh toàn màn hình"
    >
      {/* Top control bar */}
      <div className="flex items-center justify-between gap-2 px-3 sm:px-5 py-3 bg-gradient-to-b from-black/80 to-transparent z-10">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 transition-colors"
            aria-label="Đóng xem ảnh"
          >
            <X className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">
              {photo.title || photo.fileName}
            </p>
            <p className="text-[11px] text-white/60">
              {currentIndex + 1} / {photos.length} • {formatFullDateTime(photo.takenAt)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => void onToggleFavorite(photo)}
            className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${
              photo.isFavorite
                ? 'bg-[#D95D39]/25 text-[#FF7A55]'
                : 'bg-white/10 text-white hover:bg-white/20'
            }`}
            aria-label={photo.isFavorite ? 'Bỏ yêu thích' : 'Yêu thích'}
          >
            <Heart className={`h-5 w-5 ${photo.isFavorite ? 'fill-current' : ''}`} />
          </button>

          <button
            type="button"
            disabled={!loadedUrl}
            onClick={() => {
              if (loadedUrl) onEditPhoto(photo, loadedUrl);
            }}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors disabled:opacity-40"
            title="Chỉnh sửa, cắt & thêm chữ"
            aria-label="Chỉnh sửa, cắt và thêm chữ"
          >
            <SlidersHorizontal className="h-5 w-5" />
          </button>

          <button
            type="button"
            disabled={isDownloading}
            onClick={() => void handleDownload()}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-white/20 transition-colors disabled:opacity-50"
            title="Lưu ảnh HD về máy"
            aria-label="Lưu ảnh HD về máy"
          >
            {isDownloading ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Download className="h-5 w-5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setShowInfo((prev) => !prev)}
            className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors ${
              showInfo ? 'bg-white text-[#141413]' : 'bg-white/10 text-white hover:bg-white/20'
            }`}
            aria-label="Thông tin & chỉnh sửa ảnh"
          >
            <Info className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={() => onRequestDeletePhoto(photo)}
            className="flex h-10 w-10 items-center justify-center rounded-full bg-white/10 text-white hover:bg-red-500/80 transition-colors"
            aria-label="Xóa ảnh"
          >
            <Trash2 className="h-5 w-5" />
          </button>
        </div>
      </div>

      {/* Main stage + optional info drawer */}
      <div className="relative flex flex-1 min-h-0 overflow-hidden">
        <div
          className="relative flex flex-1 items-center justify-center p-3 sm:p-8 select-none"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null) return;
            const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
            const delta = endX - touchStartX.current;
            touchStartX.current = null;
            if (delta > 50 && currentIndex > 0) onNavigate(currentIndex - 1);
            if (delta < -50 && currentIndex < photos.length - 1) onNavigate(currentIndex + 1);
          }}
        >
          {loadedUrl ? (
            <img
              src={loadedUrl}
              alt={photo.title || photo.fileName}
              className="max-h-full max-w-full rounded-lg object-contain shadow-2xl"
            />
          ) : loadFailed ? (
            <div className="flex max-w-xs flex-col items-center gap-2.5 text-center text-white/75 px-4">
              <FileImage className="h-9 w-9 text-white/40" />
              <p className="text-sm font-medium text-white">Ảnh chưa có sẵn ngoại tuyến</p>
              <p className="text-xs text-white/60 leading-relaxed">
                Ảnh này chưa được lưu trong bộ nhớ đệm máy. Hãy kết nối mạng để tải bản Full HD từ Google Drive.
              </p>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-white/70">
              <Loader2 className="h-8 w-8 animate-spin" />
              <span className="text-xs">Đang tải ảnh Full HD...</span>
            </div>
          )}

          {currentIndex > 0 && (
            <button
              type="button"
              onClick={() => onNavigate(currentIndex - 1)}
              className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 h-11 w-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/25 backdrop-blur-xs transition-colors"
              aria-label="Ảnh trước"
            >
              <ChevronLeft className="h-6 w-6" />
            </button>
          )}

          {currentIndex < photos.length - 1 && (
            <button
              type="button"
              onClick={() => onNavigate(currentIndex + 1)}
              className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 h-11 w-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/25 backdrop-blur-xs transition-colors"
              aria-label="Ảnh tiếp theo"
            >
              <ChevronRight className="h-6 w-6" />
            </button>
          )}
        </div>

        {/* Info & Edit sidebar/bottom sheet */}
        {showInfo && (
          <aside className="fixed inset-x-0 bottom-0 sm:static sm:inset-auto z-30 max-h-[75dvh] sm:max-h-none sm:w-88 overflow-y-auto rounded-t-3xl sm:rounded-none border-t sm:border-t-0 sm:border-l border-white/10 bg-[#171716] p-5 pb-safe space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-white">Chi tiết & Chỉnh sửa</h3>
              <button
                type="button"
                onClick={() => setShowInfo(false)}
                className="sm:hidden rounded-full p-1.5 text-white/70 hover:bg-white/10"
                aria-label="Đóng bảng chi tiết"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-white/60 mb-1">Tiêu đề</label>
                <input
                  type="text"
                  maxLength={90}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Nhập tiêu đề ảnh..."
                  className="w-full rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-white/30 focus:border-white/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-white/60 mb-1">Ghi chú</label>
                <textarea
                  rows={3}
                  maxLength={500}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Viết vài dòng kỷ niệm về bức ảnh này..."
                  className="w-full resize-none rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-sm text-white placeholder:text-white/30 focus:border-white/50 focus:outline-none"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-white/60 mb-1">
                  <span className="inline-flex items-center gap-1.5">
                    <FolderOpen className="h-3.5 w-3.5" />
                    Album (Thư mục Google Drive)
                  </span>
                </label>
                <select
                  value={albumId}
                  onChange={(e) => setAlbumId(e.target.value)}
                  className="w-full rounded-xl border border-white/15 bg-[#232321] px-3 py-2 text-sm text-white focus:border-white/50 focus:outline-none"
                >
                  <option value="">Thư mục chính (Kho Ảnh)</option>
                  {albums.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                disabled={!isDirty || isSaving}
                onClick={() => void handleSaveMeta()}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-white px-4 py-2.5 text-sm font-semibold text-[#141413] hover:bg-white/90 transition-colors disabled:opacity-40"
              >
                {isSaving ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : savedNotice ? (
                  <Check className="h-4 w-4 text-emerald-700" />
                ) : null}
                <span>{savedNotice ? 'Đã lưu thay đổi' : 'Lưu thông tin'}</span>
              </button>
            </div>

            <div className="border-t border-white/10 pt-4 space-y-2.5 text-xs text-white/70">
              <div className="flex items-center gap-2.5">
                <Calendar className="h-4 w-4 text-white/40 shrink-0" />
                <span>{formatFullDateTime(photo.takenAt)}</span>
              </div>
              <div className="flex items-center gap-2.5">
                <Maximize2 className="h-4 w-4 text-white/40 shrink-0" />
                <span className="font-mono-tech">
                  {photo.width} × {photo.height} px
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <HardDrive className="h-4 w-4 text-white/40 shrink-0" />
                <span className="font-mono-tech">
                  {formatBytes(photo.compressedSize)}
                  {photo.originalSize > photo.compressedSize
                    ? ` (gốc ${formatBytes(photo.originalSize)})`
                    : ''}
                </span>
              </div>
              <div className="flex items-center gap-2.5">
                <FileImage className="h-4 w-4 text-white/40 shrink-0" />
                <span className="truncate">{photo.fileName}</span>
              </div>
            </div>
          </aside>
        )}
      </div>

      {/* Caption bar at bottom when info panel is closed */}
      {!showInfo && photo.caption && (
        <div className="px-5 py-3 pb-safe text-center bg-gradient-to-t from-black/80 to-transparent">
          <p className="mx-auto max-w-xl text-sm text-white/90 line-clamp-2">{photo.caption}</p>
        </div>
      )}
    </div>
  );
}
