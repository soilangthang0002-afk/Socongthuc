import { useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  Loader2,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  BackupProgressEvent,
  BackupValidationResult,
  ConflictResolutionMode,
  RestoreExecutionResult,
  RestoreStrategy,
  SelectiveRestoreGroups,
} from '../../types/backup';

interface BackupRestoreModalProps {
  open: boolean;
  fileName: string;
  validation: BackupValidationResult | null;
  isValidating: boolean;
  progress: BackupProgressEvent | null;
  restoreResult: RestoreExecutionResult | null;
  restoreError: string | null;
  isRestoring: boolean;
  onClose: () => void;
  onConfirmRestore: (options: {
    strategy: RestoreStrategy;
    conflictMode: ConflictResolutionMode;
    groups: SelectiveRestoreGroups;
  }) => Promise<void>;
}

export function BackupRestoreModal({
  open,
  fileName,
  validation,
  isValidating,
  progress,
  restoreResult,
  restoreError,
  isRestoring,
  onClose,
  onConfirmRestore,
}: BackupRestoreModalProps) {
  const [strategy, setStrategy] = useState<RestoreStrategy>('merge');
  const [conflictMode, setConflictMode] = useState<ConflictResolutionMode>('keep_existing');
  const [groups, setGroups] = useState<SelectiveRestoreGroups>({
    recipesAndImages: true,
    shoppingLists: true,
    drafts: true,
    categories: true,
    settings: false,
  });
  const [confirmOverwriteChecked, setConfirmOverwriteChecked] = useState(false);

  if (!open) return null;

  const staged = validation?.staged;
  const conflicts = validation?.conflicts;
  const hasAnyConflict = Boolean(conflicts && conflicts.totalConflicts > 0);
  const needsExplicitDestructiveConfirm =
    strategy === 'replace' || (hasAnyConflict && conflictMode === 'replace_existing');

  const selectiveNoneChosen =
    strategy === 'selective' &&
    !groups.recipesAndImages &&
    !groups.shoppingLists &&
    !groups.drafts &&
    !groups.categories &&
    !groups.settings;

  const canExecute =
    Boolean(validation?.valid && staged) &&
    !isValidating &&
    !isRestoring &&
    !restoreResult &&
    !selectiveNoneChosen &&
    (!needsExplicitDestructiveConfirm || confirmOverwriteChecked);

  const formatDate = (iso: string) => {
    try {
      return new Date(iso).toLocaleString('vi-VN');
    } catch {
      return iso;
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-modal-title"
      onClick={() => !isRestoring && onClose()}
    >
      <div
        className="w-full max-w-2xl max-h-[90dvh] flex flex-col bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <ArchiveRestore className="w-5 h-5 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
            <div className="min-w-0">
              <h2 id="restore-modal-title" className="text-base sm:text-lg font-semibold">
                Khôi phục dữ liệu từ bản sao lưu ZIP
              </h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate max-w-full">
                {fileName}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isRestoring}
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] disabled:opacity-40 shrink-0"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5 space-y-4">
          {isValidating && (
            <div className="py-10 text-center space-y-3">
              <Loader2 className="w-7 h-7 animate-spin mx-auto text-[#2F5D50] dark:text-[#7AC4AE]" />
              <p className="text-sm font-medium">
                {progress?.message || 'Đang giải nén, kiểm tra checksum SHA-256 và đối chiếu cấu trúc...'}
              </p>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                Dữ liệu hiện tại trên thiết bị chưa bị thay đổi.
              </p>
            </div>
          )}

          {!isValidating && validation && !validation.valid && (
            <div className="rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 p-4 space-y-2 text-xs text-red-900 dark:text-red-200">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <ShieldAlert className="w-4 h-4 shrink-0" />
                <span>Không thể khôi phục từ tệp ZIP này</span>
              </div>
              <ul className="list-disc pl-5 space-y-1">
                {validation.blockingErrors.map((err, i) => (
                  <li key={i}>{err}</li>
                ))}
              </ul>
              <p className="pt-1 text-red-800/90 dark:text-red-300/80">
                Toàn bộ dữ liệu công thức hiện có trên máy bạn vẫn được giữ nguyên 100%.
              </p>
            </div>
          )}

          {!isValidating && validation?.valid && staged && !restoreResult && (
            <>
              {/* Manifest Summary */}
              <div className="rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                    Thông tin bản sao lưu đã xác thực SHA-256
                  </span>
                  <span className="text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                    Xuất lúc: {formatDate(staged.manifest.exportedAt)} · App v
                    {staged.manifest.appVersion} (Schema v{staged.manifest.schemaVersion})
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs tabular-nums">
                  <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">Công thức</p>
                    <p className="text-sm font-semibold mt-0.5">{staged.recipes.length}</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">Ảnh (Blob)</p>
                    <p className="text-sm font-semibold mt-0.5">{staged.images.length}</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">Mua sắm</p>
                    <p className="text-sm font-semibold mt-0.5">{staged.shoppingLists.length}</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">Bản nháp</p>
                    <p className="text-sm font-semibold mt-0.5">{staged.drafts.length}</p>
                  </div>
                  <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">Danh mục phụ</p>
                    <p className="text-sm font-semibold mt-0.5">{staged.categories.length}</p>
                  </div>
                </div>

                {validation.warnings.length > 0 && (
                  <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                    {validation.warnings.map((w, i) => (
                      <p key={i}>· {w}</p>
                    ))}
                  </div>
                )}
              </div>

              {/* Strategy Selection */}
              <div className="space-y-2.5">
                <p className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                  Chọn phương thức khôi phục:
                </p>

                <label className="flex items-start gap-3 p-3 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] cursor-pointer hover:bg-[#FAFAF8] dark:hover:bg-[#121413]">
                  <input
                    type="radio"
                    name="restore_strategy"
                    checked={strategy === 'merge'}
                    onChange={() => {
                      setStrategy('merge');
                      setConfirmOverwriteChecked(false);
                    }}
                    className="mt-1"
                  />
                  <div className="text-xs space-y-0.5">
                    <p className="font-semibold text-sm">Gộp với dữ liệu hiện tại (Khuyên dùng)</p>
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">
                      Giữ dữ liệu hiện có trên máy và nhập thêm dữ liệu từ bản sao lưu, có tùy chọn xử lý bản trùng ID.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-3 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] cursor-pointer hover:bg-[#FAFAF8] dark:hover:bg-[#121413]">
                  <input
                    type="radio"
                    name="restore_strategy"
                    checked={strategy === 'selective'}
                    onChange={() => {
                      setStrategy('selective');
                      setConfirmOverwriteChecked(false);
                    }}
                    className="mt-1"
                  />
                  <div className="text-xs space-y-0.5">
                    <p className="font-semibold text-sm">Chỉ nhập các nhóm dữ liệu đã chọn</p>
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">
                      Chọn lọc nhập Công thức + Ảnh, Danh sách mua sắm, Bản nháp, Danh mục hoặc Cài đặt.
                    </p>
                  </div>
                </label>

                <label className="flex items-start gap-3 p-3 rounded-xl border border-red-200 dark:border-red-900/50 cursor-pointer hover:bg-red-50/40 dark:hover:bg-red-950/20">
                  <input
                    type="radio"
                    name="restore_strategy"
                    checked={strategy === 'replace'}
                    onChange={() => {
                      setStrategy('replace');
                      setConfirmOverwriteChecked(false);
                    }}
                    className="mt-1"
                  />
                  <div className="text-xs space-y-0.5">
                    <p className="font-semibold text-sm text-red-700 dark:text-red-300">
                      Thay thế toàn bộ dữ liệu hiện tại
                    </p>
                    <p className="text-[#5C615E] dark:text-[#A4A9A5]">
                      Xóa sạch dữ liệu cục bộ hiện tại và khôi phục nguyên trạng từ tệp ZIP này (trong một giao dịch nguyên tử).
                    </p>
                  </div>
                </label>
              </div>

              {/* Selective checkboxes */}
              {strategy === 'selective' && (
                <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2 text-xs">
                  <p className="font-semibold">Chọn nhóm dữ liệu cần nhập:</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {[
                      {
                        key: 'recipesAndImages' as const,
                        label: `Công thức & Ảnh (${staged.recipes.length} / ${staged.images.length})`,
                      },
                      {
                        key: 'shoppingLists' as const,
                        label: `Danh sách mua sắm (${staged.shoppingLists.length})`,
                      },
                      {
                        key: 'drafts' as const,
                        label: `Bản nháp chưa lưu (${staged.drafts.length})`,
                      },
                      {
                        key: 'categories' as const,
                        label: `Danh mục phụ (${staged.categories.length})`,
                      },
                      {
                        key: 'settings' as const,
                        label: 'Cài đặt giao diện & đơn vị',
                      },
                    ].map((opt) => (
                      <label key={opt.key} className="inline-flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={groups[opt.key]}
                          onChange={(e) =>
                            setGroups((prev) => ({ ...prev, [opt.key]: e.target.checked }))
                          }
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              {/* Conflict Resolution when Merge / Selective */}
              {strategy !== 'replace' && hasAnyConflict && conflicts && (
                <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 space-y-2.5 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>
                      Phát hiện {conflicts.totalConflicts} mục trùng ID với dữ liệu hiện có (
                      {conflicts.recipeIds.length} công thức, {conflicts.shoppingListIds.length} danh
                      sách, {conflicts.draftIds.length} bản nháp)
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="conflict_mode"
                        checked={conflictMode === 'keep_existing'}
                        onChange={() => {
                          setConflictMode('keep_existing');
                          setConfirmOverwriteChecked(false);
                        }}
                      />
                      <span>Giữ bản hiện có trên máy (bỏ qua các mục trùng ID)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="conflict_mode"
                        checked={conflictMode === 'import_as_new'}
                        onChange={() => {
                          setConflictMode('import_as_new');
                          setConfirmOverwriteChecked(false);
                        }}
                      />
                      <span>Nhập thành bản mới với ID mới (tự động cập nhật liên kết ảnh &amp; danh sách)</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer text-red-700 dark:text-red-300">
                      <input
                        type="radio"
                        name="conflict_mode"
                        checked={conflictMode === 'replace_existing'}
                        onChange={() => {
                          setConflictMode('replace_existing');
                          setConfirmOverwriteChecked(false);
                        }}
                      />
                      <span>Ghi đè các bản trùng ID bằng bản từ tệp sao lưu</span>
                    </label>
                  </div>
                </div>
              )}

              {/* Explicit Confirmation for Destructive Replace */}
              {needsExplicitDestructiveConfirm && (
                <label className="flex items-start gap-2.5 p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-900 dark:text-red-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmOverwriteChecked}
                    onChange={(e) => setConfirmOverwriteChecked(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Tôi hiểu hành động này sẽ{' '}
                    {strategy === 'replace'
                      ? 'xóa toàn bộ dữ liệu hiện tại trên thiết bị và thay bằng bản sao lưu'
                      : 'ghi đè các mục trùng ID hiện có'}
                    .
                  </span>
                </label>
              )}

              {isRestoring && progress && (
                <div className="p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center gap-2.5 text-xs">
                  <Loader2 className="w-4 h-4 animate-spin text-[#2F5D50] dark:text-[#7AC4AE]" />
                  <span>{progress.message}</span>
                </div>
              )}

              {restoreError && (
                <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 text-xs text-red-900 dark:text-red-200">
                  {restoreError}
                </div>
              )}
            </>
          )}

          {/* Post-Restore Verification Report */}
          {restoreResult && (
            <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 p-4 space-y-3 text-xs text-emerald-900 dark:text-emerald-200">
              <div className="flex items-center gap-2 text-sm font-semibold">
                <CheckCircle2 className="w-5 h-5 shrink-0" />
                <span>Khôi phục và kiểm tra sau khôi phục thành công</span>
              </div>
              <p className="tabular-nums">
                Dữ liệu hiện có trong IndexedDB: {restoreResult.counts.recipes} công thức ·{' '}
                {restoreResult.counts.images} ảnh · {restoreResult.counts.shoppingLists} danh sách
                mua sắm · {restoreResult.counts.drafts} bản nháp ·{' '}
                {restoreResult.counts.categories} danh mục phụ.
                {restoreResult.remappedIdCount > 0 &&
                  ` (Đã cấp ID mới an toàn cho ${restoreResult.remappedIdCount} mục trùng).`}
              </p>
              {restoreResult.verificationWarnings.length > 0 && (
                <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 text-amber-900 dark:text-amber-200 space-y-1">
                  {restoreResult.verificationWarnings.map((w, i) => (
                    <p key={i}>· {w}</p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 sm:px-5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-end gap-2 bg-[#FAFAF8] dark:bg-[#121413]">
          {restoreResult ? (
            <button
              type="button"
              onClick={onClose}
              className="min-h-[40px] px-5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium"
            >
              Hoàn tất
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isRestoring}
                onClick={onClose}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium disabled:opacity-50"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={!canExecute}
                onClick={() =>
                  void onConfirmRestore({
                    strategy,
                    conflictMode,
                    groups,
                  })
                }
                className={`min-h-[40px] px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 ${
                  strategy === 'replace'
                    ? 'bg-red-600 hover:bg-red-700 text-white'
                    : 'bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] text-white dark:text-[#121413]'
                }`}
              >
                {isRestoring ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Đang khôi phục...</span>
                  </>
                ) : (
                  <span>Xác nhận khôi phục</span>
                )}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
