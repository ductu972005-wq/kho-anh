import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import { initializeFirestore, memoryLocalCache } from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  {
    experimentalForceLongPolling: true,
    localCache: memoryLocalCache(),
  },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: { providerId?: string | null; email?: string | null }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const u = auth.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid,
      email: u?.email,
      emailVerified: u?.emailVerified,
      isAnonymous: u?.isAnonymous,
      tenantId: u?.tenantId,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function getStandaloneUrl(): string {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function isEmbeddedIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function detectInAppBrowser(): string | null {
  if (typeof navigator === 'undefined') return null;
  const ua = navigator.userAgent || '';
  if (/Zalo/i.test(ua)) return 'Zalo';
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return 'Facebook / Messenger';
  if (/Instagram/i.test(ua)) return 'Instagram';
  if (/Line\//i.test(ua)) return 'LINE';
  if (/BytedanceWebview|TikTok/i.test(ua)) return 'TikTok';
  if (/MicroMessenger/i.test(ua)) return 'WeChat';
  if (
    /(iPhone|iPod|iPad).*AppleWebKit(?!.*Safari)/i.test(ua) &&
    !/(CriOS|FxiOS|EdgiOS)/i.test(ua)
  ) {
    return 'trình duyệt trong ứng dụng';
  }
  return null;
}

export interface SignInResult {
  user: User | null;
  needsExternalBrowser?: boolean;
  errorMessage?: string;
}

import { clearAccessToken, setAccessToken } from './services/googleAuth';
import { resetDriveSessionCache } from './services/driveService';
import { clearUserOfflineData } from './services/offlineStore';

export interface SignInOptions {
  forceConsent?: boolean;
  switchAccount?: boolean;
  loginHint?: string | null;
}

export async function signInWithGoogle(options: SignInOptions = {}): Promise<SignInResult> {
  const inAppName = detectInAppBrowser();
  if (inAppName) {
    return {
      user: null,
      needsExternalBrowser: true,
      errorMessage: `Trình duyệt tích hợp của ${inAppName} chặn cửa sổ đăng nhập Google (gây màn hình trắng). Hãy bấm dấu 3 chấm (•••) ở góc trên phải → chọn "Mở bằng Safari" hoặc "Mở bằng trình duyệt", rồi đăng nhập lại.`,
    };
  }

  const standaloneUrl = new URL(window.location.href);
  if (standaloneUrl.hostname === '127.0.0.1') {
    standaloneUrl.hostname = 'localhost';
    window.location.replace(standaloneUrl.toString());
    return { user: null };
  }

  try {
    const provider = new GoogleAuthProvider();
    provider.addScope('https://www.googleapis.com/auth/drive.file');

    const params: Record<string, string> = {
      include_granted_scopes: 'true',
    };
    if (options.loginHint) {
      params.login_hint = options.loginHint;
    }
    if (options.forceConsent) {
      params.prompt = 'consent';
    } else if (options.switchAccount || !options.loginHint) {
      params.prompt = 'select_account';
    }
    // When returning user has loginHint and does not need fresh consent, omit `prompt`
    // so Google skips account chooser & consent screen and closes automatically.
    provider.setCustomParameters(params);

    const credential = await signInWithPopup(auth, provider);
    const oauthCred = GoogleAuthProvider.credentialFromResult(credential);
    if (oauthCred?.accessToken) {
      setAccessToken(oauthCred.accessToken);
    }
    return { user: credential.user };
  } catch (err: unknown) {
    const code =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';

    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/popup-closed-by-user' ||
      code === 'auth/cancelled-popup-request' ||
      code === 'auth/unauthorized-domain'
    ) {
      return {
        user: null,
        needsExternalBrowser: true,
        errorMessage:
          code === 'auth/unauthorized-domain'
            ? 'Tên miền hiện tại đang được đồng bộ xác thực. Vui lòng thử lại sau giây lát hoặc mở trong trình duyệt mới.'
            : `Cửa sổ đăng nhập bị chặn hoặc đã đóng (${code}). Vui lòng cho phép cửa sổ bật lên hoặc mở bằng Safari / Chrome.`,
      };
    }

    return {
      user: null,
      errorMessage:
        err instanceof Error
          ? err.message
          : 'Không thể đăng nhập bằng Google lúc này. Vui lòng thử lại.',
    };
  }
}

export async function signOutUser(): Promise<void> {
  const uid = auth.currentUser?.uid;
  clearAccessToken();
  resetDriveSessionCache();
  if (uid) {
    await clearUserOfflineData(uid);
  }
  await signOut(auth);
}
