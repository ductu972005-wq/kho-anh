import { useEffect, useRef, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';

interface DrivePhotoThumbProps {
  photoId: string;
  cachedUrl?: string;
  alt: string;
  className?: string;
  onRequestLoad: (photoId: string) => Promise<string | null>;
}

export function DrivePhotoThumb({
  photoId,
  cachedUrl,
  alt,
  className = '',
  onRequestLoad,
}: DrivePhotoThumbProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [url, setUrl] = useState<string | null>(cachedUrl || null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (cachedUrl) {
      setUrl(cachedUrl);
      setFailed(false);
    }
  }, [cachedUrl]);

  useEffect(() => {
    if (url) return;
    const node = containerRef.current;
    if (!node) return;

    let cancelled = false;
    setFailed(false);
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        void onRequestLoad(photoId).then((loaded) => {
          if (cancelled) return;
          if (loaded) {
            setUrl(loaded);
            setFailed(false);
          } else {
            setFailed(true);
          }
        });
      },
      { rootMargin: '250px' }
    );

    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [photoId, url, onRequestLoad]);

  return (
    <div ref={containerRef} className="h-full w-full bg-[#EAE7E0]">
      {url ? (
        <img src={url} alt={alt} className={className} />
      ) : failed ? (
        <div className="flex h-full w-full items-center justify-center text-[#9A9891]">
          <ImageIcon className="h-6 w-6" />
        </div>
      ) : (
        <div className="h-full w-full animate-pulse bg-[#EAE7E0]" />
      )}
    </div>
  );
}
