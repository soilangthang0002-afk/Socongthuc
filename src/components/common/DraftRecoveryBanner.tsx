import { FileEdit, RotateCcw, Trash2 } from 'lucide-react';
import { Draft, MAIN_CATEGORY_LABELS } from '../../types/recipe';

interface DraftRecoveryBannerProps {
  drafts: Draft[];
  onResumeDraft: (draft: Draft) => void;
  onDiscardDraft: (draftId: string) => void;
}

export function DraftRecoveryBanner({
  drafts,
  onResumeDraft,
  onDiscardDraft,
}: DraftRecoveryBannerProps) {
  if (drafts.length === 0) return null;

  const formatTime = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        day: '2-digit',
        month: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  return (
    <section
      aria-label="Khôi phục bản nháp chưa lưu"
      className="bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-4 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-amber-100 dark:bg-amber-900/50 text-amber-800 dark:text-amber-300 flex items-center justify-center shrink-0">
          <FileEdit className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-amber-950 dark:text-amber-200">
            Phát hiện {drafts.length} bản nháp công thức chưa lưu chính thức
          </h3>
          <p className="text-xs text-amber-800/90 dark:text-amber-300/80 mt-0.5">
            Dữ liệu đang nhập trước đó đã được bảo vệ trong IndexedDB. Chọn một bản nháp để tiếp tục hoặc xóa nếu không cần nữa.
          </p>

          <div className="mt-3 space-y-2">
            {drafts.map((draft) => {
              const title = draft.data?.vietnameseName?.trim() || 'Công thức chưa đặt tên';
              const categoryLabel =
                MAIN_CATEGORY_LABELS[draft.mainCategory] ||
                MAIN_CATEGORY_LABELS[draft.data?.mainCategory] ||
                'Công thức';
              const modeLabel =
                draft.formType === 'edit'
                  ? 'Đang sửa'
                  : draft.formType === 'ai_review'
                    ? 'Xem lại nhập liệu'
                    : 'Tạo mới';

              return (
                <div
                  key={draft.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white/90 dark:bg-[#1A1D1B]/90 border border-amber-200/80 dark:border-amber-900/40 rounded-xl px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                      {title}
                    </p>
                    <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                      {modeLabel} · {categoryLabel} · Lưu lúc {formatTime(draft.lastSavedAt)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => onResumeDraft(draft)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 hover:opacity-90 transition-opacity whitespace-nowrap"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Khôi phục
                    </button>
                    <button
                      type="button"
                      onClick={() => onDiscardDraft(draft.id)}
                      className="min-h-[38px] min-w-[38px] px-2.5 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#5C615E] dark:text-[#A4A9A5] hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 inline-flex items-center justify-center transition-colors"
                      aria-label={`Xóa bản nháp ${title}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
