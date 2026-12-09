import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Search,
  ShieldCheck,
  WifiOff,
  X,
} from 'lucide-react';
import { imageService, MAX_IMAGES_PER_RECIPE } from '../../services/imageService';
import {
  downloadWikimediaImageBlob,
  searchWikimediaFoodImages,
  WikimediaSearchCandidate,
} from '../../services/import/wikimediaImageService';
import { RecipeImage } from '../../types/recipe';

interface WikimediaImagePickerModalProps {
  open: boolean;
  initialQuery: string;
  alternateQuery?: string;
  hasExistingImages: boolean;
  hasExistingCover: boolean;
  isOffline: boolean;
  recipeOrDraftId: string;
  currentImageCount: number;
  onClose: () => void;
  onImageSaved: (saved: RecipeImage, setAsCover: boolean) => void;
}

export function WikimediaImagePickerModal({
  open,
  initialQuery,
  alternateQuery,
  hasExistingImages,
  hasExistingCover,
  isOffline,
  recipeOrDraftId,
  currentImageCount,
  onClose,
  onImageSaved,
}: WikimediaImagePickerModalProps) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<WikimediaSearchCandidate[]>([]);
  const [filteredLicenseCount, setFilteredLicenseCount] = useState(0);
  const [hasSearched, setHasSearched] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [selectedCandidate, setSelectedCandidate] = useState<WikimediaSearchCandidate | null>(null);
  const [setAsCover, setSetAsCover] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const searchAbortRef = useRef<AbortController | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);

  const cancelInFlight = useCallback(() => {
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    downloadAbortRef.current?.abort();
    downloadAbortRef.current = null;
  }, []);

  const runSearch = useCallback(
    async (rawTerm: string) => {
      const term = rawTerm.trim();
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setSelectedCandidate(null);
      setDownloadError(null);
      setSearchError(null);

      if (!term) {
        setResults([]);
        setFilteredLicenseCount(0);
        setHasSearched(false);
        setSearchError('Vui lòng nhập tên món ăn để tìm ảnh minh họa.');
        return;
      }

      setIsSearching(true);
      try {
        const res = await searchWikimediaFoodImages(term, controller.signal);
        if (controller.signal.aborted) return;

        setHasSearched(true);
        setFilteredLicenseCount(res.filteredMissingLicenseCount);
        if (!res.ok) {
          setResults([]);
          setSearchError(res.message || 'Không thể tìm ảnh từ Wikimedia Commons.');
        } else {
          setResults(res.items);
        }
      } finally {
        if (searchAbortRef.current === controller) {
          searchAbortRef.current = null;
          setIsSearching(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!open) {
      cancelInFlight();
      return;
    }

    const defaultTerm = initialQuery.trim() || (alternateQuery?.trim() ?? '');
    setQuery(defaultTerm);
    setResults([]);
    setFilteredLicenseCount(0);
    setHasSearched(false);
    setSearchError(null);
    setSelectedCandidate(null);
    setDownloadError(null);
    setIsDownloading(false);
    setSetAsCover(!hasExistingCover);

    if (defaultTerm && !isOffline) {
      void runSearch(defaultTerm);
    }

    return () => {
      cancelInFlight();
    };
  }, [open, initialQuery, alternateQuery, hasExistingCover, isOffline, runSearch, cancelInFlight]);

  if (!open) return null;

  const isAtImageLimit = currentImageCount >= MAX_IMAGES_PER_RECIPE;
  const trimmedAlt = alternateQuery?.trim() || '';
  const showAlternateChip =
    Boolean(trimmedAlt) && trimmedAlt.toLowerCase() !== query.trim().toLowerCase();

  const handleClose = () => {
    cancelInFlight();
    onClose();
  };

  const handleConfirmUseImage = async () => {
    if (!selectedCandidate || isDownloading || isAtImageLimit) return;

    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;

    setIsDownloading(true);
    setDownloadError(null);

    try {
      const downloaded = await downloadWikimediaImageBlob(selectedCandidate, controller.signal);
      if (controller.signal.aborted) return;

      const saved = await imageService.storeExternalImageBlob(downloaded.blob, {
        recipeId: recipeOrDraftId,
        role: setAsCover ? 'cover' : 'gallery',
        order: currentImageCount,
        fileName: downloaded.fileName,
        sourceUrl: downloaded.attribution.descriptionPageUrl,
        sourceType: 'wikimedia_commons',
        attribution: downloaded.attribution,
      });

      if (controller.signal.aborted) return;
      onImageSaved(saved, setAsCover);
      onClose();
    } catch (err) {
      if (controller.signal.aborted) return;
      setDownloadError(
        err instanceof Error
          ? err.message
          : 'Không thể tải và lưu ảnh từ Wikimedia Commons.'
      );
    } finally {
      if (downloadAbortRef.current === controller) {
        downloadAbortRef.current = null;
        setIsDownloading(false);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="wikimedia-picker-title"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-3xl max-h-[90dvh] bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl shadow-xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#2F5D50]/10 dark:bg-[#4E9A84]/15 text-[#2F5D50] dark:text-[#7AC4AE] flex items-center justify-center shrink-0">
              <ImageIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2
                id="wikimedia-picker-title"
                className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate"
              >
                Tìm ảnh minh họa từ Wikimedia Commons
              </h2>
              <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] truncate">
                Chỉ hiển thị ảnh có thông tin tác giả và giấy phép mở rõ ràng; lưu ngoại tuyến vào thiết bị.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
            className="w-10 h-10 rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] shrink-0"
            aria-label="Đóng cửa sổ tìm ảnh"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Search Input Bar (kept in list view or available to jump back) */}
        <div className="px-4 sm:px-6 py-3 border-b border-[#F0EFEA] dark:border-[#242826] bg-[#FAFAF8] dark:bg-[#121413] space-y-2 shrink-0">
          <div
            className="flex flex-col sm:flex-row gap-2"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                e.stopPropagation();
                void runSearch(query);
              }
            }}
          >
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-[#5C615E] dark:text-[#A4A9A5] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Nhập tên món bằng tiếng Việt, tiếng Séc hoặc tiếng Anh..."
                className="w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-xl bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
              />
            </div>

            <button
              type="button"
              onClick={() => void runSearch(query)}
              disabled={isSearching || isOffline}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center justify-center gap-2 disabled:opacity-50 shrink-0"
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Đang tìm...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  <span>Tìm kiếm</span>
                </>
              )}
            </button>
          </div>

          {showAlternateChip && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#5C615E] dark:text-[#A4A9A5] min-w-0">
              <span>Gợi ý khác:</span>
              <button
                type="button"
                disabled={isSearching || isOffline}
                onClick={() => {
                  setQuery(trimmedAlt);
                  void runSearch(trimmedAlt);
                }}
                className="px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] hover:border-[#2F5D50] text-[#2F5D50] dark:text-[#7AC4AE] font-medium truncate max-w-full sm:max-w-[260px]"
              >
                {trimmedAlt}
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-4">
          {isOffline && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">Thiết bị đang ngoại tuyến</p>
                <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/80">
                  Cần kết nối Internet để tìm và tải ảnh mới từ Wikimedia Commons. Ảnh đã lưu trong Sổ Công Thức vẫn xem được ngoại tuyến bình thường.
                </p>
              </div>
            </div>
          )}

          {isAtImageLimit && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>
                Công thức đã đạt tối đa {MAX_IMAGES_PER_RECIPE} ảnh. Vui lòng xóa bớt ảnh cũ trước khi thêm ảnh mới.
              </p>
            </div>
          )}

          {searchError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <p>{searchError}</p>
            </div>
          )}

          {selectedCandidate ? (
            /* Confirmation & Large Preview Step */
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    downloadAbortRef.current?.abort();
                    setSelectedCandidate(null);
                    setDownloadError(null);
                  }}
                  disabled={isDownloading}
                  className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725] disabled:opacity-50"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Quay lại danh sách</span>
                </button>
                <span className="text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                  {selectedCandidate.width} × {selectedCandidate.height} px
                </span>
              </div>

              <div className="rounded-2xl overflow-hidden border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] flex items-center justify-center p-2">
                <img
                  src={selectedCandidate.previewUrl}
                  alt={selectedCandidate.title}
                  referrerPolicy="no-referrer"
                  className="max-h-[42vh] w-auto max-w-full rounded-xl object-contain"
                />
              </div>

              <div className="p-4 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2 text-xs min-w-0">
                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-semibold">
                  <ShieldCheck className="w-4 h-4 shrink-0" />
                  <span>Thông tin bản quyền và nguồn ảnh</span>
                </div>
                <p className="text-[#1A1C1B] dark:text-[#F2F1EC] break-words [overflow-wrap:anywhere]">
                  <span className="text-[#5C615E] dark:text-[#A4A9A5]">Tên ảnh: </span>
                  <span className="font-medium">{selectedCandidate.attribution.imageTitle}</span>
                </p>
                <p className="text-[#1A1C1B] dark:text-[#F2F1EC] break-words [overflow-wrap:anywhere]">
                  <span className="text-[#5C615E] dark:text-[#A4A9A5]">Tác giả: </span>
                  <span>{selectedCandidate.attribution.author}</span>
                </p>
                <p className="text-[#1A1C1B] dark:text-[#F2F1EC] flex flex-wrap items-center gap-1.5 break-words">
                  <span className="text-[#5C615E] dark:text-[#A4A9A5]">Nguồn: </span>
                  <span>{selectedCandidate.attribution.sourceName}</span>
                  <span>·</span>
                  <a
                    href={selectedCandidate.attribution.descriptionPageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#2F5D50] dark:text-[#7AC4AE] underline inline-flex items-center gap-1"
                  >
                    <span>Trang chi tiết</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </p>
                <p className="text-[#1A1C1B] dark:text-[#F2F1EC] flex flex-wrap items-center gap-1.5 break-words">
                  <span className="text-[#5C615E] dark:text-[#A4A9A5]">Giấy phép: </span>
                  <span className="font-medium">{selectedCandidate.attribution.licenseName}</span>
                  <span>·</span>
                  <a
                    href={selectedCandidate.attribution.licenseUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#2F5D50] dark:text-[#7AC4AE] underline inline-flex items-center gap-1"
                  >
                    <span>Xem giấy phép</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </p>
              </div>

              {hasExistingCover ? (
                <label className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] flex items-start gap-3 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={setAsCover}
                    onChange={(e) => setSetAsCover(e.target.checked)}
                    className="mt-0.5 w-4 h-4 accent-[#2F5D50]"
                  />
                  <div className="space-y-0.5">
                    <span className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC] block">
                      Đặt làm ảnh bìa thay cho ảnh bìa hiện tại
                    </span>
                    <span className="text-[#5C615E] dark:text-[#A4A9A5] block">
                      Nếu không chọn, ảnh mới sẽ được thêm vào thư viện ảnh của công thức và giữ nguyên ảnh bìa đang có.
                    </span>
                  </div>
                </label>
              ) : (
                <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                  {hasExistingImages
                    ? 'Công thức chưa có ảnh bìa. Ảnh này sẽ được thêm vào công thức và chọn làm ảnh bìa.'
                    : 'Ảnh sẽ được tải về dạng ngoại tuyến, lưu vào IndexedDB và đặt làm ảnh bìa.'}
                </p>
              )}

              {downloadError && (
                <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <p>{downloadError}</p>
                </div>
              )}
            </div>
          ) : isSearching ? (
            <div className="py-12 flex flex-col items-center justify-center text-center gap-3 text-xs text-[#5C615E] dark:text-[#A4A9A5]">
              <Loader2 className="w-7 h-7 animate-spin text-[#2F5D50] dark:text-[#7AC4AE]" />
              <p>Đang tìm ảnh món ăn trên Wikimedia Commons...</p>
            </div>
          ) : results.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                <span>Tìm thấy {results.length} ảnh hợp lệ từ Wikimedia Commons</span>
                {filteredLicenseCount > 0 && (
                  <span>
                    (Đã ẩn {filteredLicenseCount} ảnh chưa rõ giấy phép hoặc tác giả)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {results.map((item) => (
                  <button
                    key={item.pageId}
                    type="button"
                    onClick={() => {
                      setSelectedCandidate(item);
                      setDownloadError(null);
                    }}
                    className="group w-full min-w-0 text-left rounded-xl overflow-hidden border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:border-[#2F5D50] dark:hover:border-[#4E9A84] transition-colors flex flex-col focus:outline-none focus:ring-2 focus:ring-[#2F5D50]"
                  >
                    <div className="aspect-[4/3] w-full bg-[#EFECE4] dark:bg-[#1E2220] overflow-hidden">
                      <img
                        src={item.previewUrl}
                        alt={item.title}
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                      />
                    </div>
                    <div className="p-2.5 min-w-0 w-full space-y-1 flex-1 flex flex-col justify-between">
                      <p className="text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] line-clamp-2 break-words">
                        {item.title}
                      </p>
                      <div className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] space-y-0.5 min-w-0">
                        <p className="truncate">
                          {item.attribution.sourceName} · {item.attribution.licenseName}
                        </p>
                        <p className="truncate">{item.attribution.author}</p>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          ) : hasSearched && !searchError ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                Không tìm thấy ảnh phù hợp có giấy phép hợp lệ
              </p>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] max-w-md mx-auto">
                Hãy thử rút gọn từ khóa hoặc tìm bằng tên tiếng Anh / tiếng Việt / tiếng Séc phổ biến hơn (ví dụ: &ldquo;Phở bò&rdquo;, &ldquo;Vietnamese beef pho&rdquo;, &ldquo;gulášová polévka&rdquo;).
              </p>
              {filteredLicenseCount > 0 && (
                <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                  (Đã bỏ qua {filteredLicenseCount} kết quả do thiếu thông tin tác giả hoặc giấy phép sử dụng rõ ràng.)
                </p>
              )}
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-[#5C615E] dark:text-[#A4A9A5]">
              Nhập tên món ăn ở ô phía trên rồi nhấn &ldquo;Tìm kiếm&rdquo; để xem các ảnh minh họa miễn phí từ Wikimedia Commons.
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] flex flex-wrap items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={handleClose}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
          >
            Hủy
          </button>

          {selectedCandidate && (
            <button
              type="button"
              onClick={() => void handleConfirmUseImage()}
              disabled={isDownloading || isOffline || isAtImageLimit}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2 disabled:opacity-50"
            >
              {isDownloading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Đang tải &amp; lưu ngoại tuyến...</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" />
                  <span>Xác nhận dùng ảnh này</span>
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
