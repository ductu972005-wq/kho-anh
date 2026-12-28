import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Camera,
  Check,
  CheckSquare,
  CloudOff,
  CloudUpload,
  Copy,
  ExternalLink,
  FolderPlus,
  Grid2x2,
  Grid3x3,
  HardDrive,
  Heart,
  History,
  Image as ImageIcon,
  ImagePlus,
  LayoutGrid,
  Loader2,
  LogOut,
  Pencil,
  RefreshCw,
  Search,
  Share,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
  WifiOff,
  X,
} from 'lucide-react';
import {
  auth,
  detectInAppBrowser,
  getStandaloneUrl,
  isEmbeddedIframe,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import {
  clearAccessToken,
  getAccessToken,
  hasValidAccessToken,
  initGoogleAuth,
  isGsiClientConfigured,
} from './services/googleAuth';
import {
  createDriveAlbum,
  deleteDriveAlbumKeepPhotos,
  deleteDriveFile,
  fetchDrivePhotoBlob,
  listDriveVault,
  resetDriveSessionCache,
  updateDriveAlbum,
  updateDrivePhoto,
  uploadBlobToDrive,
  uploadPhotoToDrive,
  type DriveStorageQuota,
} from './services/driveService';
import {
  cachePhotoMediaOffline,
  clearEvictableMediaCache,
  deleteCachedPhotoMedia,
  enqueueOfflineOp,
  getCachedPhotoBlob,
  getOfflineCacheUsageBytes,
  listCachedPhotoIds,
  listOfflineOps,
  loadOfflineVaultMeta,
  MAX_OFFLINE_CACHE_BYTES,
  removeOfflineOp,
  saveOfflineVaultMeta,
  type OfflineOp,
} from './services/offlineStore';
import type {
  AlbumDoc,
  GridDensity,
  PhotoDoc,
  PhotoQualityMode,
  ProcessedImage,
  SortOrder,
} from './types';
import {
  formatBytes,
  formatDateGroup,
  processPhonePhoto,
  saveBlobToDevice,
} from './utils/imageProcessor';
import { UploadModal } from './components/UploadModal';
import { LightboxModal } from './components/LightboxModal';
import { AlbumModal } from './components/AlbumModal';
import { DrivePhotoThumb } from './components/DrivePhotoThumb';
import {
  ConfirmActionModal,
  type ConfirmActionRequest,
} from './components/ConfirmActionModal';
import { GoogleAuthorizeButton } from './components/GoogleAuthorizeButton';
import { RecoverOldPhotosModal } from './components/RecoverOldPhotosModal';
import {
  CameraBurstModal,
  type CapturedBurstShot,
} from './components/CameraBurstModal';
import { PhotoEditorModal } from './components/PhotoEditorModal';
import { CollageModal } from './components/CollageModal';

type FilterTab = 'all' | 'favorites' | string;

interface ToastState {
  id: number;
  message: string;
  tone: 'neutral' | 'error' | 'success';
}

function dataUrlToBlobFast(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  const header = commaIdx >= 0 ? dataUrl.slice(0, commaIdx) : '';
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const mimeMatch = /data:(image\/[a-zA-Z0-9.+-]+);base64/i.exec(header);
  const mime = mimeMatch ? mimeMatch[1].toLowerCase() : 'image/jpeg';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [driveConnected, setDriveConnected] = useState(false);
  const [hasOfflineVault, setHasOfflineVault] = useState(false);
  const [authBanner, setAuthBanner] = useState<{
    message: string;
    showExternalLink: boolean;
  } | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);

  const [photos, setPhotos] = useState<PhotoDoc[]>([]);
  const [albums, setAlbums] = useState<AlbumDoc[]>([]);
  const [migratedIds, setMigratedIds] = useState<Set<string>>(new Set());
  const [driveQuota, setDriveQuota] = useState<DriveStorageQuota | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [recoverModalOpen, setRecoverModalOpen] = useState(false);

  // Offline cache & outbox sync state
  const [pendingOpsCount, setPendingOpsCount] = useState(0);
  const [isSyncingOutbox, setIsSyncingOutbox] = useState(false);
  const [offlineCacheBytes, setOfflineCacheBytes] = useState(0);
  const [offlineCachedCount, setOfflineCachedCount] = useState(0);
  const [isPrecachingOffline, setIsPrecachingOffline] = useState(false);
  const syncingRef = useRef(false);

  // Photo editor & collage studio
  const [editingPhoto, setEditingPhoto] = useState<{ photo: PhotoDoc; url: string } | null>(null);
  const [collageOpen, setCollageOpen] = useState(false);
  const [collageInitialIds, setCollageInitialIds] = useState<string[]>([]);

  // Continuous burst camera + non-blocking background Drive upload queue
  const [cameraOpen, setCameraOpen] = useState(false);
  const [burstStats, setBurstStats] = useState({ queued: 0, uploaded: 0, failed: 0 });
  const burstQueueRef = useRef<
    Array<{ shot: CapturedBurstShot; ownerUid: string; albumId: string }>
  >([]);
  const activeBurstWorkersRef = useRef(0);

  // In-memory Blob ObjectURL cache (backed by 50MB LRU IndexedDB offline preview store)
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const photoUrlsRef = useRef<Record<string, string>>({});
  const photoBlobsRef = useRef<Map<string, Blob>>(new Map());
  const inflightLoadsRef = useRef<Map<string, Promise<string | null>>>(new Map());

  // Refs to latest photos/albums/migratedIds for persisting metadata cleanly
  const photosRef = useRef<PhotoDoc[]>([]);
  const albumsRef = useRef<AlbumDoc[]>([]);
  const migratedIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    photosRef.current = photos;
  }, [photos]);
  useEffect(() => {
    albumsRef.current = albums;
  }, [albums]);
  useEffect(() => {
    migratedIdsRef.current = migratedIds;
  }, [migratedIds]);

  // Filters & view state
  const [activeTab, setActiveTab] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState<SortOrder>('newest');
  const [density, setDensity] = useState<GridDensity>('compact');

  // Upload queue & processing
  const [qualityMode, setQualityMode] = useState<PhotoQualityMode>('hd');
  const [pendingUploads, setPendingUploads] = useState<ProcessedImage[]>([]);
  const pendingRawFilesRef = useRef<Map<string, File>>(new Map());
  const [isProcessingFiles, setIsProcessingFiles] = useState(false);
  const [isSavingUploads, setIsSavingUploads] = useState(false);
  const [saveProgress, setSaveProgress] = useState<{ current: number; total: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Lightbox
  const [lightboxPhotoId, setLightboxPhotoId] = useState<string | null>(null);

  // Album modal
  const [albumModalOpen, setAlbumModalOpen] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<AlbumDoc | null>(null);
  const [isSavingAlbum, setIsSavingAlbum] = useState(false);

  // Confirmation dialog for destructive / move Drive actions
  const [confirmRequest, setConfirmRequest] = useState<ConfirmActionRequest | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  // Multi-select mode
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Toast
  const [toast, setToast] = useState<ToastState | null>(null);

  // Network & PWA install state
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  } | null>(null);
  const [installModalOpen, setInstallModalOpen] = useState(false);

  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const needsConsentRef = useRef(false);

  const showToast = useCallback((message: string, tone: ToastState['tone'] = 'neutral') => {
    const id = Date.now();
    setToast({ id, message, tone });
    window.setTimeout(() => {
      setToast((curr) => (curr?.id === id ? null : curr));
    }, 4000);
  }, []);

  const refreshOfflineStats = useCallback(async (uid: string) => {
    const [ops, bytes, cachedIds] = await Promise.all([
      listOfflineOps(uid),
      getOfflineCacheUsageBytes(uid),
      listCachedPhotoIds(uid),
    ]);
    setPendingOpsCount(ops.length);
    setOfflineCacheBytes(bytes);
    setOfflineCachedCount(cachedIds.size);
  }, []);

  const persistVaultSnapshot = useCallback(
    (uid: string, nextPhotos?: PhotoDoc[], nextAlbums?: AlbumDoc[], nextMigrated?: Set<string>) => {
      void saveOfflineVaultMeta(
        uid,
        nextPhotos ?? photosRef.current,
        nextAlbums ?? albumsRef.current,
        nextMigrated ?? migratedIdsRef.current
      );
    },
    []
  );

  const clearBlobCache = useCallback(() => {
    for (const url of Object.values(photoUrlsRef.current)) {
      URL.revokeObjectURL(url);
    }
    photoUrlsRef.current = {};
    photoBlobsRef.current.clear();
    inflightLoadsRef.current.clear();
    setPhotoUrls({});
  }, []);

  useEffect(() => {
    return () => {
      for (const url of Object.values(photoUrlsRef.current)) {
        URL.revokeObjectURL(url);
      }
    };
  }, []);

  // Initialize GSI script when loaded
  useEffect(() => {
    initGoogleAuth();
    const timer = window.setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        initGoogleAuth();
        window.clearInterval(timer);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  // Track online/offline status & PWA standalone/install prompt
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      Boolean((navigator as { standalone?: boolean }).standalone);
    setIsStandalone(standalone);

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(
        e as unknown as {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
        }
      );
    };
    const handleInstalled = () => {
      setIsStandalone(true);
      setDeferredInstallPrompt(null);
      setInstallModalOpen(false);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  // Normalize 127.0.0.1 to localhost on load for OAuth compatibility
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
      window.location.replace(url.toString());
    }
  }, []);

  const handleDriveAuthFailure = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    const isInsufficientScope =
      msg.includes('ACCESS_TOKEN_SCOPE_INSUFFICIENT') ||
      msg.includes('insufficientPermissions') ||
      msg.includes('insufficient authentication scopes');
    if (isInsufficientScope) {
      needsConsentRef.current = true;
      clearAccessToken();
      setDriveConnected(false);
      setAuthBanner({
        message:
          'Tài khoản Google này chưa được tích chọn quyền truy cập Google Drive. Hãy bấm nút đồng bộ Drive — ở màn hình xác nhận của Google nhớ tích chọn ô vuông Google Drive rồi bấm Tiếp tục!',
        showExternalLink: false,
      });
      return true;
    }
    if (msg.includes('401') || msg.includes('Not authenticated')) {
      clearAccessToken();
      setDriveConnected(false);
      setAuthBanner({
        message: 'Phiên kết nối Google Drive đã hết hạn. Chạm 1 lần để đồng bộ lại với Google Drive.',
        showExternalLink: false,
      });
      return true;
    }
    return false;
  }, []);

  const isLiveDriveReady = useCallback(
    () => Boolean(navigator.onLine && auth.currentUser && hasValidAccessToken()),
    []
  );

  // Replay all queued offline actions (photos, edits, albums, deletes) onto Google Drive
  const syncPendingOfflineOps = useCallback(
    async (currentUser: User): Promise<boolean> => {
      if (syncingRef.current || !navigator.onLine || !hasValidAccessToken()) return false;
      const ops = await listOfflineOps(currentUser.uid);
      if (ops.length === 0) {
        setPendingOpsCount(0);
        return false;
      }

      syncingRef.current = true;
      setIsSyncingOutbox(true);

      const albumIdRemap = new Map<string, string>();
      const photoIdRemap = new Map<string, string>();
      let syncedAny = false;

      try {
        for (const op of ops) {
          if (!navigator.onLine || !hasValidAccessToken()) break;

          try {
            if (op.type === 'create_album') {
              const created = await createDriveAlbum(currentUser.uid, op.name, op.color);
              albumIdRemap.set(op.tempAlbumId, created.id);
              setAlbums((prev) => prev.map((a) => (a.id === op.tempAlbumId ? created : a)));
              setPhotos((prev) =>
                prev.map((p) => (p.albumId === op.tempAlbumId ? { ...p, albumId: created.id } : p))
              );
              await removeOfflineOp(op.id);
              syncedAny = true;
            } else if (op.type === 'upload_photo') {
              const targetAlbumId = albumIdRemap.get(op.albumId) ?? op.albumId;
              const safeAlbumId = targetAlbumId.startsWith('offline_album_') ? '' : targetAlbumId;
              const { photo, blobUrl } = await uploadBlobToDrive(
                op.blob,
                {
                  title: op.title,
                  caption: op.caption,
                  fileName: op.fileName,
                  width: op.width,
                  height: op.height,
                  takenAt: op.takenAt,
                  originalSize: op.originalSize,
                },
                currentUser.uid,
                safeAlbumId
              );
              photoIdRemap.set(op.tempPhotoId, photo.id);

              // Move in-memory URL + compact offline preview to real Drive ID, unpinning full blob
              const oldUrl = photoUrlsRef.current[op.tempPhotoId];
              if (oldUrl) URL.revokeObjectURL(oldUrl);
              const nextUrls = { ...photoUrlsRef.current };
              delete nextUrls[op.tempPhotoId];
              nextUrls[photo.id] = blobUrl;
              photoUrlsRef.current = nextUrls;
              photoBlobsRef.current.delete(op.tempPhotoId);
              photoBlobsRef.current.set(photo.id, op.blob);
              setPhotoUrls(nextUrls);

              await deleteCachedPhotoMedia(currentUser.uid, op.tempPhotoId);
              await cachePhotoMediaOffline(currentUser.uid, photo.id, op.blob, {
                pinned: false,
                preserveFullQuality: false,
              });

              setPhotos((prev) =>
                prev.map((p) => (p.id === op.tempPhotoId ? { ...photo, pendingSync: false } : p))
              );
              await removeOfflineOp(op.id);
              syncedAny = true;
            } else if (op.type === 'update_photo') {
              const realPhotoId = photoIdRemap.get(op.photoId) ?? op.photoId;
              if (realPhotoId.startsWith('offline_photo_')) {
                await removeOfflineOp(op.id);
                continue;
              }
              const realPrevAlbum = albumIdRemap.get(op.prevAlbumId) ?? op.prevAlbumId;
              const realNextAlbum =
                op.patch.albumId !== undefined
                  ? albumIdRemap.get(op.patch.albumId) ?? op.patch.albumId
                  : undefined;
              const existingPhoto = photosRef.current.find((p) => p.id === realPhotoId);
              await updateDrivePhoto(
                existingPhoto || {
                  id: realPhotoId,
                  ownerId: currentUser.uid,
                  title: op.patch.title || '',
                  caption: op.patch.caption || '',
                  albumId: realPrevAlbum.startsWith('offline_album_') ? '' : realPrevAlbum,
                  isFavorite: Boolean(op.patch.isFavorite),
                  imageData: '',
                  thumbData: '',
                  width: 1,
                  height: 1,
                  originalSize: 0,
                  compressedSize: 0,
                  fileName: 'photo.jpg',
                  takenAt: Date.now(),
                  createdAt: null,
                  updatedAt: null,
                },
                {
                  ...op.patch,
                  albumId:
                    realNextAlbum && realNextAlbum.startsWith('offline_album_')
                      ? ''
                      : realNextAlbum,
                }
              );
              await removeOfflineOp(op.id);
              syncedAny = true;
            } else if (op.type === 'delete_photo') {
              const realPhotoId = photoIdRemap.get(op.photoId) ?? op.photoId;
              if (!realPhotoId.startsWith('offline_photo_')) {
                await deleteDriveFile(realPhotoId);
              }
              await removeOfflineOp(op.id);
              syncedAny = true;
            } else if (op.type === 'update_album') {
              const realAlbumId = albumIdRemap.get(op.albumId) ?? op.albumId;
              if (!realAlbumId.startsWith('offline_album_')) {
                await updateDriveAlbum(realAlbumId, op.name, op.color);
              }
              await removeOfflineOp(op.id);
              syncedAny = true;
            } else if (op.type === 'delete_album') {
              const realAlbumId = albumIdRemap.get(op.albumId) ?? op.albumId;
              if (!realAlbumId.startsWith('offline_album_')) {
                const affectedDocs: PhotoDoc[] = op.affectedPhotoIds
                  .map((pid) => photoIdRemap.get(pid) ?? pid)
                  .filter((pid) => !pid.startsWith('offline_photo_'))
                  .map((pid) => ({
                    id: pid,
                    ownerId: currentUser.uid,
                    title: '',
                    caption: '',
                    albumId: realAlbumId,
                    isFavorite: false,
                    imageData: '',
                    thumbData: '',
                    width: 1,
                    height: 1,
                    originalSize: 0,
                    compressedSize: 0,
                    fileName: '',
                    takenAt: 0,
                    createdAt: null,
                    updatedAt: null,
                  }));
                await deleteDriveAlbumKeepPhotos(realAlbumId, affectedDocs);
              }
              await removeOfflineOp(op.id);
              syncedAny = true;
            }
          } catch (err) {
            if (handleDriveAuthFailure(err)) break;
            // Keep failed op in outbox to retry later
            break;
          }
        }
      } finally {
        syncingRef.current = false;
        setIsSyncingOutbox(false);
        await refreshOfflineStats(currentUser.uid);
        persistVaultSnapshot(currentUser.uid);
      }

      if (syncedAny) {
        showToast('Đã tự động đồng bộ mọi ảnh & thay đổi ngoại tuyến lên Google Drive!', 'success');
      }
      return syncedAny;
    },
    [handleDriveAuthFailure, persistVaultSnapshot, refreshOfflineStats, showToast]
  );

  const loadDriveData = useCallback(
    async (currentUser: User, silent = false) => {
      if (!navigator.onLine || !hasValidAccessToken()) {
        setDriveConnected(false);
        setLoadingData(false);
        return;
      }

      if (!silent) setLoadingData(true);
      try {
        // First push any queued offline changes so cloud reflects latest state
        await syncPendingOfflineOps(currentUser);

        const result = await listDriveVault(currentUser.uid);
        needsConsentRef.current = false;

        // Preserve any still-unsynced offline photos/albums if outbox wasn't fully drained
        const remainingOps = await listOfflineOps(currentUser.uid);
        const pendingUploadsInOutbox = remainingOps.filter(
          (o): o is Extract<OfflineOp, { type: 'upload_photo' }> => o.type === 'upload_photo'
        );
        const pendingLocalPhotos: PhotoDoc[] = pendingUploadsInOutbox.map((op) => ({
          id: op.tempPhotoId,
          ownerId: currentUser.uid,
          title: op.title,
          caption: op.caption,
          albumId: op.albumId,
          isFavorite: false,
          imageData: '',
          thumbData: '',
          width: op.width,
          height: op.height,
          originalSize: op.originalSize,
          compressedSize: op.blob.size,
          fileName: op.fileName,
          takenAt: op.takenAt,
          createdAt: null,
          updatedAt: null,
          pendingSync: true,
        }));

        const mergedPhotos = [...pendingLocalPhotos, ...result.photos];
        setAlbums(result.albums);
        setPhotos(mergedPhotos);
        setMigratedIds(result.migratedIds);
        setDriveQuota(result.quota);
        setDriveConnected(true);
        setHasOfflineVault(true);
        setAuthBanner(null);

        persistVaultSnapshot(currentUser.uid, mergedPhotos, result.albums, result.migratedIds);
        await refreshOfflineStats(currentUser.uid);
      } catch (err) {
        if (!handleDriveAuthFailure(err)) {
          const detail = err instanceof Error ? err.message : String(err);
          setAuthBanner({
            message: `Không thể tải dữ liệu Google Drive (${detail}). Bạn vẫn có thể xem bản lưu ngoại tuyến.`,
            showExternalLink: false,
          });
        }
      } finally {
        setLoadingData(false);
      }
    },
    [handleDriveAuthFailure, persistVaultSnapshot, refreshOfflineStats, syncPendingOfflineOps]
  );

  const lastAutoSyncAtRef = useRef(0);

  // Coordinate automatic PWA Service Worker updates so they apply immediately once idle
  // without ever interrupting an active camera burst, photo edit, collage, or upload.
  useEffect(() => {
    const busy = Boolean(
      cameraOpen ||
        editingPhoto ||
        collageOpen ||
        isSavingUploads ||
        pendingUploads.length > 0 ||
        isSyncingOutbox
    );
    window.__khoAnhBusy = busy;
    if (!busy) {
      window.__khoAnhApplyPendingUpdate?.();
    }
  }, [cameraOpen, editingPhoto, collageOpen, isSavingUploads, pendingUploads.length, isSyncingOutbox]);

  // Automatically sync with Google Drive whenever online + Drive session is active:
  // on reconnect from Airplane Mode, returning to the app, pending offline ops, or every 2 minutes.
  useEffect(() => {
    if (!user || !isOnline || !driveConnected) return;

    const triggerAutoSync = (force = false) => {
      if (!navigator.onLine || !hasValidAccessToken() || syncingRef.current) return;
      const now = Date.now();
      if (!force && now - lastAutoSyncAtRef.current < 15_000) return;
      lastAutoSyncAtRef.current = now;
      void loadDriveData(user, true);
    };

    // Immediate sync when back online or when there are pending offline changes
    triggerAutoSync(pendingOpsCount > 0);

    const onVisibility = () => {
      if (document.visibilityState === 'visible') triggerAutoSync(false);
    };
    const onFocus = () => triggerAutoSync(false);
    const onOnline = () => triggerAutoSync(true);

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') triggerAutoSync(false);
    }, 2 * 60 * 1000);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.clearInterval(intervalId);
    };
  }, [isOnline, user, driveConnected, pendingOpsCount, loadDriveData]);

  // Auth listener: immediately hydrate offline IndexedDB vault so Airplane Mode works instantly!
  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        needsConsentRef.current = false;
        clearAccessToken();
        resetDriveSessionCache();
        clearBlobCache();
        setDriveConnected(false);
        setHasOfflineVault(false);
        setPhotos([]);
        setAlbums([]);
        setDriveQuota(null);
        setPendingOpsCount(0);
        setOfflineCacheBytes(0);
        setLoadingData(false);
        setSelectionMode(false);
        setSelectedIds(new Set());
        return;
      }

      // Immediately hydrate cached metadata & offline outbox (works 100% offline!)
      void (async () => {
        const cached = await loadOfflineVaultMeta(currentUser.uid);
        if (cached) {
          setPhotos(cached.photos);
          setAlbums(cached.albums);
          setMigratedIds(cached.migratedIds);
          setHasOfflineVault(true);
        }
        await refreshOfflineStats(currentUser.uid);

        if (navigator.onLine && hasValidAccessToken()) {
          void loadDriveData(currentUser, Boolean(cached));
        } else {
          setDriveConnected(false);
          setLoadingData(false);
        }
      })();
    });

    return () => {
      unsubAuth();
    };
  }, [clearBlobCache, loadDriveData, refreshOfflineStats]);

  // Authorize Google account + Drive access (fast 1-tap reconnect via login_hint)
  const ensureDriveAuthorized = useCallback(async (): Promise<User | null> => {
    if (!navigator.onLine) {
      showToast('Đang không có mạng — mọi thao tác sẽ tự động lưu ngoại tuyến.', 'neutral');
      return auth.currentUser;
    }

    if (auth.currentUser && hasValidAccessToken()) {
      setDriveConnected(true);
      return auth.currentUser;
    }

    const inApp = detectInAppBrowser();
    if (inApp) {
      setAuthBanner({
        message: `Trình duyệt tích hợp của ${inApp} chặn cửa sổ đăng nhập Google (gây màn hình trắng). Hãy bấm dấu 3 chấm (•••) ở góc trên phải → chọn "Mở bằng Safari" hoặc Chrome.`,
        showExternalLink: true,
      });
      return null;
    }

    setIsSigningIn(true);
    setAuthBanner(null);
    try {
      const existingEmail = auth.currentUser?.email || null;
      const mustPromptConsent = needsConsentRef.current;

      if (auth.currentUser && isGsiClientConfigured()) {
        try {
          await getAccessToken({
            interactive: true,
            prompt: mustPromptConsent ? 'consent' : '',
            hint: existingEmail || undefined,
          });
          needsConsentRef.current = false;
          setDriveConnected(true);
          void loadDriveData(auth.currentUser);
          return auth.currentUser;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          setAuthBanner({
            message: `Chưa cấp quyền Google Drive (${msg}). Vui lòng thử lại.`,
            showExternalLink: isEmbeddedIframe(),
          });
          return null;
        }
      }

      const result = await signInWithGoogle({
        loginHint: existingEmail,
        forceConsent: mustPromptConsent,
        switchAccount: !existingEmail,
      });
      if (!result.user) {
        if (result.errorMessage) {
          setAuthBanner({
            message: result.errorMessage,
            showExternalLink: Boolean(result.needsExternalBrowser || isEmbeddedIframe()),
          });
        }
        return null;
      }

      if (!hasValidAccessToken() && isGsiClientConfigured()) {
        await getAccessToken({
          interactive: true,
          prompt: mustPromptConsent ? 'consent' : '',
          hint: result.user.email || undefined,
        });
      }

      if (!hasValidAccessToken()) {
        needsConsentRef.current = true;
        setAuthBanner({
          message:
            'Bạn chưa tích chọn cấp quyền truy cập Google Drive trong hộp thoại đăng nhập. Vui lòng bấm lại và tích chọn Google Drive để lưu ảnh.',
          showExternalLink: false,
        });
        return null;
      }

      needsConsentRef.current = false;
      setDriveConnected(true);
      void loadDriveData(result.user);
      return result.user;
    } finally {
      setIsSigningIn(false);
    }
  }, [loadDriveData, showToast]);

  // Offline-first image loader: RAM -> IndexedDB (50MB LRU) -> Google Drive API
  const requestLoadPhotoUrl = useCallback(
    async (photoId: string): Promise<string | null> => {
      if (photoUrlsRef.current[photoId]) return photoUrlsRef.current[photoId];
      const existingPromise = inflightLoadsRef.current.get(photoId);
      if (existingPromise) return existingPromise;

      const uid = user?.uid || auth.currentUser?.uid;
      const task = (async () => {
        try {
          // 1. Try local IndexedDB offline cache first (instant, works in Airplane Mode!)
          if (uid) {
            const cachedBlob = await getCachedPhotoBlob(uid, photoId);
            if (cachedBlob) {
              const url = URL.createObjectURL(cachedBlob);
              photoBlobsRef.current.set(photoId, cachedBlob);
              photoUrlsRef.current = { ...photoUrlsRef.current, [photoId]: url };
              setPhotoUrls((prev) => ({ ...prev, [photoId]: url }));
              return url;
            }
          }

          // 2. If offline or Drive not connected, cannot fetch uncached photo from cloud right now
          if (!navigator.onLine || !hasValidAccessToken() || photoId.startsWith('offline_photo_')) {
            return null;
          }

          // 3. Fetch Full HD from Google Drive, cache lean ~60KB copy for future offline viewing
          const blob = await fetchDrivePhotoBlob(photoId);
          const url = URL.createObjectURL(blob);
          photoBlobsRef.current.set(photoId, blob);
          photoUrlsRef.current = { ...photoUrlsRef.current, [photoId]: url };
          setPhotoUrls((prev) => ({ ...prev, [photoId]: url }));

          if (uid) {
            void cachePhotoMediaOffline(uid, photoId, blob).then(async () => {
              const [bytes, cachedIds] = await Promise.all([
                getOfflineCacheUsageBytes(uid),
                listCachedPhotoIds(uid),
              ]);
              setOfflineCacheBytes(bytes);
              setOfflineCachedCount(cachedIds.size);
            });
          }
          return url;
        } catch (err) {
          handleDriveAuthFailure(err);
          return null;
        } finally {
          inflightLoadsRef.current.delete(photoId);
        }
      })();

      inflightLoadsRef.current.set(photoId, task);
      return task;
    },
    // Re-create loader when driveConnected / isOnline / user changes so visible thumbs auto-retry!
    [driveConnected, isOnline, user?.uid, handleDriveAuthFailure]
  );

  // Quietly pre-cache recent Drive photos as compact ~60KB offline previews (within 50MB cap)
  // so turning on Airplane Mode lets the user view their entire gallery without scrolling first.
  useEffect(() => {
    const uid = user?.uid;
    if (!uid || !driveConnected || !isOnline || photos.length === 0) return;

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const cachedIds = await listCachedPhotoIds(uid);
          if (cancelled) return;
          setOfflineCachedCount(cachedIds.size);

          const missing = photosRef.current
            .filter((p) => !p.id.startsWith('offline_photo_') && !cachedIds.has(p.id))
            .slice(0, 160);
          if (missing.length === 0) return;

          setIsPrecachingOffline(true);
          let cachedSoFar = cachedIds.size;

          for (let i = 0; i < missing.length; i += 2) {
            if (cancelled || !navigator.onLine || !hasValidAccessToken()) break;
            const usage = await getOfflineCacheUsageBytes(uid);
            if (usage >= MAX_OFFLINE_CACHE_BYTES * 0.9) break;

            const batch = missing.slice(i, i + 2);
            await Promise.all(
              batch.map(async (photo) => {
                if (cancelled || !navigator.onLine || !hasValidAccessToken()) return;
                try {
                  const blob =
                    photoBlobsRef.current.get(photo.id) || (await fetchDrivePhotoBlob(photo.id));
                  await cachePhotoMediaOffline(uid, photo.id, blob);
                  cachedSoFar += 1;
                } catch {
                  // Skip transient network error and continue
                }
              })
            );

            if (!cancelled) {
              const nextUsage = await getOfflineCacheUsageBytes(uid);
              setOfflineCacheBytes(nextUsage);
              setOfflineCachedCount(Math.min(photosRef.current.length, cachedSoFar));
            }
          }
        } finally {
          if (!cancelled) setIsPrecachingOffline(false);
        }
      })();
    }, 600);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      setIsPrecachingOffline(false);
    };
  }, [user?.uid, driveConnected, isOnline, photos.length]);

  // Queue a photo locally in IndexedDB when offline or Drive token is locked
  const queuePhotoOffline = useCallback(
    async (
      uid: string,
      blob: Blob,
      meta: {
        title: string;
        caption?: string;
        fileName: string;
        width: number;
        height: number;
        takenAt: number;
        originalSize: number;
        albumId: string;
      }
    ): Promise<PhotoDoc> => {
      const tempPhotoId = `offline_photo_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const blobUrl = URL.createObjectURL(blob);

      await cachePhotoMediaOffline(uid, tempPhotoId, blob, {
        pinned: true,
        preserveFullQuality: true,
      });
      await enqueueOfflineOp({
        id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        ownerUid: uid,
        createdAt: Date.now(),
        type: 'upload_photo',
        tempPhotoId,
        albumId: meta.albumId,
        title: meta.title,
        caption: meta.caption || '',
        fileName: meta.fileName,
        width: meta.width,
        height: meta.height,
        takenAt: meta.takenAt,
        originalSize: meta.originalSize,
        blob,
      });

      const localPhoto: PhotoDoc = {
        id: tempPhotoId,
        ownerId: uid,
        title: meta.title,
        caption: meta.caption || '',
        albumId: meta.albumId,
        isFavorite: false,
        imageData: '',
        thumbData: '',
        width: meta.width,
        height: meta.height,
        originalSize: meta.originalSize,
        compressedSize: blob.size,
        fileName: meta.fileName,
        takenAt: meta.takenAt,
        createdAt: null,
        updatedAt: null,
        mimeType: blob.type || 'image/jpeg',
        pendingSync: true,
      };

      photoBlobsRef.current.set(tempPhotoId, blob);
      photoUrlsRef.current = { ...photoUrlsRef.current, [tempPhotoId]: blobUrl };
      setPhotoUrls((prev) => ({ ...prev, [tempPhotoId]: blobUrl }));
      const nextPhotos = [localPhoto, ...photosRef.current];
      setPhotos(nextPhotos);
      setHasOfflineVault(true);
      persistVaultSnapshot(uid, nextPhotos);
      await refreshOfflineStats(uid);
      return localPhoto;
    },
    [persistVaultSnapshot, refreshOfflineStats]
  );

  const handleFilesSelected = useCallback(
    async (fileList: FileList | File[] | null) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList).slice(0, 30);
      setIsProcessingFiles(true);
      const processed: ProcessedImage[] = [];
      let failedCount = 0;

      const CHUNK_SIZE = 3;
      for (let i = 0; i < files.length; i += CHUNK_SIZE) {
        const chunk = files.slice(i, i + CHUNK_SIZE);
        const results = await Promise.allSettled(
          chunk.map(async (f) => ({ file: f, item: await processPhonePhoto(f, qualityMode) }))
        );
        for (const r of results) {
          if (r.status === 'fulfilled') {
            pendingRawFilesRef.current.set(r.value.item.localId, r.value.file);
            processed.push(r.value.item);
          } else {
            failedCount += 1;
          }
        }
      }

      setIsProcessingFiles(false);

      if (processed.length > 0) {
        setPendingUploads((prev) => [...prev, ...processed]);
      }
      if (failedCount > 0) {
        showToast(
          `Không thể xử lý ${failedCount} tệp (chỉ hỗ trợ ảnh JPG, PNG, WebP).`,
          'error'
        );
      }
    },
    [qualityMode, showToast]
  );

  const handleChangeQualityMode = useCallback(
    async (nextMode: PhotoQualityMode) => {
      if (nextMode === qualityMode) return;
      setQualityMode(nextMode);
      if (pendingUploads.length === 0) return;

      setIsProcessingFiles(true);
      try {
        const updated = await Promise.all(
          pendingUploads.map(async (existing) => {
            const rawFile = pendingRawFilesRef.current.get(existing.localId);
            if (!rawFile) return existing;
            const reprocessed = await processPhonePhoto(rawFile, nextMode);
            pendingRawFilesRef.current.delete(existing.localId);
            pendingRawFilesRef.current.set(reprocessed.localId, rawFile);
            return {
              ...reprocessed,
              title: existing.title,
              caption: existing.caption,
            };
          })
        );
        setPendingUploads(updated);
      } finally {
        setIsProcessingFiles(false);
      }
    },
    [pendingUploads, qualityMode]
  );

  const savePhotoItems = useCallback(
    async (
      itemsToSave: ProcessedImage[],
      albumId: string,
      options?: { isQuickCapture?: boolean }
    ) => {
      if (itemsToSave.length === 0) return;
      setAuthBanner(null);

      // Offline or Drive not unlocked yet (but user is signed in): save immediately to local outbox!
      if (auth.currentUser && (!navigator.onLine || !hasValidAccessToken())) {
        const uid = auth.currentUser.uid;
        setIsSavingUploads(true);
        setSaveProgress({ current: 0, total: itemsToSave.length });
        try {
          let count = 0;
          for (const item of itemsToSave) {
            const blob = dataUrlToBlobFast(item.imageData);
            await queuePhotoOffline(uid, blob, {
              title: item.title.trim().slice(0, 90),
              caption: item.caption.trim().slice(0, 500),
              fileName: item.fileName,
              width: item.width,
              height: item.height,
              takenAt: item.takenAt,
              originalSize: item.originalSize,
              albumId,
            });
            pendingRawFilesRef.current.delete(item.localId);
            count += 1;
            setSaveProgress({ current: count, total: itemsToSave.length });
          }
          if (!options?.isQuickCapture) {
            pendingRawFilesRef.current.clear();
            setPendingUploads([]);
          }
          showToast(
            `Đã lưu tạm ${count} ảnh (ngoại tuyến). Sẽ tự đồng bộ lên Google Drive khi có mạng!`,
            'success'
          );
        } finally {
          setIsSavingUploads(false);
          setSaveProgress(null);
        }
        return;
      }

      const currentUser = await ensureDriveAuthorized();
      if (!currentUser) {
        if (options?.isQuickCapture) {
          setPendingUploads((prev) => [...prev, ...itemsToSave]);
        }
        return;
      }

      setIsSavingUploads(true);
      const total = itemsToSave.length;
      setSaveProgress({ current: 0, total });

      let savedCount = 0;
      let lastErrorDetail = '';
      const failedItems: ProcessedImage[] = [];
      const CONCURRENCY = 3;

      const uploadOne = async (item: ProcessedImage): Promise<boolean> => {
        try {
          const { photo, blobUrl } = await uploadPhotoToDrive(item, currentUser.uid, albumId);
          const blob = dataUrlToBlobFast(item.imageData);
          photoBlobsRef.current.set(photo.id, blob);
          photoUrlsRef.current = { ...photoUrlsRef.current, [photo.id]: blobUrl };
          setPhotoUrls((prev) => ({ ...prev, [photo.id]: blobUrl }));
          const nextPhotos = [photo, ...photosRef.current];
          setPhotos(nextPhotos);
          persistVaultSnapshot(currentUser.uid, nextPhotos);
          void cachePhotoMediaOffline(currentUser.uid, photo.id, blob).then(() => {
            void getOfflineCacheUsageBytes(currentUser.uid).then(setOfflineCacheBytes);
          });
          pendingRawFilesRef.current.delete(item.localId);
          savedCount += 1;
          setSaveProgress({ current: savedCount, total });
          return true;
        } catch (err) {
          failedItems.push(item);
          handleDriveAuthFailure(err);
          lastErrorDetail = err instanceof Error ? err.message : String(err);
          return false;
        }
      };

      try {
        for (let i = 0; i < itemsToSave.length; i += CONCURRENCY) {
          const chunk = itemsToSave.slice(i, i + CONCURRENCY);
          const results = await Promise.all(chunk.map((item) => uploadOne(item)));
          if (results.every((ok) => !ok)) {
            for (let j = i + CONCURRENCY; j < itemsToSave.length; j += 1) {
              failedItems.push(itemsToSave[j]);
            }
            break;
          }
        }

        if (failedItems.length === 0) {
          if (!options?.isQuickCapture) {
            pendingRawFilesRef.current.clear();
            setPendingUploads([]);
          }
          showToast(
            options?.isQuickCapture
              ? 'Đã lưu ảnh Full HD vào Google Drive của bạn!'
              : `Đã lưu ${savedCount} ảnh Full HD lên Google Drive! Bạn có thể xóa ảnh gốc trong máy để tiết kiệm bộ nhớ.`,
            'success'
          );
        } else {
          setPendingUploads((prev) =>
            options?.isQuickCapture ? [...prev, ...failedItems] : failedItems
          );
          setAuthBanner({
            message:
              savedCount > 0
                ? `Đã lưu ${savedCount}/${total} ảnh lên Google Drive. Còn ${failedItems.length} ảnh gặp lỗi (${lastErrorDetail}).`
                : `Không thể tải ảnh lên Google Drive (${lastErrorDetail}). Vui lòng kiểm tra kết nối và thử lại.`,
            showExternalLink: false,
          });
        }
      } finally {
        setIsSavingUploads(false);
        setSaveProgress(null);
      }
    },
    [ensureDriveAuthorized, handleDriveAuthFailure, persistVaultSnapshot, queuePhotoOffline, showToast]
  );

  const handleSaveUploads = async (albumId: string) => {
    await savePhotoItems(pendingUploads, albumId);
  };

  const handleCameraCapture = useCallback(
    async (fileList: FileList | null) => {
      if (!fileList || fileList.length === 0) return;
      const files = Array.from(fileList).slice(0, 10);
      setIsProcessingFiles(true);
      const processed: ProcessedImage[] = [];
      let failedCount = 0;

      for (const f of files) {
        try {
          const item = await processPhonePhoto(f, qualityMode);
          pendingRawFilesRef.current.set(item.localId, f);
          processed.push(item);
        } catch {
          failedCount += 1;
        }
      }

      setIsProcessingFiles(false);

      if (failedCount > 0) {
        showToast(`Không thể xử lý ${failedCount} ảnh vừa chụp.`, 'error');
      }
      if (processed.length === 0) return;

      if (auth.currentUser) {
        const targetAlbumId =
          activeTab !== 'all' && activeTab !== 'favorites' ? activeTab : '';
        await savePhotoItems(processed, targetAlbumId, { isQuickCapture: true });
      } else {
        setPendingUploads((prev) => [...prev, ...processed]);
      }
    },
    [activeTab, qualityMode, savePhotoItems, showToast]
  );

  const drainBurstQueue = useCallback(() => {
    const MAX_CONCURRENT = 3;
    while (activeBurstWorkersRef.current < MAX_CONCURRENT && burstQueueRef.current.length > 0) {
      const task = burstQueueRef.current.shift();
      if (!task) break;
      activeBurstWorkersRef.current += 1;

      void (async () => {
        try {
          if (isLiveDriveReady()) {
            const { photo, blobUrl } = await uploadBlobToDrive(
              task.shot.blob,
              {
                title: task.shot.title,
                fileName: task.shot.fileName,
                width: task.shot.width,
                height: task.shot.height,
                takenAt: task.shot.takenAt,
                originalSize: task.shot.blob.size,
              },
              task.ownerUid,
              task.albumId.startsWith('offline_album_') ? '' : task.albumId
            );
            URL.revokeObjectURL(task.shot.previewUrl);
            photoBlobsRef.current.set(photo.id, task.shot.blob);
            photoUrlsRef.current = { ...photoUrlsRef.current, [photo.id]: blobUrl };
            setPhotoUrls((prev) => ({ ...prev, [photo.id]: blobUrl }));
            const nextPhotos = [photo, ...photosRef.current];
            setPhotos(nextPhotos);
            persistVaultSnapshot(task.ownerUid, nextPhotos);
            void cachePhotoMediaOffline(task.ownerUid, photo.id, task.shot.blob).then(() => {
              void getOfflineCacheUsageBytes(task.ownerUid).then(setOfflineCacheBytes);
            });
            setBurstStats((prev) => ({ ...prev, uploaded: prev.uploaded + 1 }));
          } else {
            // Save seamlessly offline into IndexedDB outbox for auto-sync later!
            URL.revokeObjectURL(task.shot.previewUrl);
            await queuePhotoOffline(task.ownerUid, task.shot.blob, {
              title: task.shot.title,
              fileName: task.shot.fileName,
              width: task.shot.width,
              height: task.shot.height,
              takenAt: task.shot.takenAt,
              originalSize: task.shot.blob.size,
              albumId: task.albumId,
            });
            setBurstStats((prev) => ({ ...prev, uploaded: prev.uploaded + 1 }));
          }
        } catch (err) {
          // If online upload dropped mid-shot, fall back to offline queue so NO photo is ever lost!
          URL.revokeObjectURL(task.shot.previewUrl);
          try {
            await queuePhotoOffline(task.ownerUid, task.shot.blob, {
              title: task.shot.title,
              fileName: task.shot.fileName,
              width: task.shot.width,
              height: task.shot.height,
              takenAt: task.shot.takenAt,
              originalSize: task.shot.blob.size,
              albumId: task.albumId,
            });
            setBurstStats((prev) => ({ ...prev, uploaded: prev.uploaded + 1 }));
          } catch {
            setBurstStats((prev) => ({ ...prev, failed: prev.failed + 1 }));
          }
          handleDriveAuthFailure(err);
        } finally {
          activeBurstWorkersRef.current -= 1;
          drainBurstQueue();
        }
      })();
    }
  }, [handleDriveAuthFailure, isLiveDriveReady, persistVaultSnapshot, queuePhotoOffline]);

  const handleBurstShotCaptured = useCallback(
    (shot: CapturedBurstShot) => {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        URL.revokeObjectURL(shot.previewUrl);
        showToast('Vui lòng đăng nhập Google trước khi chụp.', 'error');
        return;
      }
      const targetAlbumId =
        activeTab !== 'all' && activeTab !== 'favorites' ? activeTab : '';
      burstQueueRef.current.push({ shot, ownerUid: currentUser.uid, albumId: targetAlbumId });
      setBurstStats((prev) => ({ ...prev, queued: prev.queued + 1 }));
      drainBurstQueue();
    },
    [activeTab, drainBurstQueue, showToast]
  );

  const handleOpenCamera = useCallback(async () => {
    // Allow opening continuous camera immediately even offline if already signed in!
    if (!auth.currentUser) {
      const currentUser = await ensureDriveAuthorized();
      if (!currentUser) return;
    }
    if (burstQueueRef.current.length === 0 && activeBurstWorkersRef.current === 0) {
      setBurstStats({ queued: 0, uploaded: 0, failed: 0 });
    }
    setCameraOpen(true);
  }, [ensureDriveAuthorized]);

  const handleSaveDerivedPhoto = useCallback(
    async (
      blob: Blob,
      meta: { width: number; height: number; title: string },
      albumId: string,
      successText: string
    ) => {
      const uid = auth.currentUser?.uid;
      if (!uid) return;

      const takenAt = Date.now();
      if (!isLiveDriveReady()) {
        await queuePhotoOffline(uid, blob, {
          title: meta.title,
          fileName: `edit_${takenAt}.jpg`,
          width: meta.width,
          height: meta.height,
          takenAt,
          originalSize: blob.size,
          albumId,
        });
        showToast('Đã lưu ảnh (ngoại tuyến). Sẽ tự đồng bộ lên Google Drive khi có mạng!', 'success');
        return;
      }

      try {
        const { photo, blobUrl } = await uploadBlobToDrive(
          blob,
          {
            title: meta.title,
            fileName: `edit_${takenAt}.jpg`,
            width: meta.width,
            height: meta.height,
            takenAt,
            originalSize: blob.size,
          },
          uid,
          albumId.startsWith('offline_album_') ? '' : albumId
        );
        photoBlobsRef.current.set(photo.id, blob);
        photoUrlsRef.current = { ...photoUrlsRef.current, [photo.id]: blobUrl };
        setPhotoUrls((prev) => ({ ...prev, [photo.id]: blobUrl }));
        const nextPhotos = [photo, ...photosRef.current];
        setPhotos(nextPhotos);
        persistVaultSnapshot(uid, nextPhotos);
        void cachePhotoMediaOffline(uid, photo.id, blob).then(() => {
          void getOfflineCacheUsageBytes(uid).then(setOfflineCacheBytes);
        });
        showToast(successText, 'success');
      } catch (err) {
        // Fallback to offline queue so user's edit/collage work is NEVER lost!
        await queuePhotoOffline(uid, blob, {
          title: meta.title,
          fileName: `edit_${takenAt}.jpg`,
          width: meta.width,
          height: meta.height,
          takenAt,
          originalSize: blob.size,
          albumId,
        });
        handleDriveAuthFailure(err);
        showToast('Đã lưu tạm vào máy — sẽ tự đồng bộ lên Google Drive khi kết nối lại.', 'neutral');
      }
    },
    [handleDriveAuthFailure, isLiveDriveReady, persistVaultSnapshot, queuePhotoOffline, showToast]
  );

  const handleToggleFavorite = async (photo: PhotoDoc) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    const nextFav = !photo.isFavorite;
    const nextPhotos = photosRef.current.map((p) =>
      p.id === photo.id ? { ...p, isFavorite: nextFav } : p
    );
    setPhotos(nextPhotos);
    persistVaultSnapshot(uid, nextPhotos);

    if (isLiveDriveReady() && !photo.id.startsWith('offline_photo_')) {
      try {
        await updateDrivePhoto(photo, { isFavorite: nextFav });
        return;
      } catch (err) {
        handleDriveAuthFailure(err);
      }
    }

    await enqueueOfflineOp({
      id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ownerUid: uid,
      createdAt: Date.now(),
      type: 'update_photo',
      photoId: photo.id,
      prevAlbumId: photo.albumId,
      patch: { isFavorite: nextFav },
    });
    await refreshOfflineStats(uid);
  };

  const handleUpdatePhoto = async (
    photo: PhotoDoc,
    patch: { title: string; caption: string; albumId: string }
  ) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    const executeUpdate = async () => {
      const nextPhotos = photosRef.current.map((p) =>
        p.id === photo.id ? { ...p, ...patch } : p
      );
      setPhotos(nextPhotos);
      persistVaultSnapshot(uid, nextPhotos);

      if (
        isLiveDriveReady() &&
        !photo.id.startsWith('offline_photo_') &&
        !patch.albumId.startsWith('offline_album_')
      ) {
        await updateDrivePhoto(photo, patch);
        showToast('Đã cập nhật thông tin ảnh trên Google Drive.', 'success');
      } else {
        await enqueueOfflineOp({
          id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ownerUid: uid,
          createdAt: Date.now(),
          type: 'update_photo',
          photoId: photo.id,
          prevAlbumId: photo.albumId,
          patch,
        });
        await refreshOfflineStats(uid);
        showToast('Đã lưu thay đổi (sẽ đồng bộ lên Google Drive khi có mạng).', 'success');
      }
    };

    if (patch.albumId !== photo.albumId) {
      const targetAlbumName = patch.albumId
        ? albums.find((a) => a.id === patch.albumId)?.name || 'Album'
        : 'Thư mục chính (Kho Ảnh)';
      setConfirmRequest({
        title: 'Chuyển ảnh sang album khác',
        actionLabel: 'Di chuyển tệp trên Google Drive',
        targetName: `"${photo.title || photo.fileName}" → ${targetAlbumName}`,
        affectedCount: 1,
        description: 'Ảnh sẽ được chuyển sang thư mục album mới trong Google Drive của bạn.',
        tone: 'neutral',
        onConfirm: executeUpdate,
      });
      return;
    }

    try {
      await executeUpdate();
    } catch (err) {
      if (!handleDriveAuthFailure(err)) {
        showToast('Không thể cập nhật ảnh.', 'error');
      }
    }
  };

  const handleRequestDeletePhoto = (photo: PhotoDoc) => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    setConfirmRequest({
      title: 'Xóa ảnh khỏi Kho Ảnh',
      actionLabel: 'Xóa vĩnh viễn tệp ảnh',
      targetName: photo.title || photo.fileName,
      affectedCount: 1,
      description: 'Tệp ảnh này sẽ bị xóa khỏi kho ảnh và đồng bộ xóa trên Google Drive của bạn.',
      tone: 'danger',
      onConfirm: async () => {
        if (isLiveDriveReady() && !photo.id.startsWith('offline_photo_')) {
          await deleteDriveFile(photo.id);
        } else {
          // If it was an unsynced offline photo, remove its pending upload op; else queue delete
          const ops = await listOfflineOps(uid);
          const pendingUpload = ops.find(
            (o) => o.type === 'upload_photo' && o.tempPhotoId === photo.id
          );
          if (pendingUpload) {
            await removeOfflineOp(pendingUpload.id);
          } else {
            await enqueueOfflineOp({
              id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              ownerUid: uid,
              createdAt: Date.now(),
              type: 'delete_photo',
              photoId: photo.id,
            });
          }
        }

        const existingUrl = photoUrlsRef.current[photo.id];
        if (existingUrl) {
          URL.revokeObjectURL(existingUrl);
          const next = { ...photoUrlsRef.current };
          delete next[photo.id];
          photoUrlsRef.current = next;
          setPhotoUrls(next);
        }
        photoBlobsRef.current.delete(photo.id);
        await deleteCachedPhotoMedia(uid, photo.id);

        const nextPhotos = photosRef.current.filter((p) => p.id !== photo.id);
        setPhotos(nextPhotos);
        persistVaultSnapshot(uid, nextPhotos);
        await refreshOfflineStats(uid);
        setLightboxPhotoId((curr) => (curr === photo.id ? null : curr));
        showToast('Đã xóa ảnh.', 'neutral');
      },
    });
  };

  const handleDownloadPhoto = async (photo: PhotoDoc) => {
    const uid = auth.currentUser?.uid;
    try {
      let blob = photoBlobsRef.current.get(photo.id);
      if (!blob && isLiveDriveReady() && !photo.id.startsWith('offline_photo_')) {
        blob = await fetchDrivePhotoBlob(photo.id);
        photoBlobsRef.current.set(photo.id, blob);
      }
      if (!blob && uid) {
        blob = (await getCachedPhotoBlob(uid, photo.id)) || undefined;
      }
      if (!blob) {
        showToast('Ảnh này chưa có trong bộ nhớ đệm — hãy kết nối mạng để tải bản HD.', 'error');
        return;
      }
      await saveBlobToDevice(blob, photo.fileName, photo.title);
    } catch (err) {
      if (!handleDriveAuthFailure(err)) {
        showToast('Không thể tải ảnh HD về máy lúc này.', 'error');
      }
    }
  };

  const handleSaveAlbum = async ({ name, color }: { name: string; color: string }) => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      const u = await ensureDriveAuthorized();
      if (!u) return;
    }
    const activeUid = auth.currentUser?.uid;
    if (!activeUid) return;

    setIsSavingAlbum(true);
    try {
      if (editingAlbum) {
        const nextAlbums = albumsRef.current.map((a) =>
          a.id === editingAlbum.id ? { ...a, name, color } : a
        );
        setAlbums(nextAlbums);
        persistVaultSnapshot(activeUid, undefined, nextAlbums);

        if (isLiveDriveReady() && !editingAlbum.id.startsWith('offline_album_')) {
          await updateDriveAlbum(editingAlbum.id, name, color);
          showToast(`Đã cập nhật album "${name}".`, 'success');
        } else {
          await enqueueOfflineOp({
            id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            ownerUid: activeUid,
            createdAt: Date.now(),
            type: 'update_album',
            albumId: editingAlbum.id,
            name,
            color,
          });
          await refreshOfflineStats(activeUid);
          showToast(`Đã lưu album "${name}" (sẽ đồng bộ khi có mạng).`, 'success');
        }
      } else if (isLiveDriveReady()) {
        const created = await createDriveAlbum(activeUid, name, color);
        const nextAlbums = [...albumsRef.current, created];
        setAlbums(nextAlbums);
        persistVaultSnapshot(activeUid, undefined, nextAlbums);
        setActiveTab(created.id);
        showToast(`Đã tạo thư mục album "${name}" trên Google Drive.`, 'success');
      } else {
        const tempAlbumId = `offline_album_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const localAlbum: AlbumDoc = {
          id: tempAlbumId,
          ownerId: activeUid,
          name,
          color,
          createdAt: null,
          updatedAt: null,
        };
        const nextAlbums = [...albumsRef.current, localAlbum];
        setAlbums(nextAlbums);
        persistVaultSnapshot(activeUid, undefined, nextAlbums);
        await enqueueOfflineOp({
          id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          ownerUid: activeUid,
          createdAt: Date.now(),
          type: 'create_album',
          tempAlbumId,
          name,
          color,
        });
        await refreshOfflineStats(activeUid);
        setActiveTab(tempAlbumId);
        showToast(`Đã tạo album "${name}" (sẽ tự đồng bộ lên Drive khi có mạng).`, 'success');
      }
      setAlbumModalOpen(false);
      setEditingAlbum(null);
    } catch (err) {
      if (!handleDriveAuthFailure(err)) {
        showToast('Không thể lưu album. Vui lòng thử lại.', 'error');
      }
    } finally {
      setIsSavingAlbum(false);
    }
  };

  const handleRequestDeleteAlbum = async (albumId: string) => {
    const uid = auth.currentUser?.uid;
    const targetAlbum = albums.find((a) => a.id === albumId);
    if (!uid || !targetAlbum) return;
    const affectedPhotos = photos.filter((p) => p.albumId === albumId);

    setConfirmRequest({
      title: 'Xóa album',
      actionLabel: 'Xóa thư mục album (giữ lại ảnh bên trong)',
      targetName: targetAlbum.name,
      affectedCount: 1 + affectedPhotos.length,
      description:
        affectedPhotos.length > 0
          ? `${affectedPhotos.length} ảnh bên trong sẽ được chuyển về thư mục chính "Kho Ảnh" trước khi xóa album.`
          : 'Thư mục album trống này sẽ bị xóa khỏi kho ảnh.',
      tone: 'danger',
      onConfirm: async () => {
        if (isLiveDriveReady() && !albumId.startsWith('offline_album_')) {
          await deleteDriveAlbumKeepPhotos(albumId, affectedPhotos);
        } else {
          await enqueueOfflineOp({
            id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            ownerUid: uid,
            createdAt: Date.now(),
            type: 'delete_album',
            albumId,
            affectedPhotoIds: affectedPhotos.map((p) => p.id),
          });
        }

        const nextAlbums = albumsRef.current.filter((a) => a.id !== albumId);
        const nextPhotos = photosRef.current.map((p) =>
          p.albumId === albumId ? { ...p, albumId: '' } : p
        );
        setAlbums(nextAlbums);
        setPhotos(nextPhotos);
        persistVaultSnapshot(uid, nextPhotos, nextAlbums);
        await refreshOfflineStats(uid);
        if (activeTab === albumId) setActiveTab('all');
        setAlbumModalOpen(false);
        setEditingAlbum(null);
        showToast('Đã xóa album (ảnh bên trong vẫn được giữ lại).', 'neutral');
      },
    });
  };

  const toggleSelectPhoto = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRequestBatchMoveAlbum = (targetAlbumId: string) => {
    const uid = auth.currentUser?.uid;
    if (!uid || selectedIds.size === 0) return;
    const movedPhotos = photos.filter((p) => selectedIds.has(p.id));
    const targetName = targetAlbumId
      ? albums.find((a) => a.id === targetAlbumId)?.name || 'Album'
      : 'Thư mục chính (Kho Ảnh)';

    setConfirmRequest({
      title: 'Chuyển nhiều ảnh sang album',
      actionLabel: 'Di chuyển tệp ảnh',
      targetName: `${movedPhotos.length} ảnh → ${targetName}`,
      affectedCount: movedPhotos.length,
      description: `Tất cả ${movedPhotos.length} ảnh đã chọn sẽ được chuyển sang thư mục "${targetName}".`,
      tone: 'neutral',
      onConfirm: async () => {
        for (const p of movedPhotos) {
          if (
            isLiveDriveReady() &&
            !p.id.startsWith('offline_photo_') &&
            !targetAlbumId.startsWith('offline_album_')
          ) {
            await updateDrivePhoto(p, { albumId: targetAlbumId });
          } else {
            await enqueueOfflineOp({
              id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
              ownerUid: uid,
              createdAt: Date.now(),
              type: 'update_photo',
              photoId: p.id,
              prevAlbumId: p.albumId,
              patch: { albumId: targetAlbumId },
            });
          }
        }
        const movedIdSet = new Set(movedPhotos.map((p) => p.id));
        const nextPhotos = photosRef.current.map((p) =>
          movedIdSet.has(p.id) ? { ...p, albumId: targetAlbumId } : p
        );
        setPhotos(nextPhotos);
        persistVaultSnapshot(uid, nextPhotos);
        await refreshOfflineStats(uid);
        showToast(`Đã chuyển ${movedPhotos.length} ảnh vào "${targetName}".`, 'success');
        setSelectedIds(new Set());
        setSelectionMode(false);
      },
    });
  };

  const handleRequestBatchDelete = () => {
    const uid = auth.currentUser?.uid;
    if (!uid || selectedIds.size === 0) return;
    const targetIds = Array.from(selectedIds);
    setConfirmRequest({
      title: 'Xóa nhiều ảnh',
      actionLabel: 'Xóa vĩnh viễn các tệp ảnh đã chọn',
      targetName: `${targetIds.length} ảnh trong Kho Ảnh`,
      affectedCount: targetIds.length,
      description: `Cả ${targetIds.length} ảnh đã chọn sẽ bị xóa khỏi kho ảnh và đồng bộ xóa trên Google Drive.`,
      tone: 'danger',
      onConfirm: async () => {
        const ops = await listOfflineOps(uid);
        for (const id of targetIds) {
          if (isLiveDriveReady() && !id.startsWith('offline_photo_')) {
            await deleteDriveFile(id);
          } else {
            const pendingUpload = ops.find(
              (o) => o.type === 'upload_photo' && o.tempPhotoId === id
            );
            if (pendingUpload) {
              await removeOfflineOp(pendingUpload.id);
            } else {
              await enqueueOfflineOp({
                id: `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
                ownerUid: uid,
                createdAt: Date.now(),
                type: 'delete_photo',
                photoId: id,
              });
            }
          }
          const existingUrl = photoUrlsRef.current[id];
          if (existingUrl) {
            URL.revokeObjectURL(existingUrl);
            delete photoUrlsRef.current[id];
          }
          photoBlobsRef.current.delete(id);
          await deleteCachedPhotoMedia(uid, id);
        }
        const deletedSet = new Set(targetIds);
        setPhotoUrls({ ...photoUrlsRef.current });
        const nextPhotos = photosRef.current.filter((p) => !deletedSet.has(p.id));
        setPhotos(nextPhotos);
        persistVaultSnapshot(uid, nextPhotos);
        await refreshOfflineStats(uid);
        showToast(`Đã xóa ${targetIds.length} ảnh.`, 'neutral');
        setSelectedIds(new Set());
        setSelectionMode(false);
      },
    });
  };

  const executeConfirmedAction = async () => {
    if (!confirmRequest) return;
    setConfirmBusy(true);
    try {
      await confirmRequest.onConfirm();
      setConfirmRequest(null);
    } catch (err) {
      setConfirmRequest(null);
      if (!handleDriveAuthFailure(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        showToast(`Thao tác không thành công (${msg}).`, 'error');
      }
    } finally {
      setConfirmBusy(false);
    }
  };

  const handleClearOfflineCache = async () => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    await clearEvictableMediaCache(uid);
    await refreshOfflineStats(uid);
    showToast('Đã dọn sạch bộ nhớ đệm ảnh trên điện thoại!', 'success');
  };

  // Derived filtered & sorted photos
  const albumMap = useMemo(() => {
    const map = new Map<string, AlbumDoc>();
    for (const a of albums) map.set(a.id, a);
    return map;
  }, [albums]);

  const favoriteCount = useMemo(
    () => photos.filter((p) => p.isFavorite).length,
    [photos]
  );

  const albumCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of photos) {
      if (p.albumId) {
        counts.set(p.albumId, (counts.get(p.albumId) ?? 0) + 1);
      }
    }
    return counts;
  }, [photos]);

  const filteredPhotos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return photos
      .filter((p) => {
        if (activeTab === 'favorites' && !p.isFavorite) return false;
        if (activeTab !== 'all' && activeTab !== 'favorites' && p.albumId !== activeTab) {
          return false;
        }
        if (q) {
          const hay = `${p.title} ${p.caption} ${p.fileName}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortOrder === 'oldest') return a.takenAt - b.takenAt;
        if (sortOrder === 'largest') return b.compressedSize - a.compressedSize;
        return b.takenAt - a.takenAt;
      });
  }, [photos, activeTab, searchQuery, sortOrder]);

  const groupedByDate = useMemo(() => {
    const groups: { label: string; items: PhotoDoc[] }[] = [];
    const indexByLabel = new Map<string, number>();
    for (const photo of filteredPhotos) {
      const label = formatDateGroup(photo.takenAt);
      const existingIdx = indexByLabel.get(label);
      if (existingIdx !== undefined) {
        groups[existingIdx].items.push(photo);
      } else {
        indexByLabel.set(label, groups.length);
        groups.push({ label, items: [photo] });
      }
    }
    return groups;
  }, [filteredPhotos]);

  const lightboxIndex = useMemo(() => {
    if (!lightboxPhotoId) return -1;
    return filteredPhotos.findIndex((p) => p.id === lightboxPhotoId);
  }, [filteredPhotos, lightboxPhotoId]);

  const totalSavedBytes = useMemo(
    () => photos.reduce((sum, p) => sum + p.compressedSize, 0),
    [photos]
  );

  const activeAlbum =
    activeTab !== 'all' && activeTab !== 'favorites' ? albumMap.get(activeTab) ?? null : null;

  // Show full interactive gallery immediately whenever signed in & either Drive connected OR offline cache exists OR offline!
  const isGalleryVisible = Boolean(user && (driveConnected || hasOfflineVault || !isOnline));

  return (
    <div
      className="min-h-dvh flex flex-col bg-[#F8F7F4] text-[#141413] pb-24 sm:pb-12"
      onDragOver={(e) => {
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        void handleFilesSelected(e.dataTransfer.files);
      }}
    >
      {/* Hidden native inputs for fallback camera & multi-photo library */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          void handleCameraCapture(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          void handleFilesSelected(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Drag & drop overlay */}
      {isDragging && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#141413]/75 backdrop-blur-xs p-6 pointer-events-none">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-white/70 bg-white/10 px-10 py-12 text-white">
            <Upload className="h-12 w-12" />
            <p className="text-lg font-semibold">Thả ảnh vào đây để lưu</p>
            <p className="text-sm text-white/75">Hỗ trợ tải nhiều ảnh Full HD (cả khi ngoại tuyến)</p>
          </div>
        </div>
      )}

      {/* Top Sticky Header */}
      <header className="sticky top-0 z-30 border-b border-[#E8E5DF] bg-[#F8F7F4]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 h-16">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#141413] text-white shadow-xs">
              <Camera className="h-4.5 w-4.5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-bold tracking-tight text-[#141413] leading-tight">
                Kho Ảnh
              </h1>
              <p className="hidden sm:block text-[11px] text-[#787670] leading-tight">
                {isGalleryVisible
                  ? `${photos.length} ảnh (${formatBytes(totalSavedBytes)})${
                      driveQuota
                        ? ` • Drive ${formatBytes(driveQuota.usageBytes)} / ${formatBytes(driveQuota.limitBytes)}`
                        : !isOnline
                        ? ' • Ngoại tuyến'
                        : ''
                    }`
                  : 'Lưu ảnh Full HD riêng tư • Dùng được cả khi không có mạng'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Install PWA button */}
            {!isStandalone && (
              <button
                type="button"
                onClick={async () => {
                  if (deferredInstallPrompt) {
                    await deferredInstallPrompt.prompt();
                    await deferredInstallPrompt.userChoice;
                    setDeferredInstallPrompt(null);
                  } else {
                    setInstallModalOpen(true);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#DDD9D0] bg-white px-2.5 sm:px-3 py-2 text-xs font-semibold text-[#141413] hover:bg-[#F1EFEA] transition-colors"
                title="Cài biểu tượng ra màn hình chính"
              >
                <Smartphone className="h-3.5 w-3.5 text-[#D95D39]" />
                <span>Cài app</span>
              </button>
            )}

            {/* Desktop primary capture & upload buttons */}
            <button
              type="button"
              onClick={() => void handleOpenCamera()}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl border border-[#DDD9D0] bg-white px-3.5 py-2 text-xs font-semibold text-[#141413] hover:bg-[#F1EFEA] transition-colors"
            >
              <Camera className="h-4 w-4 text-[#D95D39]" />
              <span>Chụp ảnh</span>
            </button>
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="hidden sm:inline-flex items-center gap-1.5 rounded-xl bg-[#141413] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2A2A28] transition-colors shadow-xs"
            >
              <ImagePlus className="h-4 w-4" />
              <span>Tải ảnh lên</span>
            </button>

            {/* Account button */}
            {authReady && user ? (
              <div className="flex items-center gap-2 pl-1">
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || 'Tài khoản'}
                    referrerPolicy="no-referrer"
                    className="h-8 w-8 rounded-full border border-[#DDD9D0] object-cover"
                  />
                ) : (
                  <div className="flex h-8 w-8 items-center justify-center rounded-full bg-[#141413] text-xs font-semibold text-white">
                    {(user.displayName || user.email || 'U').charAt(0).toUpperCase()}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => void signOutUser()}
                  className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#DDD9D0] bg-white px-2.5 text-xs font-medium text-[#575652] hover:bg-[#F1EFEA] transition-colors"
                  title="Đăng xuất"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span className="hidden md:inline">Đăng xuất</span>
                </button>
              </div>
            ) : (
              <GoogleAuthorizeButton
                compact
                loading={isSigningIn}
                label="Đăng nhập"
                onClick={() => void ensureDriveAuthorized()}
              />
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6 pt-5 space-y-4">
        {/* Offline status strip (reassuring — everything still works!) */}
        {!isOnline && (
          <div
            role="status"
            className="flex items-start gap-3 rounded-2xl border border-[#E5D5C5] bg-[#FFFBF5] px-4 py-3 text-xs sm:text-sm text-[#5C3A1E] shadow-2xs"
          >
            <WifiOff className="h-4 w-4 text-[#D95D39] shrink-0 mt-0.5" />
            <p>
              <strong>Chế độ ngoại tuyến đang bật.</strong> Bạn vẫn xem ảnh, chụp liên tục, chỉnh sửa, ghép ảnh và tạo album bình thường
              {pendingOpsCount > 0 ? ` — hiện có ${pendingOpsCount} thay đổi chờ tự đồng bộ khi có mạng.` : '.'}
            </p>
          </div>
        )}

        {/* Show Drive Sync banner only when unsynced local changes are waiting for Drive unlock */}
        {isOnline && user && !driveConnected && isGalleryVisible && pendingOpsCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3 text-xs sm:text-sm shadow-2xs">
            <div className="flex items-center gap-2.5 text-[#4A4945] min-w-0">
              <CloudUpload className="h-4 w-4 text-[#D95D39] shrink-0" />
              <span className="truncate">
                Có {pendingOpsCount} mục ngoại tuyến sẵn sàng đẩy lên Google Drive
              </span>
            </div>
            <GoogleAuthorizeButton
              compact
              loading={isSigningIn}
              label={`Đồng bộ ngay (${pendingOpsCount})`}
              onClick={() => void ensureDriveAuthorized()}
            />
          </div>
        )}

        {/* Active outbox sync indicator */}
        {isSyncingOutbox && (
          <div className="flex items-center gap-3 rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3 text-xs sm:text-sm text-[#141413] shadow-xs">
            <Loader2 className="h-4 w-4 animate-spin text-[#D95D39]" />
            <span>Đang đồng bộ {pendingOpsCount} tác vụ ngoại tuyến lên Google Drive...</span>
          </div>
        )}

        {/* In-app browser (Zalo / Messenger / WebView) warning */}
        {(() => {
          const inAppName = detectInAppBrowser();
          if (!inAppName || driveConnected) return null;
          const cleanUrl = `${window.location.origin}${window.location.pathname}`;
          return (
            <div
              role="alert"
              className="rounded-2xl border border-[#F2C6B6] bg-[#FFF6F2] p-4 text-sm text-[#6B2410] space-y-2.5 shadow-xs"
            >
              <p className="font-semibold text-[#9C3316]">
                Bạn đang mở Kho Ảnh bên trong {inAppName}
              </p>
              <p className="text-xs sm:text-sm leading-relaxed">
                Google chặn đăng nhập trong trình duyệt nhúng của {inAppName} (gây màn hình trắng). Hãy bấm dấu <strong>•••</strong> ở góc trên bên phải → chọn <strong>Mở bằng Safari</strong> (hoặc Chrome).
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <button
                  type="button"
                  onClick={() => {
                    if (navigator.clipboard?.writeText) {
                      void navigator.clipboard.writeText(cleanUrl).then(
                        () => showToast('Đã sao chép đường dẫn! Hãy dán vào Safari hoặc Chrome.', 'success'),
                        () => showToast(`Hãy copy link: ${cleanUrl}`, 'neutral')
                      );
                    } else {
                      showToast(`Hãy copy link: ${cleanUrl}`, 'neutral');
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#D95D39] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#C24F2E]"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Sao chép đường dẫn để mở trong Safari</span>
                </button>
              </div>
            </div>
          );
        })()}

        {/* Auth error / iframe fallback notice */}
        {authBanner && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          >
            <p>{authBanner.message}</p>
            <div className="flex items-center gap-2 shrink-0">
              {authBanner.showExternalLink && (
                <a
                  href={getStandaloneUrl()}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#141413] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#2A2A28]"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                  <span>Open in Browser to Sign In</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setAuthBanner(null)}
                className="rounded-lg p-1 text-amber-800 hover:bg-amber-100"
                aria-label="Đóng thông báo"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Processing / instant camera auto-save indicator */}
        {(isProcessingFiles ||
          (isSavingUploads && pendingUploads.length === 0) ||
          (!cameraOpen && burstStats.queued > burstStats.uploaded + burstStats.failed)) && (
          <div className="flex items-center gap-3 rounded-2xl border border-[#E5E2DC] bg-white px-4 py-3 text-sm text-[#141413] shadow-xs">
            <Loader2 className="h-4 w-4 animate-spin text-[#D95D39]" />
            <span>
              {!cameraOpen && burstStats.queued > burstStats.uploaded + burstStats.failed
                ? `Đang lưu nền ${burstStats.uploaded}/${burstStats.queued} ảnh vừa chụp...`
                : isProcessingFiles
                ? 'Đang nén ảnh Full HD...'
                : 'Đang tự động lưu ảnh Full HD...'}
            </span>
          </div>
        )}

        {/* First-time signed-in user online with no cached vault yet */}
        {authReady && user && !isGalleryVisible && (
          <section className="rounded-3xl border border-[#E5E2DC] bg-white p-6 sm:p-8 shadow-xs space-y-4">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FAF2ED] text-[#D95D39]">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 className="text-base sm:text-lg font-bold text-[#141413] truncate">
                  Chào {user.displayName || user.email}
                </h2>
                <p className="text-xs sm:text-sm text-[#6B6A66]">
                  Chạm 1 lần để mở kho Google Drive của bạn (sau đó app sẽ tự lưu đệm gọn nhẹ để bạn xem & dùng cả khi không có mạng).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <GoogleAuthorizeButton
                loading={isSigningIn}
                label="Mở kho ảnh (1 chạm)"
                onClick={() => void ensureDriveAuthorized()}
              />
              <button
                type="button"
                disabled={isSigningIn}
                onClick={() => void handleOpenCamera()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#D95D39] px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-[#C24F2E] disabled:opacity-50"
              >
                <Camera className="h-4 w-4" />
                <span>Chụp ảnh ngay</span>
              </button>
            </div>
          </section>
        )}

        {/* Signed-out welcome hero */}
        {authReady && !user && (
          <section className="relative overflow-hidden rounded-3xl border border-[#E5E2DC] bg-white p-6 sm:p-8 shadow-xs">
            <div className="max-w-2xl space-y-4">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-[#FAF2ED] px-3 py-1 text-xs font-medium text-[#B84A27]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>Google Drive riêng (15 GB+) • Dùng mượt cả khi không có mạng</span>
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#141413]">
                Lưu ảnh chụp điện thoại Full HD, chụp liên tục & chỉnh sửa mọi lúc
              </h2>
              <p className="text-sm sm:text-base text-[#5E5C57] leading-relaxed">
                Mỗi tài khoản Google tự động có thư mục <strong>Kho Ảnh</strong> riêng trên Google Drive. Khi mất mạng vẫn xem ảnh, chụp liên tục, cắt ghép, thêm chữ và tự động đồng bộ ngay khi có Wi-Fi/4G.
              </p>

              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => void handleOpenCamera()}
                  className="inline-flex items-center gap-2 rounded-2xl bg-[#D95D39] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#C24F2E] active:scale-[0.98] transition-all"
                >
                  <Camera className="h-4.5 w-4.5" />
                  <span>Chụp ảnh ngay</span>
                </button>
                <button
                  type="button"
                  onClick={() => galleryInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-2xl bg-[#141413] px-5 py-3 text-sm font-semibold text-white shadow-sm hover:bg-[#2A2A28] active:scale-[0.98] transition-all"
                >
                  <ImagePlus className="h-4.5 w-4.5" />
                  <span>Chọn ảnh từ điện thoại</span>
                </button>
                <GoogleAuthorizeButton
                  loading={isSigningIn}
                  label="Đăng nhập & kết nối Google Drive"
                  onClick={() => void ensureDriveAuthorized()}
                />
              </div>
            </div>
          </section>
        )}

        {/* Full Interactive Gallery Workspace (works both Online & Offline!) */}
        {isGalleryVisible && (
          <>
            {/* Drive quota + bounded local offline cache control strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E8E5DF] bg-white px-3.5 py-2 text-[11px] text-[#575652]">
              <div className="flex items-center gap-2">
                <HardDrive className="h-3.5 w-3.5 text-[#D95D39] shrink-0" />
                {driveQuota ? (
                  <span className="font-mono-tech">
                    Drive: {formatBytes(driveQuota.usageBytes)} / {formatBytes(driveQuota.limitBytes)}
                    {isOnline && driveConnected ? ' • Tự cập nhật' : ''}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-2">
                    <span>{isOnline ? 'Kho ngoại tuyến sẵn sàng' : 'Chế độ ngoại tuyến'}</span>
                    {isOnline && !driveConnected && (
                      <button
                        type="button"
                        disabled={isSigningIn}
                        onClick={() => void ensureDriveAuthorized()}
                        className="rounded-lg bg-[#FAF2ED] px-2 py-0.5 text-[10px] font-semibold text-[#B84A27] hover:bg-[#F5E4D8] disabled:opacity-50"
                      >
                        {isSigningIn ? 'Đang kết nối...' : 'Kết nối Drive'}
                      </button>
                    )}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1.5 font-mono-tech text-[#787670]">
                  {isPrecachingOffline && (
                    <Loader2 className="h-3 w-3 animate-spin text-[#D95D39]" />
                  )}
                  <span>
                    Ngoại tuyến: {Math.min(offlineCachedCount, photos.length)}/{photos.length} ảnh (
                    {formatBytes(offlineCacheBytes)} / {formatBytes(MAX_OFFLINE_CACHE_BYTES)})
                  </span>
                </span>
                {offlineCacheBytes > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleClearOfflineCache()}
                    className="rounded-lg bg-[#F4F2EC] px-2 py-0.5 text-[10px] font-semibold text-[#4A4945] hover:bg-[#EAE7E0]"
                    title="Dọn bộ nhớ đệm ảnh trên máy (không xóa ảnh trên Google Drive)"
                  >
                    Dọn đệm
                  </button>
                )}
              </div>
            </div>

            {/* Album horizontal pill bar */}
            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-1">
              <button
                type="button"
                onClick={() => setActiveTab('all')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition-all ${
                  activeTab === 'all'
                    ? 'bg-[#141413] text-white shadow-xs'
                    : 'bg-white text-[#4A4945] border border-[#E5E2DC] hover:bg-[#F1EFEA]'
                }`}
              >
                <ImageIcon className="h-3.5 w-3.5" />
                <span>Tất cả</span>
                <span className="opacity-70">{photos.length}</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('favorites')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-semibold transition-all ${
                  activeTab === 'favorites'
                    ? 'bg-[#D95D39] text-white shadow-xs'
                    : 'bg-white text-[#4A4945] border border-[#E5E2DC] hover:bg-[#F1EFEA]'
                }`}
              >
                <Heart
                  className={`h-3.5 w-3.5 ${activeTab === 'favorites' ? 'fill-current' : ''}`}
                />
                <span>Yêu thích</span>
                <span className="opacity-75">{favoriteCount}</span>
              </button>

              {albums.map((album) => {
                const isActive = activeTab === album.id;
                const count = albumCounts.get(album.id) ?? 0;
                return (
                  <button
                    key={album.id}
                    type="button"
                    onClick={() => setActiveTab(album.id)}
                    className={`inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-semibold transition-all ${
                      isActive
                        ? 'bg-[#141413] text-white shadow-xs'
                        : 'bg-white text-[#4A4945] border border-[#E5E2DC] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: album.color }}
                    />
                    <span className="max-w-[140px] truncate">{album.name}</span>
                    <span className="opacity-65">{count}</span>
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => {
                  setEditingAlbum(null);
                  setAlbumModalOpen(true);
                }}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-dashed border-[#CBC7BE] bg-transparent px-3.5 py-2 text-xs font-medium text-[#575652] hover:border-[#141413] hover:text-[#141413] transition-colors"
              >
                <FolderPlus className="h-3.5 w-3.5" />
                <span>Album mới</span>
              </button>

              {photos.length >= 2 && (
                <button
                  type="button"
                  onClick={() => {
                    setCollageInitialIds([]);
                    setCollageOpen(true);
                  }}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#DDD9D0] bg-white px-3.5 py-2 text-xs font-semibold text-[#141413] hover:bg-[#F1EFEA] transition-colors"
                >
                  <LayoutGrid className="h-3.5 w-3.5 text-[#D95D39]" />
                  <span>Ghép ảnh</span>
                </button>
              )}

              {driveConnected && isOnline && (
                <button
                  type="button"
                  onClick={() => setRecoverModalOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[#F2C6B6] bg-[#FFF6F2] px-3.5 py-2 text-xs font-semibold text-[#B84A27] hover:bg-[#FDECE5] transition-colors"
                >
                  <History className="h-3.5 w-3.5" />
                  <span>Khôi phục ảnh kho cũ</span>
                </button>
              )}
            </div>

            {/* Search, Sort, Refresh, View & Selection Toolbar */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#8A8882]" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm theo tiêu đề, ghi chú hoặc tên tệp..."
                  className="w-full rounded-2xl border border-[#E5E2DC] bg-white py-2.5 pl-10 pr-4 text-sm text-[#141413] placeholder:text-[#9A9891] focus:border-[#141413] focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2">
                {activeAlbum && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingAlbum(activeAlbum);
                      setAlbumModalOpen(true);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E2DC] bg-white px-3 py-2.5 text-xs font-medium text-[#4A4945] hover:bg-[#F1EFEA]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    <span>Sửa album</span>
                  </button>
                )}

                <select
                  aria-label="Sắp xếp ảnh"
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value as SortOrder)}
                  className="rounded-xl border border-[#E5E2DC] bg-white px-3 py-2.5 text-xs font-medium text-[#4A4945] focus:border-[#141413] focus:outline-none"
                >
                  <option value="newest">Mới nhất</option>
                  <option value="oldest">Cũ nhất</option>
                  <option value="largest">Dung lượng lớn</option>
                </select>

                <button
                  type="button"
                  disabled={loadingData || !isOnline}
                  onClick={() => {
                    if (!user) return;
                    if (driveConnected) void loadDriveData(user);
                    else void ensureDriveAuthorized();
                  }}
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2DC] bg-white text-[#4A4945] hover:bg-[#F1EFEA] disabled:opacity-40"
                  title={isOnline ? 'Đồng bộ & làm mới kho ảnh' : 'Đang ngoại tuyến'}
                  aria-label="Làm mới kho ảnh"
                >
                  <RefreshCw className={`h-4 w-4 ${loadingData || isSyncingOutbox ? 'animate-spin' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() =>
                    setDensity((prev) => (prev === 'compact' ? 'comfortable' : 'compact'))
                  }
                  className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E5E2DC] bg-white text-[#4A4945] hover:bg-[#F1EFEA]"
                  title={density === 'compact' ? 'Chuyển sang lưới lớn' : 'Chuyển sang lưới gọn'}
                  aria-label="Đổi kiểu hiển thị lưới"
                >
                  {density === 'compact' ? (
                    <Grid2x2 className="h-4 w-4" />
                  ) : (
                    <Grid3x3 className="h-4 w-4" />
                  )}
                </button>

                {filteredPhotos.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectionMode((prev) => {
                        if (prev) setSelectedIds(new Set());
                        return !prev;
                      });
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2.5 text-xs font-semibold transition-colors ${
                      selectionMode
                        ? 'bg-[#141413] text-white'
                        : 'border border-[#E5E2DC] bg-white text-[#4A4945] hover:bg-[#F1EFEA]'
                    }`}
                  >
                    <CheckSquare className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">
                      {selectionMode ? 'Xong' : 'Chọn nhiều'}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Batch selection bar */}
            {selectionMode && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#141413] px-4 py-3 text-white shadow-md">
                <div className="flex items-center gap-3 text-xs">
                  <span className="font-semibold">Đã chọn {selectedIds.size} ảnh</span>
                  <button
                    type="button"
                    onClick={() => {
                      if (selectedIds.size === filteredPhotos.length) {
                        setSelectedIds(new Set());
                      } else {
                        setSelectedIds(new Set(filteredPhotos.map((p) => p.id)));
                      }
                    }}
                    className="underline underline-offset-2 text-white/80 hover:text-white"
                  >
                    {selectedIds.size === filteredPhotos.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedIds.size >= 2 && selectedIds.size <= 6 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCollageInitialIds(Array.from(selectedIds));
                        setSelectionMode(false);
                        setSelectedIds(new Set());
                        setCollageOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#D95D39] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#C24F2E]"
                    >
                      <LayoutGrid className="h-3.5 w-3.5" />
                      <span>Ghép {selectedIds.size} ảnh</span>
                    </button>
                  )}

                  {albums.length > 0 && (
                    <select
                      disabled={selectedIds.size === 0}
                      defaultValue="__noop__"
                      onChange={(e) => {
                        if (e.target.value !== '__noop__') {
                          handleRequestBatchMoveAlbum(e.target.value);
                          e.target.value = '__noop__';
                        }
                      }}
                      className="rounded-xl bg-white/15 px-3 py-1.5 text-xs font-medium text-white focus:outline-none disabled:opacity-40"
                    >
                      <option value="__noop__" className="text-[#141413]">
                        Chuyển vào album...
                      </option>
                      <option value="" className="text-[#141413]">
                        Thư mục chính (Kho Ảnh)
                      </option>
                      {albums.map((a) => (
                        <option key={a.id} value={a.id} className="text-[#141413]">
                          {a.name}
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    disabled={selectedIds.size === 0}
                    onClick={handleRequestBatchDelete}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-red-500/20 px-3 py-1.5 text-xs font-semibold text-red-200 hover:bg-red-600 hover:text-white disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Xóa</span>
                  </button>
                </div>
              </div>
            )}

            {/* Photo Gallery Timeline */}
            {loadingData && photos.length === 0 ? (
              <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2 sm:gap-3 pt-2">
                {Array.from({ length: 10 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="aspect-square rounded-2xl bg-[#EAE7E0] animate-pulse"
                  />
                ))}
              </div>
            ) : groupedByDate.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-3xl border border-dashed border-[#D8D4CA] bg-white/70 px-6 py-16 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[#F2EFE9] text-[#6B6A66] mb-4">
                  <Camera className="h-7 w-7" />
                </div>
                <h3 className="text-base font-semibold text-[#141413]">
                  {searchQuery
                    ? 'Không tìm thấy ảnh phù hợp'
                    : activeTab === 'favorites'
                    ? 'Chưa có ảnh yêu thích nào'
                    : activeAlbum
                    ? `Album "${activeAlbum.name}" chưa có ảnh`
                    : 'Kho Ảnh đang trống'}
                </h3>
                <p className="mt-1.5 max-w-sm text-sm text-[#787670]">
                  {searchQuery
                    ? 'Thử tìm bằng từ khóa khác hoặc xóa bộ lọc tìm kiếm.'
                    : 'Chụp ảnh liên tục từ camera hoặc tải ảnh từ thư viện — hoạt động mượt cả khi không có mạng.'}
                </p>
                {!searchQuery && (
                  <div className="mt-5 flex flex-wrap justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenCamera()}
                      className="inline-flex items-center gap-2 rounded-2xl bg-[#D95D39] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#C24F2E]"
                    >
                      <Camera className="h-4 w-4" />
                      <span>Chụp ảnh ngay</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => galleryInputRef.current?.click()}
                      className="inline-flex items-center gap-2 rounded-2xl bg-[#141413] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#2A2A28]"
                    >
                      <ImagePlus className="h-4 w-4" />
                      <span>Tải ảnh từ máy</span>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-7 pt-1">
                {groupedByDate.map((group) => (
                  <section key={group.label} className="space-y-2.5">
                    <div className="flex items-baseline justify-between">
                      <h2 className="text-sm font-semibold text-[#141413] capitalize">
                        {group.label}
                      </h2>
                      <span className="text-xs text-[#8A8882]">{group.items.length} ảnh</span>
                    </div>

                    <div
                      className={
                        density === 'compact'
                          ? 'grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 gap-1.5 sm:gap-2.5'
                          : 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 sm:gap-4'
                      }
                    >
                      {group.items.map((photo) => {
                        const isSelected = selectedIds.has(photo.id);
                        const photoAlbum = photo.albumId ? albumMap.get(photo.albumId) : null;

                        return (
                          <div
                            key={photo.id}
                            onClick={() => {
                              if (selectionMode) {
                                toggleSelectPhoto(photo.id);
                              } else {
                                setLightboxPhotoId(photo.id);
                              }
                            }}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                if (selectionMode) toggleSelectPhoto(photo.id);
                                else setLightboxPhotoId(photo.id);
                              }
                            }}
                            className={`group relative cursor-pointer overflow-hidden bg-[#EAE7E0] transition-all focus:outline-none focus:ring-2 focus:ring-[#141413] ${
                              density === 'compact'
                                ? 'aspect-square rounded-xl sm:rounded-2xl'
                                : 'rounded-2xl border border-[#E5E2DC] bg-white shadow-2xs hover:shadow-md'
                            } ${isSelected ? 'ring-2 ring-[#D95D39] ring-offset-2' : ''}`}
                          >
                            <div
                              className={
                                density === 'compact'
                                  ? 'h-full w-full'
                                  : 'aspect-[4/3] w-full overflow-hidden bg-[#EAE7E0]'
                              }
                            >
                              <DrivePhotoThumb
                                photoId={photo.id}
                                cachedUrl={photoUrls[photo.id]}
                                alt={photo.title || photo.fileName}
                                onRequestLoad={requestLoadPhotoUrl}
                                className={`h-full w-full object-cover transition-transform duration-300 ${
                                  isSelected ? 'scale-95' : 'group-hover:scale-105'
                                }`}
                              />
                            </div>

                            {/* Pending offline sync badge */}
                            {photo.pendingSync && !selectionMode && (
                              <span
                                className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-full bg-amber-500/90 px-1.5 py-0.5 text-[9px] font-bold text-white shadow-xs"
                                title="Đã lưu tạm — chờ đồng bộ lên Google Drive"
                              >
                                <CloudOff className="h-2.5 w-2.5" />
                                <span>Chờ mạng</span>
                              </span>
                            )}

                            {/* Selection checkbox */}
                            {selectionMode && (
                              <div
                                className={`absolute left-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border-2 transition-colors ${
                                  isSelected
                                    ? 'border-[#D95D39] bg-[#D95D39] text-white'
                                    : 'border-white bg-black/35 text-transparent'
                                }`}
                              >
                                <Check className="h-3.5 w-3.5" />
                              </div>
                            )}

                            {/* Favorite quick button */}
                            {!selectionMode && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleFavorite(photo);
                                }}
                                className={`absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full backdrop-blur-xs transition-all ${
                                  photo.isFavorite
                                    ? 'bg-[#D95D39] text-white opacity-100'
                                    : 'bg-black/35 text-white opacity-0 group-hover:opacity-100 focus:opacity-100'
                                }`}
                                aria-label={photo.isFavorite ? 'Bỏ yêu thích' : 'Yêu thích'}
                              >
                                <Heart
                                  className={`h-3.5 w-3.5 ${photo.isFavorite ? 'fill-current' : ''}`}
                                />
                              </button>
                            )}

                            {/* Compact view album dot */}
                            {density === 'compact' && photoAlbum && (
                              <span
                                className="absolute bottom-1.5 left-1.5 h-2.5 w-2.5 rounded-full ring-2 ring-white/90"
                                style={{ backgroundColor: photoAlbum.color }}
                                title={photoAlbum.name}
                              />
                            )}

                            {/* Comfortable view card footer */}
                            {density === 'comfortable' && (
                              <div className="p-2.5 sm:p-3">
                                <p className="truncate text-xs sm:text-sm font-semibold text-[#141413]">
                                  {photo.title || photo.fileName}
                                </p>
                                <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[#787670]">
                                  {photoAlbum ? (
                                    <span className="inline-flex items-center gap-1 truncate">
                                      <span
                                        className="h-2 w-2 rounded-full shrink-0"
                                        style={{ backgroundColor: photoAlbum.color }}
                                      />
                                      <span className="truncate">{photoAlbum.name}</span>
                                    </span>
                                  ) : (
                                    <span className="font-mono-tech">
                                      {formatBytes(photo.compressedSize)}
                                    </span>
                                  )}
                                  <span className="font-mono-tech shrink-0">
                                    {photo.width}×{photo.height}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      {/* Mobile Fixed Bottom Action Bar */}
      <nav
        aria-label="Thanh thao tác nhanh trên điện thoại"
        className="sm:hidden fixed inset-x-0 bottom-0 z-30 border-t border-[#E5E2DC] bg-white/95 backdrop-blur-md px-4 pt-2.5 pb-safe shadow-[0_-4px_20px_rgba(0,0,0,0.06)]"
      >
        <div className="mx-auto flex max-w-md items-center justify-around gap-3">
          <button
            type="button"
            onClick={() => galleryInputRef.current?.click()}
            className="flex flex-1 flex-col items-center gap-1 rounded-2xl py-1.5 text-[#3C3B38] active:bg-[#F1EFEA]"
          >
            <ImagePlus className="h-5 w-5" />
            <span className="text-[11px] font-medium">Thư viện</span>
          </button>

          <button
            type="button"
            onClick={() => void handleOpenCamera()}
            className="flex items-center justify-center gap-2 rounded-full bg-[#D95D39] px-6 py-3 text-sm font-semibold text-white shadow-md active:scale-95 transition-transform"
          >
            <Camera className="h-5 w-5" />
            <span>Chụp ảnh</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setEditingAlbum(null);
              setAlbumModalOpen(true);
            }}
            className="flex flex-1 flex-col items-center gap-1 rounded-2xl py-1.5 text-[#3C3B38] active:bg-[#F1EFEA]"
          >
            <FolderPlus className="h-5 w-5" />
            <span className="text-[11px] font-medium">Album</span>
          </button>
        </div>
      </nav>

      {/* Upload Preview & Save Modal */}
      {pendingUploads.length > 0 && (
        <UploadModal
          items={pendingUploads}
          albums={albums}
          defaultAlbumId={activeAlbum?.id ?? ''}
          qualityMode={qualityMode}
          onChangeQualityMode={(mode) => void handleChangeQualityMode(mode)}
          isSignedIn={Boolean(user)}
          authError={authBanner?.message ?? null}
          isSaving={isSavingUploads}
          saveProgress={saveProgress}
          onUpdateItem={(localId, patch) => {
            setPendingUploads((prev) =>
              prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item))
            );
          }}
          onRemoveItem={(localId) => {
            pendingRawFilesRef.current.delete(localId);
            setPendingUploads((prev) => prev.filter((item) => item.localId !== localId));
          }}
          onAddMoreFiles={(files) => void handleFilesSelected(files)}
          onSaveAll={handleSaveUploads}
          onClose={() => {
            pendingRawFilesRef.current.clear();
            setPendingUploads([]);
          }}
        />
      )}

      {/* Fullscreen Lightbox */}
      {lightboxIndex >= 0 && (
        <LightboxModal
          photos={filteredPhotos}
          currentIndex={lightboxIndex}
          albums={albums}
          imageUrl={photoUrls[filteredPhotos[lightboxIndex].id]}
          onRequestLoadImage={requestLoadPhotoUrl}
          onDownloadPhoto={handleDownloadPhoto}
          onEditPhoto={(photo, resolvedUrl) => {
            setEditingPhoto({ photo, url: resolvedUrl });
          }}
          onNavigate={(idx) => {
            const target = filteredPhotos[idx];
            if (target) setLightboxPhotoId(target.id);
          }}
          onClose={() => setLightboxPhotoId(null)}
          onToggleFavorite={handleToggleFavorite}
          onUpdatePhoto={handleUpdatePhoto}
          onRequestDeletePhoto={handleRequestDeletePhoto}
        />
      )}

      {/* Interactive Photo Editor Modal */}
      {editingPhoto && (
        <PhotoEditorModal
          photo={editingPhoto.photo}
          imageUrl={editingPhoto.url}
          onSaveEdited={async (blob, meta) => {
            await handleSaveDerivedPhoto(
              blob,
              meta,
              editingPhoto.photo.albumId,
              'Đã lưu bản ảnh chỉnh sửa Full HD lên Google Drive!'
            );
          }}
          onClose={() => setEditingPhoto(null)}
        />
      )}

      {/* Photo Collage Studio Modal */}
      {collageOpen && (
        <CollageModal
          photos={photos}
          initialSelectedIds={collageInitialIds}
          photoUrls={photoUrls}
          onRequestLoadImage={requestLoadPhotoUrl}
          onSaveCollage={async (blob, meta) => {
            await handleSaveDerivedPhoto(
              blob,
              meta,
              activeAlbum?.id ?? '',
              'Đã lưu ảnh ghép Full HD lên Google Drive!'
            );
          }}
          onClose={() => setCollageOpen(false)}
        />
      )}

      {/* Create / Edit Album Modal */}
      {albumModalOpen && (
        <AlbumModal
          album={editingAlbum}
          isSaving={isSavingAlbum}
          onSave={handleSaveAlbum}
          onDelete={editingAlbum ? handleRequestDeleteAlbum : undefined}
          onClose={() => {
            setAlbumModalOpen(false);
            setEditingAlbum(null);
          }}
        />
      )}

      {/* Mandatory Confirmation Modal */}
      {confirmRequest && (
        <ConfirmActionModal
          request={confirmRequest}
          isBusy={confirmBusy}
          onConfirm={executeConfirmedAction}
          onCancel={() => {
            if (!confirmBusy) setConfirmRequest(null);
          }}
        />
      )}

      {/* Continuous Burst Camera Modal */}
      {cameraOpen && (
        <CameraBurstModal
          qualityMode={qualityMode}
          onChangeQualityMode={(mode) => setQualityMode(mode)}
          activeAlbumName={activeAlbum?.name ?? null}
          queueStats={burstStats}
          onCaptureShot={handleBurstShotCaptured}
          onFallbackNativeCamera={() => {
            setCameraOpen(false);
            window.setTimeout(() => cameraInputRef.current?.click(), 120);
          }}
          onClose={() => {
            setCameraOpen(false);
            if (burstStats.queued > 0 && burstStats.uploaded === burstStats.queued) {
              showToast(
                isLiveDriveReady()
                  ? `Đã lưu xong ${burstStats.uploaded} ảnh vào Google Drive!`
                  : `Đã lưu ${burstStats.uploaded} ảnh ngoại tuyến (sẽ tự đẩy lên Drive khi có mạng)!`,
                'success'
              );
            }
          }}
        />
      )}

      {/* Recover Old Cloud Vault Photos Modal */}
      {recoverModalOpen && user && driveConnected && (
        <RecoverOldPhotosModal
          ownerUid={user.uid}
          existingAlbums={albums}
          migratedIds={migratedIds}
          onPhotoRecovered={(photo, blobUrl, oldId) => {
            photoUrlsRef.current = { ...photoUrlsRef.current, [photo.id]: blobUrl };
            setPhotoUrls((prev) => ({ ...prev, [photo.id]: blobUrl }));
            const nextPhotos = [photo, ...photosRef.current];
            setPhotos(nextPhotos);
            setMigratedIds((prev) => {
              const next = new Set(prev);
              next.add(oldId);
              persistVaultSnapshot(user.uid, nextPhotos, undefined, next);
              return next;
            });
          }}
          onAlbumCreated={(album) => {
            const nextAlbums = [...albumsRef.current, album];
            setAlbums(nextAlbums);
            persistVaultSnapshot(user.uid, undefined, nextAlbums);
          }}
          onClose={() => setRecoverModalOpen(false)}
        />
      )}

      {/* Install to Home Screen Guide Modal */}
      {installModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Cài Kho Ảnh lên màn hình chính"
        >
          <div className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-5 pb-safe shadow-2xl border border-[#E8E5DF] space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#141413] text-white">
                  <Camera className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-[#141413]">Cài Kho Ảnh lên điện thoại</h2>
                  <p className="text-xs text-[#787670]">Dùng mượt cả khi mất mạng • Đồng bộ Drive</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setInstallModalOpen(false)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[#6B6A66] hover:bg-[#F1EFEA]"
                aria-label="Đóng"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="space-y-3 text-sm text-[#3C3B38]">
              <div className="rounded-2xl bg-[#FAF9F6] p-3.5 space-y-2 border border-[#EFECE6]">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#787670]">
                  Trên iPhone (Safari)
                </p>
                <ol className="space-y-2 text-xs sm:text-sm list-decimal list-inside">
                  <li>
                    Bấm biểu tượng <strong>Chia sẻ</strong>{' '}
                    <Share className="inline h-3.5 w-3.5 text-[#2563EB] align-text-bottom" /> ở thanh dưới cùng Safari.
                  </li>
                  <li>
                    Cuộn xuống chọn <strong>Thêm vào Màn hình chính</strong> (Add to Home Screen).
                  </li>
                  <li>
                    Bấm <strong>Thêm</strong> ở góc trên phải để tạo biểu tượng ứng dụng.
                  </li>
                </ol>
              </div>

              <div className="rounded-2xl bg-[#FAF9F6] p-3.5 space-y-1.5 border border-[#EFECE6]">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#787670]">
                  Trên Android (Chrome)
                </p>
                <p className="text-xs sm:text-sm">
                  Bấm dấu <strong>⋮</strong> ở góc trên phải Chrome → chọn <strong>Thêm vào màn hình chính</strong> (hoặc <strong>Cài đặt ứng dụng</strong>).
                </p>
              </div>

              <p className="rounded-xl bg-[#FAF4F0] px-3 py-2 text-xs text-[#8A3A1E] border border-[#F2DCD0]">
                Ảnh gốc Full HD nằm trên Google Drive riêng của bạn. Trên máy chỉ giữ bản xem đệm siêu nhẹ (tối đa 50 MB) để dùng khi mất mạng và có thể bấm Dọn đệm bất cứ lúc nào.
              </p>
            </div>

            <button
              type="button"
              onClick={() => setInstallModalOpen(false)}
              className="w-full rounded-xl bg-[#141413] py-2.5 text-sm font-semibold text-white hover:bg-[#2A2A28]"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`fixed left-1/2 bottom-20 sm:bottom-6 -translate-x-1/2 z-50 rounded-full px-4 py-2.5 text-xs sm:text-sm font-medium shadow-lg transition-all ${
            toast.tone === 'error'
              ? 'bg-red-600 text-white'
              : toast.tone === 'success'
              ? 'bg-[#141413] text-white'
              : 'bg-[#2C2B29] text-white'
          }`}
        >
          {toast.message}
        </div>
      )}
    </div>
  );
}
