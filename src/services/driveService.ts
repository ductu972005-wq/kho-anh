import type { AlbumDoc, PhotoDoc, ProcessedImage } from '../types';
import { clearAccessToken, fetchWorkspaceApi, getAccessToken } from './googleAuth';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const ROOT_FOLDER_NAME = 'Kho Ảnh';

interface DriveFileRecord {
  id: string;
  name?: string;
  mimeType?: string;
  size?: string;
  createdTime?: string;
  modifiedTime?: string;
  parents?: string[];
  description?: string;
  appProperties?: Record<string, string>;
  imageMediaMetadata?: {
    width?: number;
    height?: number;
  };
}

export interface DriveStorageQuota {
  limitBytes: number;
  usageBytes: number;
}

let cachedRootFolderId: string | null = null;

export function resetDriveSessionCache(): void {
  cachedRootFolderId = null;
}

function dataUrlToBinaryBlob(dataUrl: string): { blob: Blob; mime: string; ext: string } {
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

export async function ensureRootFolder(): Promise<string> {
  if (cachedRootFolderId) return cachedRootFolderId;

  const q = encodeURIComponent(
    `mimeType = '${FOLDER_MIME}' and trashed = false and appProperties has { key='app' and value='kho-anh' } and appProperties has { key='kind' and value='root' }`
  );
  const found = await fetchWorkspaceApi<{ files?: DriveFileRecord[] }>(
    `${DRIVE_API}/files?q=${q}&fields=files(id,name)&pageSize=5`,
    {},
    { interactive: false }
  );

  if (found.files && found.files.length > 0 && found.files[0].id) {
    cachedRootFolderId = found.files[0].id;
    return cachedRootFolderId;
  }

  const created = await fetchWorkspaceApi<DriveFileRecord>(
    `${DRIVE_API}/files?fields=id,name`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: ROOT_FOLDER_NAME,
        mimeType: FOLDER_MIME,
        appProperties: {
          app: 'kho-anh',
          kind: 'root',
        },
      }),
    },
    { interactive: false }
  );

  cachedRootFolderId = created.id;
  return created.id;
}

export async function fetchDriveStorageQuota(): Promise<DriveStorageQuota | null> {
  try {
    const res = await fetchWorkspaceApi<{
      storageQuota?: { limit?: string; usage?: string };
    }>(`${DRIVE_API}/about?fields=storageQuota`, {}, { interactive: false });
    const limitBytes = Number(res.storageQuota?.limit ?? 0);
    const usageBytes = Number(res.storageQuota?.usage ?? 0);
    if (!Number.isFinite(limitBytes) || limitBytes <= 0) return null;
    return { limitBytes, usageBytes };
  } catch {
    return null;
  }
}

export async function listDriveVault(ownerUid: string): Promise<{
  rootFolderId: string;
  albums: AlbumDoc[];
  photos: PhotoDoc[];
  migratedIds: Set<string>;
  quota: DriveStorageQuota | null;
}> {
  const rootFolderId = await ensureRootFolder();

  // Fetch albums created by Kho Anh
  const albumQ = encodeURIComponent(
    `mimeType = '${FOLDER_MIME}' and trashed = false and appProperties has { key='app' and value='kho-anh' } and appProperties has { key='kind' and value='album' }`
  );
  // Fetch photos created by Kho Anh (paginated up to 500 per page)
  const photoQ = encodeURIComponent(
    `mimeType != '${FOLDER_MIME}' and trashed = false and appProperties has { key='app' and value='kho-anh' } and appProperties has { key='kind' and value='photo' }`
  );

  const [albumRes, photoRes, quota] = await Promise.all([
    fetchWorkspaceApi<{ files?: DriveFileRecord[] }>(
      `${DRIVE_API}/files?q=${albumQ}&fields=files(id,name,createdTime,modifiedTime,appProperties)&pageSize=200&orderBy=createdTime`,
      {},
      { interactive: false }
    ),
    fetchWorkspaceApi<{ files?: DriveFileRecord[] }>(
      `${DRIVE_API}/files?q=${photoQ}&fields=files(id,name,mimeType,size,createdTime,modifiedTime,parents,description,appProperties,imageMediaMetadata)&pageSize=500&orderBy=createdTime desc`,
      {},
      { interactive: false }
    ),
    fetchDriveStorageQuota(),
  ]);

  const albums: AlbumDoc[] = (albumRes.files || []).map((f) => ({
    id: f.id,
    ownerId: ownerUid,
    name: f.name || 'Album',
    color: f.appProperties?.color || '#D95D39',
    createdAt: null,
    updatedAt: null,
  }));

  const albumIdSet = new Set(albums.map((a) => a.id));
  const migratedIds = new Set<string>();

  const photos: PhotoDoc[] = (photoRes.files || []).map((f) => {
    const props = f.appProperties || {};
    if (props.migratedFromId) migratedIds.add(props.migratedFromId);
    const parentId = f.parents?.[0] || '';
    const albumId = albumIdSet.has(parentId) ? parentId : '';
    const parsedTakenAt = Number(props.takenAt);
    const fallbackMs = f.createdTime ? Date.parse(f.createdTime) : Date.now();
    const takenAt = Number.isFinite(parsedTakenAt) && parsedTakenAt > 0 ? parsedTakenAt : fallbackMs;
    const sizeNum = Number(f.size ?? 0);
    const origNum = Number(props.originalSize ?? sizeNum);

    return {
      id: f.id,
      ownerId: ownerUid,
      title: props.title || (f.name || '').replace(/\.[^/.]+$/, ''),
      caption: f.description || '',
      albumId,
      isFavorite: props.favorite === '1',
      imageData: '',
      thumbData: '',
      width: Number(f.imageMediaMetadata?.width || props.width || 1),
      height: Number(f.imageMediaMetadata?.height || props.height || 1),
      originalSize: Number.isFinite(origNum) ? origNum : 0,
      compressedSize: Number.isFinite(sizeNum) ? sizeNum : 0,
      fileName: f.name || 'anh-chup.jpg',
      takenAt,
      createdAt: null,
      updatedAt: null,
      driveFileId: f.id,
      mimeType: f.mimeType || 'image/jpeg',
    };
  });

  return { rootFolderId, albums, photos, migratedIds, quota };
}

export interface DirectBlobUploadMeta {
  title: string;
  caption?: string;
  fileName: string;
  width: number;
  height: number;
  takenAt: number;
  originalSize?: number;
  isFavorite?: boolean;
  migratedFromId?: string;
}

export async function uploadBlobToDrive(
  blob: Blob,
  meta: DirectBlobUploadMeta,
  ownerUid: string,
  albumId: string
): Promise<{ photo: PhotoDoc; blobUrl: string }> {
  const rootFolderId = await ensureRootFolder();
  const targetParentId = albumId || rootFolderId;

  const mime = blob.type || 'image/jpeg';
  const ext = mime === 'image/webp' ? 'webp' : mime === 'image/png' ? 'png' : 'jpg';
  const safeBase = (meta.title.trim() || meta.fileName.replace(/\.[^/.]+$/, '') || 'anh-chup')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .slice(0, 80);
  const driveFileName = `${safeBase}.${ext}`;

  const appProperties: Record<string, string> = {
    app: 'kho-anh',
    kind: 'photo',
    title: meta.title.trim().slice(0, 90),
    favorite: meta.isFavorite ? '1' : '0',
    takenAt: String(meta.takenAt),
    originalSize: String(meta.originalSize ?? blob.size),
    width: String(meta.width),
    height: String(meta.height),
  };
  if (meta.migratedFromId) {
    appProperties.migratedFromId = meta.migratedFromId.slice(0, 100);
  }

  const metadata = {
    name: driveFileName,
    mimeType: mime,
    parents: [targetParentId],
    description: (meta.caption || '').trim().slice(0, 500),
    appProperties,
  };

  const token = await getAccessToken({ interactive: false });
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob, driveFileName);

  const res = await fetch(
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,size,parents,description,appProperties,imageMediaMetadata`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      body: form,
    }
  );

  if (res.status === 401) {
    clearAccessToken();
    throw new Error('401 Unauthorized: Phiên kết nối Google Drive đã hết hạn. Vui lòng kết nối lại.');
  }
  if (!res.ok) {
    throw new Error(`Google Drive Upload Error (${res.status}): ${(await res.text()) || res.statusText}`);
  }

  const created = (await res.json()) as DriveFileRecord;
  const blobUrl = URL.createObjectURL(blob);

  const photo: PhotoDoc = {
    id: created.id,
    ownerId: ownerUid,
    title: meta.title.trim().slice(0, 90) || safeBase,
    caption: (meta.caption || '').trim().slice(0, 500),
    albumId,
    isFavorite: Boolean(meta.isFavorite),
    imageData: '',
    thumbData: '',
    width: meta.width,
    height: meta.height,
    originalSize: meta.originalSize ?? blob.size,
    compressedSize: Number(created.size ?? blob.size),
    fileName: created.name || driveFileName,
    takenAt: meta.takenAt,
    createdAt: null,
    updatedAt: null,
    driveFileId: created.id,
    mimeType: mime,
  };

  return { photo, blobUrl };
}

export async function uploadPhotoToDrive(
  item: ProcessedImage,
  ownerUid: string,
  albumId: string,
  extra?: { isFavorite?: boolean; migratedFromId?: string }
): Promise<{ photo: PhotoDoc; blobUrl: string }> {
  const { blob } = dataUrlToBinaryBlob(item.imageData);
  return uploadBlobToDrive(
    blob,
    {
      title: item.title,
      caption: item.caption,
      fileName: item.fileName,
      width: item.width,
      height: item.height,
      takenAt: item.takenAt,
      originalSize: item.originalSize,
      isFavorite: extra?.isFavorite,
      migratedFromId: extra?.migratedFromId,
    },
    ownerUid,
    albumId
  );
}

export async function fetchDrivePhotoBlob(fileId: string): Promise<Blob> {
  const token = await getAccessToken({ interactive: false });
  const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });
  if (res.status === 401) {
    clearAccessToken();
    throw new Error('401 Unauthorized: Phiên kết nối Google Drive đã hết hạn.');
  }
  if (!res.ok) {
    throw new Error(`Không thể tải ảnh từ Google Drive (${res.status})`);
  }
  return res.blob();
}

export async function updateDrivePhoto(
  photo: PhotoDoc,
  patch: {
    title?: string;
    caption?: string;
    isFavorite?: boolean;
    albumId?: string;
  }
): Promise<void> {
  const rootFolderId = await ensureRootFolder();
  const nextTitle = patch.title !== undefined ? patch.title.trim().slice(0, 90) : photo.title;
  const nextCaption = patch.caption !== undefined ? patch.caption.trim().slice(0, 500) : photo.caption;
  const nextFav = patch.isFavorite !== undefined ? patch.isFavorite : photo.isFavorite;

  const queryParams = new URLSearchParams({ fields: 'id,parents' });
  if (patch.albumId !== undefined && patch.albumId !== photo.albumId) {
    const prevParent = photo.albumId || rootFolderId;
    const nextParent = patch.albumId || rootFolderId;
    queryParams.set('addParents', nextParent);
    queryParams.set('removeParents', prevParent);
  }

  await fetchWorkspaceApi(
    `${DRIVE_API}/files/${encodeURIComponent(photo.id)}?${queryParams.toString()}`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        description: nextCaption,
        appProperties: {
          title: nextTitle,
          favorite: nextFav ? '1' : '0',
        },
      }),
    },
    { interactive: false }
  );
}

export async function deleteDriveFile(fileId: string): Promise<void> {
  await fetchWorkspaceApi(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}`,
    { method: 'DELETE' },
    { interactive: false }
  );
}

export async function createDriveAlbum(
  ownerUid: string,
  name: string,
  color: string
): Promise<AlbumDoc> {
  const rootFolderId = await ensureRootFolder();
  const created = await fetchWorkspaceApi<DriveFileRecord>(
    `${DRIVE_API}/files?fields=id,name,appProperties`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim().slice(0, 60),
        mimeType: FOLDER_MIME,
        parents: [rootFolderId],
        appProperties: {
          app: 'kho-anh',
          kind: 'album',
          color,
        },
      }),
    },
    { interactive: false }
  );

  return {
    id: created.id,
    ownerId: ownerUid,
    name: created.name || name,
    color,
    createdAt: null,
    updatedAt: null,
  };
}

export async function updateDriveAlbum(
  albumId: string,
  name: string,
  color: string
): Promise<void> {
  await fetchWorkspaceApi(
    `${DRIVE_API}/files/${encodeURIComponent(albumId)}?fields=id`,
    {
      method: 'PATCH',
      body: JSON.stringify({
        name: name.trim().slice(0, 60),
        appProperties: { color },
      }),
    },
    { interactive: false }
  );
}

export async function deleteDriveAlbumKeepPhotos(
  albumId: string,
  photosInAlbum: PhotoDoc[]
): Promise<void> {
  const rootFolderId = await ensureRootFolder();
  // Move photos back to root "Kho Ảnh" folder before deleting the album folder
  for (const photo of photosInAlbum) {
    const qp = new URLSearchParams({
      addParents: rootFolderId,
      removeParents: albumId,
      fields: 'id',
    });
    await fetchWorkspaceApi(
      `${DRIVE_API}/files/${encodeURIComponent(photo.id)}?${qp.toString()}`,
      { method: 'PATCH', body: JSON.stringify({}) },
      { interactive: false }
    );
  }
  await deleteDriveFile(albumId);
}
