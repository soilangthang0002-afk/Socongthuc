import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, Info, X } from 'lucide-react';
import { tryOpenPhotosApp } from '../../utils/photosAppLauncher';

interface PhotoSavedNoticeCardProps {
  savedCount: number;
  onDismiss: () => void;
}

export function PhotoSavedNoticeCard({
  savedCount,
  onDismiss,
}: PhotoSavedNoticeCardProps) {
  const [photosFallbackNote, setPhotosFallbackNote] = useState<'none' | 'manual_guide' | 'attempted'>('none');
  const cancelAttemptRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cancelAttemptRef.current?.();
      cancelAttemptRef.current = null;
    };
  }, []);

  const handleOpenPhotos = () => {
    cancelAttemptRef.current?.();
    const res = tryOpenPhotosApp({
      onNeedManualGuide: () => {
        setPhotosFallbackNote('manual_guide');
      },
      onBackgroundTransition: () => {
        setPhotosFallbackNote('attempted');
      },
    });
    cancelAttemptRef.current = res.cancel;
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="p-4 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/60 space-y-3"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <CheckCircle2 className="w-5 h-5 text-emerald-700 dark:text-emerald-300 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-emerald-950 dark:text-emerald-100">
              Ảnh đã được lưu vào Sổ Công Thức!
              {savedCount > 1 ? ` (${savedCount} ảnh)` : ''}
            </p>
            <p className="text-xs text-emerald-900/90 dark:text-emerald-200/90 leading-relaxed">
              Ảnh hiện đã có bản sao riêng trong ứng dụng. Bạn có thể xoá ảnh gốc trong Photos để tiết kiệm dung lượng. Việc xoá ảnh gốc không ảnh hưởng đến ảnh trong Sổ Công Thức.
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            cancelAttemptRef.current?.();
            onDismiss();
          }}
          className="w-8 h-8 rounded-lg flex items-center justify-center text-emerald-800/70 dark:text-emerald-300/80 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 shrink-0"
          aria-label="Đóng thông báo đã lưu ảnh"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {photosFallbackNote === 'manual_guide' && (
        <div className="p-3 rounded-xl bg-white/85 dark:bg-[#121413]/80 border border-emerald-200/80 dark:border-emerald-900/50 text-xs text-[#1A1C1B] dark:text-[#F2F1EC] flex items-start gap-2">
          <Info className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Trình duyệt hoặc iPhone không cho phép mở thẳng ứng dụng Ảnh từ chế độ này. Bạn hãy thoát tạm ra màn hình chính, mở ứng dụng{' '}
            <strong>Ảnh (Photos)</strong> và tự tìm xoá ảnh gốc nếu muốn giải phóng dung lượng.
          </p>
        </div>
      )}

      {photosFallbackNote === 'attempted' && (
        <div className="p-3 rounded-xl bg-white/85 dark:bg-[#121413]/80 border border-emerald-200/80 dark:border-emerald-900/50 text-xs text-[#5C615E] dark:text-[#A4A9A5] flex items-start gap-2">
          <Info className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            Nếu ứng dụng Ảnh chưa tự mở, bạn có thể mở thủ công ứng dụng{' '}
            <strong>Ảnh (Photos)</strong> trên iPhone để tự tìm và xoá ảnh gốc.
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => {
            cancelAttemptRef.current?.();
            onDismiss();
          }}
          className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-white dark:bg-[#1A1D1B] text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] hover:bg-emerald-50 dark:hover:bg-[#232725]"
        >
          Để sau
        </button>
        <button
          type="button"
          onClick={handleOpenPhotos}
          className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5"
        >
          <span>Mở Photos</span>
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
