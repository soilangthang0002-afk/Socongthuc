import { useEffect, useRef } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { CheckCircle2, RefreshCw, X } from 'lucide-react';

interface PwaUpdateBannerProps {
  hasUnsavedDrafts?: boolean;
}

export function PwaUpdateBanner({ hasUnsavedDrafts = false }: PwaUpdateBannerProps) {
  const swRegistrationRef = useRef<ServiceWorkerRegistration | undefined>(undefined);
  const lastUpdateCheckRef = useRef<number>(0);

  const {
    offlineReady: [offlineReady, setOfflineReady],
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      swRegistrationRef.current = registration;
      if (registration && typeof navigator !== 'undefined' && navigator.onLine !== false) {
        lastUpdateCheckRef.current = Date.now();
        void registration.update().catch(() => {});
      }
    },
  });

  useEffect(() => {
    const checkForUpdate = () => {
      const reg = swRegistrationRef.current;
      if (!reg) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastUpdateCheckRef.current < 60_000) return;
      lastUpdateCheckRef.current = now;
      void reg.update().catch(() => {});
    };

    window.addEventListener('pageshow', checkForUpdate);
    document.addEventListener('visibilitychange', checkForUpdate);
    return () => {
      window.removeEventListener('pageshow', checkForUpdate);
      document.removeEventListener('visibilitychange', checkForUpdate);
    };
  }, []);

  if (!needRefresh && !offlineReady) {
    return null;
  }

  return (
    <div className="no-print mb-4">
      {needRefresh ? (
        <div
          role="status"
          className="rounded-2xl bg-[#2F5D50]/10 dark:bg-[#4E9A84]/15 border border-[#2F5D50]/30 dark:border-[#4E9A84]/30 p-3.5 sm:px-4 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <RefreshCw className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
            <div className="min-w-0">
              <p className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                Có phiên bản ứng dụng mới sẵn sàng
              </p>
              <p className="text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                {hasUnsavedDrafts
                  ? 'Bạn nên lưu xong công thức đang chỉnh sửa trước khi tải lại phiên bản mới.'
                  : 'Cập nhật ngay để nhận cải tiến mới nhất cho bộ nhớ đệm ngoại tuyến.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setNeedRefresh(false)}
              className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium"
            >
              Để sau
            </button>
            <button
              type="button"
              onClick={() => void updateServiceWorker(true)}
              className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium"
            >
              Cập nhật ngay
            </button>
          </div>
        </div>
      ) : (
        <div
          role="status"
          className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 p-3 sm:px-4 flex items-center justify-between gap-3 text-xs text-emerald-900 dark:text-emerald-200"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Sổ Công Thức đã sẵn sàng hoạt động ngoại tuyến (Offline).</span>
          </div>
          <button
            type="button"
            onClick={() => setOfflineReady(false)}
            className="min-w-[32px] min-h-[32px] flex items-center justify-center rounded-lg hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
            aria-label="Đóng thông báo ngoại tuyến"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}
