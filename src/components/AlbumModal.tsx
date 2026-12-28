import { useState } from 'react';
import { Check, Loader2, Trash2, X } from 'lucide-react';
import { ALBUM_COLORS, type AlbumDoc } from '../types';

interface AlbumModalProps {
  album: AlbumDoc | null;
  isSaving: boolean;
  onSave: (data: { name: string; color: string }) => Promise<void>;
  onDelete?: (albumId: string) => Promise<void>;
  onClose: () => void;
}

export function AlbumModal({
  album,
  isSaving,
  onSave,
  onDelete,
  onClose,
}: AlbumModalProps) {
  const [name, setName] = useState(album?.name ?? '');
  const [color, setColor] = useState<string>(album?.color ?? ALBUM_COLORS[0]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    await onSave({ name: trimmed.slice(0, 60), color });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={album ? 'Chỉnh sửa album' : 'Tạo album mới'}
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-5 pb-safe shadow-2xl border border-[#E8E5DF] space-y-5"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold text-[#141413]">
            {album ? 'Chỉnh sửa album' : 'Tạo album mới'}
          </h2>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[#6B6A66] hover:bg-[#F1EFEA]"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4">
          <div>
            <label htmlFor="album-name-input" className="block text-xs font-medium text-[#575652] mb-1.5">
              Tên album
            </label>
            <input
              id="album-name-input"
              type="text"
              required
              autoFocus
              maxLength={60}
              disabled={isSaving}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ví dụ: Du lịch Đà Lạt, Gia đình, Công việc..."
              className="w-full rounded-xl border border-[#DDD9D0] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#141413] placeholder:text-[#9A9891] focus:border-[#141413] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <span className="block text-xs font-medium text-[#575652] mb-2">Màu nhận diện</span>
            <div className="flex flex-wrap gap-2.5">
              {ALBUM_COLORS.map((swatch) => {
                const selected = color.toLowerCase() === swatch.toLowerCase();
                return (
                  <button
                    key={swatch}
                    type="button"
                    disabled={isSaving}
                    onClick={() => setColor(swatch)}
                    className={`flex h-9 w-9 items-center justify-center rounded-full transition-transform ${
                      selected ? 'scale-110 ring-2 ring-offset-2 ring-[#141413]' : 'hover:scale-105'
                    }`}
                    style={{ backgroundColor: swatch }}
                    aria-label={`Chọn màu ${swatch}`}
                  >
                    {selected && <Check className="h-4 w-4 text-white" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#EFECE6]">
          {album && onDelete ? (
            <button
              type="button"
              disabled={isSaving}
              onClick={() => void onDelete(album.id)}
              className="inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-40"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Xóa album</span>
            </button>
          ) : (
            <div />
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="rounded-xl px-4 py-2 text-sm font-medium text-[#575652] hover:bg-[#F1EFEA]"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={isSaving || !name.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#141413] px-4 py-2 text-sm font-semibold text-white hover:bg-[#2A2A28] disabled:opacity-40"
            >
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{album ? 'Lưu' : 'Tạo album'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
