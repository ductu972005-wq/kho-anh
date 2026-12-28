import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  CloudUpload,
  Loader2,
  RefreshCcw,
  Smartphone,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import type { PhotoQualityMode } from '../types';

export interface CapturedBurstShot {
  blob: Blob;
  previewUrl: string;
  width: number;
  height: number;
  takenAt: number;
  fileName: string;
  title: string;
}

interface CameraBurstModalProps {
  qualityMode: PhotoQualityMode;
  onChangeQualityMode: (mode: PhotoQualityMode) => void;
  activeAlbumName: string | null;
  queueStats: { queued: number; uploaded: number; failed: number };
  onCaptureShot: (shot: CapturedBurstShot) => void;
  onFallbackNativeCamera: () => void;
  onClose: () => void;
}

function formatShotTitle(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `Ảnh ${pad(d.getHours())}h${pad(d.getMinutes())}-${pad(d.getSeconds())} ${pad(d.getDate())}-${pad(d.getMonth() + 1)}`;
}

export function CameraBurstModal({
  qualityMode,
  onChangeQualityMode,
  activeAlbumName,
  queueStats,
  onCaptureShot,
  onFallbackNativeCamera,
  onClose,
}: CameraBurstModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const [shotCount, setShotCount] = useState(0);
  const [lastThumb, setLastThumb] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    const s = streamRef.current;
    if (s) {
      s.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    setCameraReady(false);
    setTorchSupported(false);
    setTorchOn(false);
  }, []);

  const startCamera = useCallback(
    async (facing: 'environment' | 'user') => {
      stopStream();
      setCameraError(null);

      if (!navigator.mediaDevices?.getUserMedia) {
        setCameraError(
          'Trình duyệt này không hỗ trợ mở camera trực tiếp. Bạn có thể dùng Camera mặc định của máy.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facing },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }

        // Check hardware torch capability (supported on many Android & some mobile browsers)
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as { torch?: boolean };
          setTorchSupported(Boolean(caps.torch));
        }

        setCameraReady(true);
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setCameraError(
            'Bạn chưa cấp quyền truy cập Camera cho Safari/trình duyệt. Hãy vào Cài đặt Safari → Camera → Cho phép, hoặc dùng nút Mở Camera máy bên dưới.'
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          setCameraError('Không tìm thấy camera trên thiết bị này.');
        } else {
          setCameraError(
            'Không thể khởi động camera trực tiếp lúc này. Bạn có thể bấm Mở Camera máy bên dưới.'
          );
        }
      }
    },
    [stopStream]
  );

  useEffect(() => {
    void startCamera(facingMode);
    return () => {
      stopStream();
    };
  }, [facingMode, startCamera, stopStream]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      // Ignore if device refuses torch constraint
    }
  };

  const handleSnap = () => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth === 0 || video.videoHeight === 0) return;

    // Instant crisp shutter feedback (non-blocking — user can tap again immediately!)
    setFlashing(true);
    window.setTimeout(() => setFlashing(false), 110);

    const maxDim = qualityMode === 'hd' ? 1920 : 1280;
    const quality = qualityMode === 'hd' ? 0.88 : 0.78;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    const canvas = canvasRef.current || document.createElement('canvas');
    canvasRef.current = canvas;
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Mirror selfie camera naturally
    if (facingMode === 'user') {
      ctx.save();
      ctx.translate(width, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(video, 0, 0, width, height);
      ctx.restore();
    } else {
      ctx.drawImage(video, 0, 0, width, height);
    }

    const takenAt = Date.now();
    const title = formatShotTitle(takenAt);
    const fileName = `IMG_${takenAt}.jpg`;

    setShotCount((c) => c + 1);

    // Async native encoding (does not freeze UI during rapid burst shooting)
    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const previewUrl = URL.createObjectURL(blob);
        setLastThumb(previewUrl);
        onCaptureShot({
          blob,
          previewUrl,
          width,
          height,
          takenAt,
          fileName,
          title,
        });
      },
      'image/jpeg',
      quality
    );
  };

  const pendingCount = Math.max(0, queueStats.queued - queueStats.uploaded - queueStats.failed);

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black text-white select-none"
      role="dialog"
      aria-modal="true"
      aria-label="Camera chụp liên tục"
    >
      {/* Top Camera HUD */}
      <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2 bg-gradient-to-b from-black/80 to-transparent z-10">
        <button
          type="button"
          onClick={() => {
            stopStream();
            onClose();
          }}
          className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 backdrop-blur-xs"
          aria-label="Đóng camera"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Live album + quality selector */}
        <div className="flex items-center gap-2">
          <div className="flex items-center rounded-full bg-white/15 p-0.5 text-[11px] backdrop-blur-xs">
            <button
              type="button"
              onClick={() => onChangeQualityMode('hd')}
              className={`rounded-full px-2.5 py-1 font-semibold transition-colors ${
                qualityMode === 'hd' ? 'bg-white text-black' : 'text-white/80'
              }`}
            >
              Full HD
            </button>
            <button
              type="button"
              onClick={() => onChangeQualityMode('compact')}
              className={`rounded-full px-2.5 py-1 font-semibold transition-colors ${
                qualityMode === 'compact' ? 'bg-white text-black' : 'text-white/80'
              }`}
            >
              HD Nhẹ
            </button>
          </div>

          {torchSupported && (
            <button
              type="button"
              onClick={() => void toggleTorch()}
              className={`flex h-9 w-9 items-center justify-center rounded-full backdrop-blur-xs ${
                torchOn ? 'bg-amber-400 text-black' : 'bg-white/15 text-white'
              }`}
              aria-label="Bật tắt đèn flash"
            >
              {torchOn ? <Zap className="h-4 w-4" /> : <ZapOff className="h-4 w-4" />}
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => {
            stopStream();
            onFallbackNativeCamera();
          }}
          className="inline-flex h-9 items-center gap-1 rounded-full bg-white/15 px-3 text-[11px] font-medium text-white/90 hover:bg-white/25 backdrop-blur-xs"
          title="Dùng camera mặc định của máy"
        >
          <Smartphone className="h-3.5 w-3.5" />
          <span className="hidden xs:inline">Camera máy</span>
        </button>
      </div>

      {/* Live status pill */}
      <div className="flex justify-center px-4 pb-1 z-10 pointer-events-none">
        <div className="inline-flex items-center gap-2 rounded-full bg-black/55 border border-white/15 px-3 py-1 text-[11px] text-white/90 backdrop-blur-xs">
          {pendingCount > 0 ? (
            <>
              <CloudUpload className="h-3.5 w-3.5 text-[#FF7A55] animate-pulse" />
              <span>
                Đang lưu nền vào Drive: {queueStats.uploaded}/{queueStats.queued} ảnh
              </span>
            </>
          ) : queueStats.queued > 0 ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              <span>Đã lưu xong {queueStats.uploaded} ảnh lên Drive</span>
            </>
          ) : (
            <span>
              Chụp liên tục → tự lưu vào{' '}
              <strong>{activeAlbumName || 'Kho Ảnh (Drive)'}</strong>
            </span>
          )}
        </div>
      </div>

      {/* Camera Viewfinder */}
      <div className="relative flex-1 min-h-0 overflow-hidden bg-black flex items-center justify-center">
        {cameraError ? (
          <div className="mx-6 max-w-sm rounded-3xl bg-[#1C1C1B] border border-white/15 p-6 text-center space-y-4">
            <AlertCircle className="mx-auto h-10 w-10 text-[#FF7A55]" />
            <p className="text-sm text-white/90 leading-relaxed">{cameraError}</p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  stopStream();
                  onFallbackNativeCamera();
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-2xl bg-[#D95D39] px-4 py-3 text-sm font-semibold text-white"
              >
                <Camera className="h-4 w-4" />
                <span>Mở Camera mặc định của máy</span>
              </button>
              <button
                type="button"
                onClick={() => void startCamera(facingMode)}
                className="w-full rounded-2xl bg-white/10 px-4 py-2.5 text-xs font-medium text-white hover:bg-white/20"
              >
                Thử mở lại camera trực tiếp
              </button>
            </div>
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={`h-full w-full object-cover ${
                facingMode === 'user' ? 'scale-x-[-1]' : ''
              }`}
            />
            {!cameraReady && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/70">
                <Loader2 className="h-8 w-8 animate-spin text-white" />
                <span className="text-xs text-white/75">Đang mở camera...</span>
              </div>
            )}
            {/* Crisp shutter flash overlay */}
            {flashing && (
              <div className="pointer-events-none absolute inset-0 bg-white/75 transition-opacity" />
            )}
          </>
        )}
      </div>

      {/* Bottom Shutter Control Deck */}
      <div className="bg-black/95 px-6 pt-4 pb-safe">
        <div className="mx-auto flex max-w-md items-center justify-between">
          {/* Last captured photo thumbnail + count */}
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="relative flex h-13 w-13 items-center justify-center overflow-hidden rounded-2xl border-2 border-white/30 bg-white/10"
            title="Xem ảnh vừa chụp"
          >
            {lastThumb ? (
              <img src={lastThumb} alt="Ảnh vừa chụp" className="h-full w-full object-cover" />
            ) : (
              <Camera className="h-5 w-5 text-white/40" />
            )}
            {shotCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#D95D39] px-1 text-[10px] font-bold text-white shadow">
                {shotCount}
              </span>
            )}
          </button>

          {/* Giant tactile rapid-fire shutter button */}
          <button
            type="button"
            disabled={!cameraReady}
            onClick={handleSnap}
            className="group relative flex h-20 w-20 items-center justify-center rounded-full border-4 border-white p-1.5 transition-transform active:scale-90 disabled:opacity-40"
            aria-label="Chụp ảnh"
          >
            <span className="h-full w-full rounded-full bg-white group-active:bg-[#D95D39] transition-colors" />
          </button>

          {/* Switch Front/Rear Camera */}
          <button
            type="button"
            disabled={!cameraReady}
            onClick={() =>
              setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
            }
            className="flex h-13 w-13 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 transition-colors disabled:opacity-40"
            aria-label="Đổi camera trước/sau"
          >
            <RefreshCcw className="h-5 w-5" />
          </button>
        </div>

        <p className="mt-2.5 text-center text-[11px] text-white/55">
          Chạm liên tiếp vào nút tròn để chụp nhiều tấm — ảnh tự lưu nền lên Google Drive
        </p>
      </div>
    </div>
  );
}
