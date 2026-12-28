import { useEffect, useState } from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import {
  AlertCircle,
  CheckCircle2,
  CloudDownload,
  History,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { createDriveAlbum, uploadPhotoToDrive } from '../services/driveService';
import type { AlbumDoc, PhotoDoc, ProcessedImage } from '../types';

interface RecoverOldPhotosModalProps {
  ownerUid: string;
  existingAlbums: AlbumDoc[];
  migratedIds: Set<string>;
  onPhotoRecovered: (photo: PhotoDoc, blobUrl: string, oldId: string) => void;
  onAlbumCreated: (album: AlbumDoc) => void;
  onClose: () => void;
}

interface LegacyPhoto {
  id: string;
  title: string;
  caption: string;
  albumId: string;
  isFavorite: boolean;
  imageData: string;
  thumbData: string;
  width: number;
  height: number;
  originalSize: number;
  compressedSize: number;
  fileName: string;
  takenAt: number;
}

interface LegacyAlbum {
  id: string;
  name: string;
  color: string;
}

export function RecoverOldPhotosModal({
  ownerUid,
  existingAlbums,
  migratedIds,
  onPhotoRecovered,
  onAlbumCreated,
  onClose,
}: RecoverOldPhotosModalProps) {
  const [scanning, setScanning] = useState(true);
  const [scanError, setScanError] = useState<string | null>(null);
  const [legacyPhotos, setLegacyPhotos] = useState<LegacyPhoto[]>([]);
  const [legacyAlbums, setLegacyAlbums] = useState<LegacyAlbum[]>([]);

  const [migrating, setMigrating] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; failed: number } | null>(
    null
  );
  const [doneMessage, setDoneMessage] = useState<string | null>(null);

  const scanLegacyVault = async () => {
    setScanning(true);
    setScanError(null);
    setDoneMessage(null);
    try {
      const [photosSnap, albumsSnap] = await Promise.all([
        getDocs(query(collection(db, 'photos'), where('ownerId', '==', ownerUid))),
        getDocs(query(collection(db, 'albums'), where('ownerId', '==', ownerUid))),
      ]);

      const foundPhotos: LegacyPhoto[] = photosSnap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            title: String(data.title ?? ''),
            caption: String(data.caption ?? ''),
            albumId: String(data.albumId ?? ''),
            isFavorite: Boolean(data.isFavorite),
            imageData: String(data.imageData ?? ''),
            thumbData: String(data.thumbData ?? data.imageData ?? ''),
            width: Number(data.width ?? 1),
            height: Number(data.height ?? 1),
            originalSize: Number(data.originalSize ?? 0),
            compressedSize: Number(data.compressedSize ?? 0),
            fileName: String(data.fileName ?? 'anh-khoi-phuc.jpg'),
            takenAt: Number(data.takenAt ?? Date.now()),
          };
        })
        .filter((p) => p.imageData.startsWith('data:image/'));

      const foundAlbums: LegacyAlbum[] = albumsSnap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          name: String(data.name ?? 'Album cũ'),
          color: String(data.color ?? '#D95D39'),
        };
      });

      setLegacyPhotos(foundPhotos);
      setLegacyAlbums(foundAlbums);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isQuota =
        msg.toLowerCase().includes('resource-exhausted') ||
        msg.toLowerCase().includes('quota');
      setScanError(
        isQuota
          ? 'Kho lưu trữ cũ đang tạm chạm hạn mức đọc miễn phí hôm nay nên chưa đọc ra được ngay. Ảnh vẫn còn nguyên trên máy chủ — bạn hãy mở lại nút "Khôi phục ảnh cũ" vào ngày mai khi hạn mức tự làm mới.'
          : `Chưa đọc được kho cũ lúc này (${msg}). Vui lòng thử bấm Quét lại.`
      );
      try {
        handleFirestoreError(err, OperationType.LIST, 'photos');
      } catch {
        // Logged via structured error helper
      }
    } finally {
      setScanning(false);
    }
  };

  useEffect(() => {
    void scanLegacyVault();
  }, [ownerUid]);

  const pendingToMigrate = legacyPhotos.filter((p) => !migratedIds.has(p.id));
  const alreadyMigratedCount = legacyPhotos.length - pendingToMigrate.length;

  const handleStartMigration = async () => {
    if (pendingToMigrate.length === 0) return;
    setMigrating(true);
    setDoneMessage(null);
    setScanError(null);

    const total = pendingToMigrate.length;
    let done = 0;
    let failed = 0;
    setProgress({ done: 0, total, failed: 0 });

    try {
      // Map legacy album IDs to Drive album folder IDs (reusing matching names if already created)
      const albumIdMap = new Map<string, string>();
      const existingByName = new Map<string, AlbumDoc>();
      for (const a of existingAlbums) {
        existingByName.set(a.name.trim().toLowerCase(), a);
      }

      const neededLegacyAlbumIds = new Set(
        pendingToMigrate.map((p) => p.albumId).filter(Boolean)
      );

      for (const oldAlbum of legacyAlbums) {
        if (!neededLegacyAlbumIds.has(oldAlbum.id)) continue;
        const match = existingByName.get(oldAlbum.name.trim().toLowerCase());
        if (match) {
          albumIdMap.set(oldAlbum.id, match.id);
        } else {
          try {
            const created = await createDriveAlbum(ownerUid, oldAlbum.name, oldAlbum.color);
            albumIdMap.set(oldAlbum.id, created.id);
            existingByName.set(created.name.trim().toLowerCase(), created);
            onAlbumCreated(created);
          } catch {
            // Fall back to root folder if album creation fails
          }
        }
      }

      const CONCURRENCY = 3;
      for (let i = 0; i < pendingToMigrate.length; i += CONCURRENCY) {
        const chunk = pendingToMigrate.slice(i, i + CONCURRENCY);
        await Promise.all(
          chunk.map(async (oldPhoto) => {
            const targetDriveAlbumId = oldPhoto.albumId
              ? albumIdMap.get(oldPhoto.albumId) || ''
              : '';
            const processed: ProcessedImage = {
              localId: oldPhoto.id,
              imageData: oldPhoto.imageData,
              thumbData: oldPhoto.thumbData,
              width: oldPhoto.width,
              height: oldPhoto.height,
              originalSize: oldPhoto.originalSize,
              compressedSize: oldPhoto.compressedSize,
              fileName: oldPhoto.fileName,
              takenAt: oldPhoto.takenAt,
              title: oldPhoto.title,
              caption: oldPhoto.caption,
            };

            try {
              const { photo, blobUrl } = await uploadPhotoToDrive(
                processed,
                ownerUid,
                targetDriveAlbumId,
                {
                  isFavorite: oldPhoto.isFavorite,
                  migratedFromId: oldPhoto.id,
                }
              );
              onPhotoRecovered(photo, blobUrl, oldPhoto.id);
              done += 1;
            } catch {
              failed += 1;
            }
            setProgress({ done, total, failed });
          })
        );
      }

      setDoneMessage(
        failed === 0
          ? `Đã khôi phục thành công toàn bộ ${done} ảnh vào Google Drive của bạn!`
          : `Đã khôi phục ${done}/${total} ảnh (${failed} ảnh gặp lỗi, bạn có thể bấm thử lại).`
      );
    } finally {
      setMigrating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Khôi phục ảnh từ kho cũ"
    >
      <div className="flex max-h-[90dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl border border-[#E8E5DF]">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#EFECE6] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#FAF2ED] text-[#D95D39]">
              <History className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-[#141413]">Khôi phục ảnh từ kho cũ</h2>
              <p className="text-xs text-[#787670]">
                Sao chép ảnh đã lưu trước đó sang Google Drive
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={migrating}
            onClick={onClose}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[#6B6A66] hover:bg-[#F1EFEA] disabled:opacity-40"
            aria-label="Đóng"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {scanning ? (
            <div className="flex flex-col items-center justify-center py-8 gap-3 text-sm text-[#575652]">
              <Loader2 className="h-7 w-7 animate-spin text-[#D95D39]" />
              <p>Đang quét ảnh trong kho lưu trữ cũ của bạn...</p>
            </div>
          ) : scanError ? (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-xs sm:text-sm text-amber-950 space-y-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" />
                <p>{scanError}</p>
              </div>
              <button
                type="button"
                onClick={() => void scanLegacyVault()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#141413] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2A2A28]"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Thử quét lại</span>
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl border border-[#E8E5DF] bg-[#FAF9F6] p-4 space-y-2">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#575652]">Ảnh tìm thấy trong kho cũ:</span>
                  <strong className="text-base text-[#141413]">{legacyPhotos.length} ảnh</strong>
                </div>
                {alreadyMigratedCount > 0 && (
                  <div className="flex items-center justify-between text-xs text-emerald-700">
                    <span>Đã chuyển sang Google Drive:</span>
                    <strong>{alreadyMigratedCount} ảnh</strong>
                  </div>
                )}
                {pendingToMigrate.length > 0 && (
                  <div className="flex items-center justify-between text-xs text-[#B84A27]">
                    <span>Chưa chuyển sang Google Drive:</span>
                    <strong>{pendingToMigrate.length} ảnh</strong>
                  </div>
                )}
              </div>

              {/* Preview strip */}
              {legacyPhotos.length > 0 && (
                <div className="grid grid-cols-5 gap-1.5 max-h-44 overflow-y-auto rounded-2xl border border-[#EFECE6] p-2 bg-[#FAF9F6]">
                  {legacyPhotos.map((p) => (
                    <div
                      key={p.id}
                      className="relative aspect-square overflow-hidden rounded-lg bg-[#EAE7E0]"
                    >
                      <img
                        src={p.thumbData || p.imageData}
                        alt={p.title || p.fileName}
                        className="h-full w-full object-cover"
                      />
                      {migratedIds.has(p.id) && (
                        <span className="absolute right-1 top-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-white">
                          <CheckCircle2 className="h-3 w-3" />
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {progress && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[#575652]">
                    <span>Đang chuyển ảnh sang Google Drive...</span>
                    <span className="font-mono-tech">
                      {progress.done}/{progress.total}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-[#EFECE6]">
                    <div
                      className="h-full rounded-full bg-[#D95D39] transition-all duration-300"
                      style={{
                        width: `${Math.round(
                          ((progress.done + progress.failed) / Math.max(1, progress.total)) * 100
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {doneMessage && (
                <div className="flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-3 text-xs sm:text-sm text-emerald-900">
                  <CheckCircle2 className="h-4.5 w-4.5 text-emerald-600 shrink-0 mt-0.5" />
                  <p>{doneMessage}</p>
                </div>
              )}
            </div>
          )}

          {/* Crucial iPhone Recently Deleted recovery reminder */}
          <div className="rounded-2xl border border-[#F2DCD0] bg-[#FFF8F5] p-3.5 text-xs text-[#7D3118] space-y-1">
            <p className="font-semibold">Mẹo lấy lại ảnh gốc vừa xóa trên iPhone:</p>
            <p className="leading-relaxed">
              Nếu trước đó mạng bị nghẽn khiến một phần trong 80 ảnh chưa kịp lên kho cũ, hãy mở ứng dụng <strong>Ảnh (Photos)</strong> trên iPhone → chọn mục <strong>Đã xóa gần đây</strong> (lưu giữ 30 ngày) → bấm <strong>Khôi phục</strong>, sau đó tải lại lên Google Drive trong app này nhé!
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#EFECE6] px-5 py-4 pb-safe">
          <button
            type="button"
            disabled={migrating}
            onClick={onClose}
            className="rounded-xl px-4 py-2.5 text-sm font-medium text-[#575652] hover:bg-[#F1EFEA] disabled:opacity-40"
          >
            Đóng
          </button>
          {!scanning && !scanError && pendingToMigrate.length > 0 && (
            <button
              type="button"
              disabled={migrating}
              onClick={() => void handleStartMigration()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#D95D39] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#C24F2E] disabled:opacity-50"
            >
              {migrating ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CloudDownload className="h-4 w-4" />
              )}
              <span>
                {migrating
                  ? 'Đang khôi phục...'
                  : `Chuyển ${pendingToMigrate.length} ảnh sang Google Drive`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
