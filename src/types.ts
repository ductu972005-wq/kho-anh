import type { Timestamp } from 'firebase/firestore';

export interface AlbumDoc {
  id: string;
  ownerId: string;
  name: string;
  color: string;
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
}

export interface PhotoDoc {
  id: string;
  ownerId: string;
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
  createdAt: Timestamp | null;
  updatedAt: Timestamp | null;
  driveFileId?: string;
  mimeType?: string;
  pendingSync?: boolean;
}

export interface ProcessedImage {
  localId: string;
  imageData: string;
  thumbData: string;
  width: number;
  height: number;
  originalSize: number;
  compressedSize: number;
  fileName: string;
  takenAt: number;
  title: string;
  caption: string;
}

export type SortOrder = 'newest' | 'oldest' | 'largest';
export type GridDensity = 'compact' | 'comfortable';
export type PhotoQualityMode = 'hd' | 'compact';

export const ALBUM_COLORS = [
  '#D95D39',
  '#2563EB',
  '#059669',
  '#7C3AED',
  '#DB2777',
  '#D97706',
  '#0891B2',
  '#475569',
] as const;
