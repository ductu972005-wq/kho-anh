import { useState } from 'react';
import {
  Camera,
  Check,
  FolderOpen,
  ImagePlus,
  Loader2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { AlbumDoc, ProcessedImage } from '../types';
import { formatBytes } from '../utils/imageProcessor';

interface UploadModalProps {
  items: ProcessedImage[];
  albums: AlbumDoc[];
  defaultAlbumId: string;
  qualityMode: 'hd' | 'compact';
  onChangeQualityMode: (mode: 'hd' | 'compact') => void;
  isSignedIn: boolean;
  authError?: string | null;
  isSaving: boolean;
  saveProgress: { current: number; total: number } | null;
  onUpdateItem: (localId: string, patch: Partial<Pick<ProcessedImage, 'title' | 'caption'>>) => void;
  onRemoveItem: (localId: string) => void;
  onAddMoreFiles: (files: FileList | null) => void;
  onSaveAll: (albumId: string) => Promise<void>;
  onClose: () => void;
}

export function UploadModal({
  items,
  albums,
  defaultAlbumId,
  qualityMode,
  onChangeQualityMode,
  isSignedIn,
  authError,
  isSaving,
  saveProgress,
  onUpdateItem,
  onRemoveItem,
  onAddMoreFiles,
  onSaveAll,
  onClose,
}: UploadModalProps) {
  const [selectedAlbumId, setSelectedAlbumId] = useState<string>(defaultAlbumId);

  const totalOriginal = items.reduce((sum, item) => sum + item.originalSize, 0);
  const totalCompressed = items.reduce((sum, item) => sum + item.compressedSize, 0);
  const savedPct =
    totalOriginal > totalCompressed && totalOriginal > 0
      ? Math.round(((totalOriginal - totalCompressed) / totalOriginal) * 100)
      : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Lưu ảnh vào kho"
    >
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl bg-[#F8F7F4] shadow-2xl border border-[#E5E2DC]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E8E5DF] bg-white px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-semibold text-[#141413]">
                Chuẩn bị lưu {items.length} ảnh
              </h2>
              <span className="rounded-md bg-[#141413] px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-white">
                {qualityMode === 'hd' ? 'FULL HD' : 'HD NHẸ'}
              </span>
            </div>
            <p className="text-xs text-[#6B6A66] mt-0.5 flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-[#D95D39]" />
              <span>
                Nén HD: {formatBytes(totalOriginal)} → {formatBytes(totalCompressed)}
                {savedPct > 0 ? ` (giảm ${savedPct}%)` : ''}
              </span>
            </p>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-[#575652] hover:bg-[#F1EFEA] transition-colors disabled:opacity-40"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Album selector + quality mode + quick add */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E8E5DF] bg-white/70 px-5 py-3">
          <div className="flex items-center gap-2 flex-1 min-w-[180px]">
            <FolderOpen className="h-4 w-4 text-[#6B6A66] shrink-0" />
            <label htmlFor="upload-album-select" className="text-xs font-medium text-[#575652] shrink-0">
              Album:
            </label>
            <select
              id="upload-album-select"
              disabled={isSaving}
              value={selectedAlbumId}
              onChange={(e) => setSelectedAlbumId(e.target.value)}
              className="flex-1 rounded-xl border border-[#DDD9D0] bg-white px-3 py-1.5 text-sm text-[#141413] focus:border-[#141413] focus:outline-none"
            >
              <option value="">Chưa phân loại</option>
              {albums.map((album) => (
                <option key={album.id} value={album.id}>
                  {album.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5 rounded-xl border border-[#DDD9D0] bg-white p-0.5 text-[11px]">
            <button
              type="button"
              disabled={isSaving}
              onClick={() => onChangeQualityMode('hd')}
              className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                qualityMode === 'hd' ? 'bg-[#141413] text-white' : 'text-[#575652] hover:bg-[#F1EFEA]'
              }`}
            >
              Full HD
            </button>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => onChangeQualityMode('compact')}
              className={`rounded-lg px-2.5 py-1 font-semibold transition-colors ${
                qualityMode === 'compact' ? 'bg-[#141413] text-white' : 'text-[#575652] hover:bg-[#F1EFEA]'
              }`}
            >
              HD Nhẹ
            </button>
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#DDD9D0] bg-white px-3 py-1.5 text-xs font-medium text-[#141413] hover:bg-[#F1EFEA] transition-colors">
              <Camera className="h-3.5 w-3.5" />
              <span>Chụp thêm</span>
              <input
                type="file"
                accept="image/*"
                capture="environment"
                disabled={isSaving}
                className="hidden"
                onChange={(e) => {
                  onAddMoreFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-[#DDD9D0] bg-white px-3 py-1.5 text-xs font-medium text-[#141413] hover:bg-[#F1EFEA] transition-colors">
              <ImagePlus className="h-3.5 w-3.5" />
              <span>Thêm ảnh</span>
              <input
                type="file"
                accept="image/*"
                multiple
                disabled={isSaving}
                className="hidden"
                onChange={(e) => {
                  onAddMoreFiles(e.target.files);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Photo list */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3">
          {items.map((item) => (
            <div
              key={item.localId}
              className="flex gap-3.5 rounded-2xl border border-[#E8E5DF] bg-white p-3 shadow-xs"
            >
              <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-xl bg-[#EFECE6]">
                <img
                  src={item.thumbData}
                  alt={item.title || item.fileName}
                  className="h-full w-full object-cover"
                />
                <span className="font-mono-tech absolute bottom-1 left-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] text-white">
                  {formatBytes(item.compressedSize)}
                </span>
              </div>

              <div className="flex-1 min-w-0 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <input
                    type="text"
                    maxLength={120}
                    disabled={isSaving}
                    value={item.title}
                    onChange={(e) => onUpdateItem(item.localId, { title: e.target.value })}
                    placeholder="Tiêu đề ảnh (tùy chọn)..."
                    className="w-full rounded-lg border border-transparent bg-[#F8F7F4] px-2.5 py-1.5 text-sm font-medium text-[#141413] placeholder:text-[#9A9891] focus:border-[#141413] focus:bg-white focus:outline-none"
                  />
                  {items.length > 1 && (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={() => onRemoveItem(item.localId)}
                      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#8A8882] hover:bg-red-50 hover:text-red-600 transition-colors"
                      aria-label="Bỏ ảnh này"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <textarea
                  rows={2}
                  maxLength={500}
                  disabled={isSaving}
                  value={item.caption}
                  onChange={(e) => onUpdateItem(item.localId, { caption: e.target.value })}
                  placeholder="Thêm ghi chú, địa điểm hoặc kỷ niệm..."
                  className="w-full resize-none rounded-lg border border-transparent bg-[#F8F7F4] px-2.5 py-1.5 text-xs text-[#3C3B38] placeholder:text-[#9A9891] focus:border-[#141413] focus:bg-white focus:outline-none"
                />

                <div className="flex items-center justify-between text-[11px] text-[#8A8882]">
                  <span className="truncate">{item.fileName}</span>
                  <span className="font-mono-tech shrink-0 ml-2">
                    {item.width}×{item.height}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="border-t border-[#E8E5DF] bg-white px-5 py-4 pb-safe">
          {saveProgress && (
            <div className="mb-3">
              <div className="flex items-center justify-between text-xs text-[#575652] mb-1">
                <span>Đang lưu ảnh lên kho của bạn...</span>
                <span className="font-mono-tech">
                  {saveProgress.current}/{saveProgress.total}
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#EFECE6]">
                <div
                  className="h-full rounded-full bg-[#D95D39] transition-all duration-300"
                  style={{
                    width: `${Math.round((saveProgress.current / Math.max(1, saveProgress.total)) * 100)}%`,
                  }}
                />
              </div>
            </div>
          )}

          {authError && (
            <div
              role="alert"
              className="mb-3 rounded-xl bg-amber-50 px-3 py-2.5 text-xs text-amber-950 border border-amber-300"
            >
              {authError}
            </div>
          )}

          {!isSignedIn && !authError && (
            <p className="mb-3 rounded-xl bg-[#FAF4F0] px-3 py-2 text-xs text-[#9C4221] border border-[#F2DCD0]">
              Nhấn <strong>Lưu ảnh</strong> sẽ mở đăng nhập bằng Google để lưu riêng tư vào tài khoản của bạn.
            </p>
          )}

          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="rounded-xl px-4 py-2.5 text-sm font-medium text-[#575652] hover:bg-[#F1EFEA] transition-colors disabled:opacity-40"
            >
              Hủy
            </button>
            <button
              type="button"
              disabled={isSaving || items.length === 0}
              onClick={() => void onSaveAll(selectedAlbumId)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#141413] px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-[#2A2A28] active:scale-[0.98] transition-all disabled:opacity-50"
            >
              {isSaving ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>Đang lưu...</span>
                </>
              ) : (
                <>
                  <Check className="h-4 w-4" />
                  <span>
                    {isSignedIn
                      ? `Lưu ${items.length} ảnh`
                      : `Đăng nhập & Lưu ${items.length} ảnh`}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
