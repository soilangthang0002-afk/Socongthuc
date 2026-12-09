import { useState } from 'react';
import { Check, Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
  alwaysShowGuideOption?: boolean;
}

export function PWAInstallButton({
  compact = false,
  alwaysShowGuideOption = false,
}: PWAInstallButtonProps) {
  const { canInstallNative, isInstalled, isIosSafari, promptInstall } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled) {
    if (!alwaysShowGuideOption) return null;
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE]">
        <Check className="w-3.5 h-3.5" />
        <span>Đã cài đặt trên thiết bị</span>
      </span>
    );
  }

  const shouldRenderButton = canInstallNative || isIosSafari || alwaysShowGuideOption;
  if (!shouldRenderButton) return null;

  const handleClick = async () => {
    if (canInstallNative) {
      await promptInstall();
      return;
    }
    setShowIosGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          compact
            ? 'min-h-[38px] px-2.5 sm:px-3 py-1.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap max-w-full transition-colors'
            : 'min-h-[42px] px-4 py-2 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-2 max-w-full transition-colors'
        }
      >
        {canInstallNative ? (
          <>
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>
              {compact ? (
                <>
                  <span className="hidden min-[380px]:inline">Cài ứng dụng</span>
                  <span className="min-[380px]:hidden">Cài app</span>
                </>
              ) : (
                'Cài đặt ứng dụng (PWA)'
              )}
            </span>
          </>
        ) : (
          <>
            <Smartphone className="w-3.5 h-3.5 shrink-0" />
            <span>
              {compact ? (
                <>
                  <span className="hidden min-[400px]:inline">Thêm vào MH chính</span>
                  <span className="min-[400px]:hidden">Cài app</span>
                </>
              ) : (
                'Hướng dẫn cài vào màn hình chính'
              )}
            </span>
          </>
        )}
      </button>

      {showIosGuide && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-guide-title"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="w-full max-w-md max-h-[90dvh] overflow-y-auto overscroll-contain bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 sm:p-6 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 id="pwa-guide-title" className="text-base font-semibold">
                  Cài đặt Sổ Công Thức như ứng dụng
                </h2>
                <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                  Dùng nhanh toàn màn hình và mở lại ngay cả khi mất mạng.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="min-w-[36px] min-h-[36px] rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                aria-label="Đóng hướng dẫn"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3 text-xs text-[#353836] dark:text-[#D5D8D5]">
              <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2">
                <p className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                  Trên iPhone / iPad (Safari):
                </p>
                <ol className="list-decimal pl-4 space-y-1.5">
                  <li>
                    Nhấn biểu tượng <strong className="inline-flex items-center gap-1"><Share className="w-3.5 h-3.5 inline" /> Chia sẻ (Share)</strong> ở thanh công cụ Safari.
                  </li>
                  <li>
                    Cuộn xuống và chọn <strong>Thêm vào MH chính (Add to Home Screen)</strong>.
                  </li>
                  <li>
                    Nhấn <strong>Thêm (Add)</strong> để hoàn tất.
                  </li>
                </ol>
              </div>

              <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-1.5">
                <p className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                  Trên Chrome / Edge (Desktop hoặc Android):
                </p>
                <p>
                  Nhấn biểu tượng cài đặt trên thanh địa chỉ hoặc mở menu trình duyệt và chọn{' '}
                  <strong>Cài đặt Sổ Công Thức</strong>.
                </p>
              </div>

              <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] leading-relaxed">
                Lưu ý: Dữ liệu công thức và ảnh nằm hoàn toàn trong trình duyệt thiết bị (IndexedDB). Trên Safari/iOS, hãy bật Lưu bền vững nếu được hỗ trợ và tạo bản sao lưu ZIP định kỳ trong Cài đặt.
              </p>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setShowIosGuide(false)}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium"
              >
                Đã hiểu
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
