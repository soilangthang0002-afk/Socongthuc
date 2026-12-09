import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Download,
  FileText,
  Image as ImageIcon,
  Link as LinkIcon,
  Loader2,
  RefreshCw,
  Sparkles,
  Star,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { imageRepository } from '../../repositories/imageRepository';
import { geminiClient } from '../../services/ai/geminiClient';
import { draftService } from '../../services/draftService';
import { imageService } from '../../services/imageService';
import {
  buildDeterministicExtractionResultFromJsonLd,
  buildFallbackFormDataFromJsonLd,
  buildFormDataFromExtraction,
  createDefaultReviewSelection,
  downloadVerifiedImageBlob,
  fetchWebpageForImport,
  validateUrlClient,
} from '../../services/import/importService';
import { AiConfidence, AiProviderId, RecipeExtractionResult } from '../../types/ai';
import {
  CandidateImportImage,
  ImportFormLaunchPayload,
  ImportPipelineStatus,
  ImportReviewSelection,
  WebpageExtractionResult,
} from '../../types/import';
import { MAIN_CATEGORY_LABELS, SubCategory } from '../../types/recipe';
import { generateId } from '../../utils/id';

interface ImportRecipeModalProps {
  open: boolean;
  initialMode: 'url' | 'text';
  isOffline: boolean;
  categories: SubCategory[];
  onClose: () => void;
  onProceedToReviewForm: (payload: ImportFormLaunchPayload) => void;
}

interface DownloadedPreviewImage {
  imageId: string;
  sourceUrl: string;
  objectUrl: string;
  mimeType: string;
  width: number;
  height: number;
}

const STATUS_MESSAGES: Record<ImportPipelineStatus, string> = {
  idle: '',
  validating_url: 'Đang kiểm tra đường dẫn URL...',
  fetching_webpage: 'Đang lấy nội dung từ website...',
  extracting_content: 'Đã lấy nội dung thành công. Đang chuẩn hóa công thức...',
  processing_with_gemini: 'Đang xử lý bằng AI...',
  validating_recipe: 'Đang kiểm tra tính hợp lệ và độ tin cậy của dữ liệu...',
  multiple_recipes: 'Trang này có nhiều công thức. Hãy chọn công thức bạn muốn nhập.',
  ready_for_review: 'Đã trích xuất xong! Đang chờ bạn kiểm tra và xác nhận trước khi lưu.',
  failed: 'Nhập thất bại.',
  cancelled: 'Đã hủy quá trình nhập theo yêu cầu của bạn.',
};

const PROVIDER_DISPLAY_NAMES: Record<AiProviderId, string> = {
  gemini: 'Google Gemini',
  groq: 'Groq',
  openrouter: 'OpenRouter (Free)',
};

function ConfidenceTag({ level }: { level: AiConfidence }) {
  if (level === 'high') {
    return (
      <span className="px-1.5 py-0.5 rounded bg-emerald-100/80 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-300 text-[10px] font-medium">
        Độ tin cậy cao
      </span>
    );
  }
  if (level === 'medium') {
    return (
      <span className="px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px] font-medium">
        Tham khảo
      </span>
    );
  }
  return (
    <span className="px-1.5 py-0.5 rounded bg-red-100/80 dark:bg-red-950/50 text-red-700 dark:text-red-300 text-[10px] font-medium">
      Không chắc chắn
    </span>
  );
}

export function ImportRecipeModal({
  open,
  initialMode,
  isOffline,
  categories,
  onClose,
  onProceedToReviewForm,
}: ImportRecipeModalProps) {
  const [mode, setMode] = useState<'url' | 'text'>(initialMode);
  const [urlInput, setUrlInput] = useState('');
  const [textTitle, setTextTitle] = useState('');
  const [textSourceUrl, setTextSourceUrl] = useState('');
  const [textBody, setTextBody] = useState('');

  const [status, setStatus] = useState<ImportPipelineStatus>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [failureSource, setFailureSource] = useState<'worker' | 'ai' | 'validation' | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [confirmClosePrompt, setConfirmClosePrompt] = useState(false);

  const [webpageData, setWebpageData] = useState<WebpageExtractionResult | null>(null);
  const [lastExtractedSourceUrl, setLastExtractedSourceUrl] = useState('');
  const [extractionResult, setExtractionResult] = useState<RecipeExtractionResult | null>(null);
  const [reviewSelection, setReviewSelection] = useState<ImportReviewSelection | null>(null);
  const [activeSourceType, setActiveSourceType] = useState<'url' | 'text'>('url');
  const [extractionMethodTag, setExtractionMethodTag] = useState<'json_ld' | 'ai' | null>(null);
  const [providerUsed, setProviderUsed] = useState<AiProviderId | null>(null);
  const [selectedJsonLdIndex, setSelectedJsonLdIndex] = useState<number>(0);

  // Imported local images bound to a pending draft ID
  const [importDraftId, setImportDraftId] = useState<string>(() => generateId('draft_ai_review'));
  const [downloadedImages, setDownloadedImages] = useState<DownloadedPreviewImage[]>([]);
  const [coverImageId, setCoverImageId] = useState<string | null>(null);
  const [downloadingImageUrl, setDownloadingImageUrl] = useState<string | null>(null);
  const [imageFetchError, setImageFetchError] = useState<string | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef(0);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const prevOpenRef = useRef(open);
  const importDraftIdRef = useRef(importDraftId);
  importDraftIdRef.current = importDraftId;
  const downloadedImagesRef = useRef<DownloadedPreviewImage[]>([]);
  downloadedImagesRef.current = downloadedImages;

  const isRunning =
    status === 'validating_url' ||
    status === 'fetching_webpage' ||
    status === 'extracting_content' ||
    status === 'processing_with_gemini' ||
    status === 'validating_recipe';

  const revokeAllPreviewUrls = (imgs: DownloadedPreviewImage[]) => {
    for (const img of imgs) {
      URL.revokeObjectURL(img.objectUrl);
    }
  };

  const resetModalState = () => {
    activeRequestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    revokeAllPreviewUrls(downloadedImagesRef.current);
    setDownloadedImages([]);
    setCoverImageId(null);
    setDownloadingImageUrl(null);
    setImageFetchError(null);
    setUrlInput('');
    setLastExtractedSourceUrl('');
    setTextTitle('');
    setTextSourceUrl('');
    setTextBody('');
    setWebpageData(null);
    setExtractionResult(null);
    setReviewSelection(null);
    setExtractionMethodTag(null);
    setProviderUsed(null);
    setSelectedJsonLdIndex(0);
    setStatus('idle');
    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    setWarnings([]);
    setConfirmClosePrompt(false);
    setImportDraftId(generateId('draft_ai_review'));
  };

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (open && !wasOpen) {
      setMode(initialMode);
      setConfirmClosePrompt(false);
      if (
        initialMode === 'url' &&
        typeof window !== 'undefined' &&
        !window.matchMedia('(hover: none) and (pointer: coarse)').matches
      ) {
        requestAnimationFrame(() => {
          urlInputRef.current?.focus();
        });
      }
    } else if (!open && wasOpen) {
      // Ensure external close also cleans up abort controllers, old URLs, and stale error states
      const imgIds = downloadedImagesRef.current.map((i) => i.imageId);
      if (imgIds.length > 0) {
        void draftService.discardDraftSafely(importDraftIdRef.current, imgIds).catch(() => {});
      }
      resetModalState();
    }
  }, [open, initialMode]);

  useEffect(() => {
    return () => {
      activeRequestIdRef.current += 1;
      abortControllerRef.current?.abort();
      revokeAllPreviewUrls(downloadedImagesRef.current);
    };
  }, []);

  const categoryNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of categories) {
      map.set(c.id, c.name);
    }
    return map;
  }, [categories]);

  const cleanupUncommittedAndClose = async () => {
    activeRequestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    const imgIds = downloadedImagesRef.current.map((i) => i.imageId);
    if (imgIds.length > 0) {
      await draftService.discardDraftSafely(importDraftIdRef.current, imgIds).catch(() => {});
    }
    resetModalState();
    onClose();
  };

  const handleRequestClose = () => {
    if (isRunning) {
      // Safely abort in-flight request, reset URL & loading state, and close modal
      void cleanupUncommittedAndClose();
      return;
    }

    const hasUnsavedWork =
      status === 'ready_for_review' ||
      status === 'multiple_recipes' ||
      downloadedImages.length > 0 ||
      textBody.trim().length > 40;

    if (hasUnsavedWork && !confirmClosePrompt) {
      setConfirmClosePrompt(true);
      return;
    }

    void cleanupUncommittedAndClose();
  };

  const handleCancelOperation = () => {
    activeRequestIdRef.current += 1;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setStatus('cancelled');
    setErrorMessage(STATUS_MESSAGES.cancelled);
    setErrorCode('cancelled');
    setFailureSource(null);
  };

  const handleClearUrlInput = () => {
    if (isRunning) return;
    setUrlInput('');
    if (status === 'failed' || status === 'cancelled') {
      setStatus('idle');
      setErrorMessage(null);
      setErrorCode(null);
      setFailureSource(null);
    }
    requestAnimationFrame(() => {
      urlInputRef.current?.focus();
    });
  };

  const handleImportAnotherSource = async () => {
    if (isRunning) return;
    const imgIds = downloadedImagesRef.current.map((i) => i.imageId);
    if (imgIds.length > 0) {
      await draftService.discardDraftSafely(importDraftIdRef.current, imgIds).catch(() => {});
    }
    revokeAllPreviewUrls(downloadedImagesRef.current);
    setDownloadedImages([]);
    setCoverImageId(null);
    setImageFetchError(null);
    setWebpageData(null);
    setLastExtractedSourceUrl('');
    setExtractionResult(null);
    setReviewSelection(null);
    setExtractionMethodTag(null);
    setProviderUsed(null);
    setSelectedJsonLdIndex(0);
    setWarnings([]);
    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    setUrlInput('');
    setStatus('idle');
    setImportDraftId(generateId('draft_ai_review'));
    if (mode === 'url') {
      requestAnimationFrame(() => {
        urlInputRef.current?.focus();
      });
    }
  };

  const runGeminiExtraction = async (
    params: {
      sourceType: 'url' | 'text';
      sourceUrl: string;
      rawText: string;
      selectedCandidateTitle?: string;
      pageTitle?: string;
      htmlLang?: string;
      jsonLdRecipe?: unknown;
      existingWarnings?: string[];
    },
    controller: AbortController,
    requestId: number
  ) => {
    setStatus('processing_with_gemini');
    const aiRes = await geminiClient.extractRecipe(
      {
        sourceType: params.sourceType,
        sourceUrl: params.sourceUrl,
        rawText: params.rawText,
        selectedCandidateTitle: params.selectedCandidateTitle,
        pageTitle: params.pageTitle,
        htmlLang: params.htmlLang,
        jsonLdRecipe: params.jsonLdRecipe,
      },
      categories,
      controller.signal
    );

    if (requestId !== activeRequestIdRef.current) {
      return;
    }

    if (controller.signal.aborted) {
      setStatus('cancelled');
      setErrorMessage(STATUS_MESSAGES.cancelled);
      return;
    }

    setStatus('validating_recipe');

    if (!aiRes.success || !aiRes.result) {
      const firstErr = aiRes.errors[0];
      setStatus('failed');
      setFailureSource('ai');
      setErrorCode(aiRes.errorCode || firstErr?.errorCode || firstErr?.code || 'ai_failed');
      setErrorMessage(
        aiRes.message ||
          firstErr?.message ||
          'Không thể phân tích công thức bằng nhà cung cấp AI.'
      );
      return;
    }

    const combinedWarnings = Array.from(
      new Set([...(params.existingWarnings || []), ...(aiRes.warnings || [])])
    );
    setWarnings(combinedWarnings);
    setExtractionResult(aiRes.result);
    setExtractionMethodTag('ai');
    setProviderUsed(aiRes.providerUsed || null);

    if (aiRes.result.status === 'multiple_recipes' && aiRes.result.candidates.length > 0) {
      setStatus('multiple_recipes');
      return;
    }

    if (aiRes.result.status === 'no_recipe' || !aiRes.result.recipe) {
      setStatus('failed');
      setFailureSource('ai');
      setErrorCode('RECIPE_CONTENT_NOT_FOUND');
      setErrorMessage(
        params.sourceType === 'url'
          ? 'Đã lấy được nội dung trang web nhưng AI không nhận diện được công thức nấu ăn rõ ràng (thiếu nguyên liệu hoặc các bước thực hiện). Bạn có thể chuyển sang tab Từ văn bản để chỉnh sửa nội dung đã lấy.'
          : 'Không tìm thấy công thức nấu ăn hoặc pha chế rõ ràng trong nội dung này. Bạn có thể chỉnh sửa lại văn bản hoặc tự điền trực tiếp trong biểu mẫu.'
      );
      return;
    }

    if (params.sourceType === 'url') {
      // Clear old URL input after extraction succeeds; webpageData/lastExtractedSourceUrl keep canonical URL
      setUrlInput('');
    }
    setReviewSelection(createDefaultReviewSelection(aiRes.result.recipe));
    setStatus('ready_for_review');
  };

  const handleStartUrlImport = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isRunning) return;

    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    setWarnings([]);
    setConfirmClosePrompt(false);
    setActiveSourceType('url');

    setStatus('validating_url');
    const check = validateUrlClient(urlInput);
    if (!check.valid) {
      setStatus('failed');
      setFailureSource('validation');
      setErrorCode('invalid_url');
      setErrorMessage(check.error || 'URL không hợp lệ.');
      return;
    }

    if (isOffline) {
      setStatus('failed');
      setFailureSource('validation');
      setErrorCode('offline');
      setErrorMessage(
        'Thiết bị đang ngoại tuyến (Offline). Không thể tải trang web từ URL; bạn có thể chuyển sang tab Từ văn bản để nhập ngoại tuyến.'
      );
      return;
    }

    const requestId = ++activeRequestIdRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    setStatus('fetching_webpage');
    const fetchRes = await fetchWebpageForImport(check.normalizedUrl, controller.signal);

    if (requestId !== activeRequestIdRef.current) {
      return;
    }

    if (controller.signal.aborted) {
      setStatus('cancelled');
      setErrorMessage(STATUS_MESSAGES.cancelled);
      return;
    }

    if (!fetchRes.success || !fetchRes.data) {
      const fetchErr = fetchRes.error as { code?: string; errorCode?: string; message?: string } | undefined;
      setStatus('failed');
      setFailureSource('worker');
      setErrorCode(fetchErr?.errorCode || fetchErr?.code || 'fetch_failed');
      setErrorMessage(
        fetchErr?.message ||
          'Không thể tải trang web từ Worker. Bạn có thể sao chép nội dung trang và dán vào tab Từ văn bản.'
      );
      return;
    }

    setStatus('extracting_content');
    const page = fetchRes.data;
    setWebpageData(page);
    setLastExtractedSourceUrl(page.url || check.normalizedUrl);

    if (page.accessRestriction) {
      setStatus('failed');
      setFailureSource('worker');
      setErrorCode(page.accessRestriction);
      setErrorMessage(
        page.restrictionReason ||
          'Trang web hạn chế truy cập tự động. Hãy sao chép văn bản công thức và dán vào mục Từ văn bản.'
      );
      return;
    }

    if (!page.mainText.trim() && page.jsonLdRecipes.length === 0) {
      setStatus('failed');
      setFailureSource('worker');
      setErrorCode('empty_page');
      setErrorMessage(
        'Trang web không chứa nội dung văn bản đọc được (có thể trang phụ thuộc hoàn toàn vào JavaScript). Hãy sao chép công thức và dán vào mục Từ văn bản.'
      );
      return;
    }

    // If multiple Schema.org Recipe nodes exist cleanly, let user choose right away or pass to AI
    if (page.jsonLdRecipes.length > 1) {
      setExtractionResult({
        status: 'multiple_recipes',
        candidates: page.jsonLdRecipes.map((r) => ({
          title: r.name || 'Công thức không tiêu đề',
          summary: r.description || `${r.ingredients.length} nguyên liệu`,
        })),
        recipe: null,
      });
      setWarnings(page.warnings);
      setStatus('multiple_recipes');
      return;
    }

    const primaryJsonLd = page.jsonLdRecipes[0];
    if (
      primaryJsonLd &&
      primaryJsonLd.ingredients.length > 0 &&
      primaryJsonLd.instructions.length > 0
    ) {
      const deterministicResult = buildDeterministicExtractionResultFromJsonLd(
        primaryJsonLd,
        {
          pageTitle: page.pageTitle,
          htmlLang: page.htmlLang,
          author: page.author,
        },
        categories
      );
      if (deterministicResult.recipe) {
        setSelectedJsonLdIndex(0);
        setExtractionMethodTag('json_ld');
        setProviderUsed(null);
        setExtractionResult(deterministicResult);
        setReviewSelection(createDefaultReviewSelection(deterministicResult.recipe));
        setWarnings(
          Array.from(
            new Set([
              ...(page.warnings || []),
              'Đã trích xuất trực tiếp từ Schema.org Recipe của trang web (không tiêu tốn hạn mức AI). Bạn có thể kiểm tra trước khi lưu hoặc chọn dùng AI dịch/chuẩn hóa thêm.',
            ])
          )
        );
        setUrlInput('');
        setStatus('ready_for_review');
        return;
      }
    }

    if (
      !fetchRes.needsAiStructuring &&
      fetchRes.extraction?.status === 'single_recipe' &&
      fetchRes.extraction.recipe
    ) {
      setExtractionMethodTag('json_ld');
      setProviderUsed(null);
      setExtractionResult(fetchRes.extraction);
      setReviewSelection(createDefaultReviewSelection(fetchRes.extraction.recipe));
      setWarnings(
        Array.from(
          new Set([
            ...(page.warnings || []),
            'Đã nhận dữ liệu công thức có cấu trúc từ Worker (không tiêu tốn hạn mức AI).',
          ])
        )
      );
      setUrlInput('');
      setStatus('ready_for_review');
      return;
    }

    await runGeminiExtraction(
      {
        sourceType: 'url',
        sourceUrl: page.url,
        rawText: page.mainText,
        pageTitle: page.pageTitle,
        htmlLang: page.htmlLang,
        jsonLdRecipe: primaryJsonLd,
        existingWarnings: page.warnings,
      },
      controller,
      requestId
    );
  };

  const handleSelectCandidateRecipe = async (candidateTitle: string, index: number) => {
    if (isRunning) return;
    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);

    const requestId = ++activeRequestIdRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (activeSourceType === 'url' && webpageData) {
      const matchedJsonLd =
        webpageData.jsonLdRecipes[index] ||
        webpageData.jsonLdRecipes.find((r) => r.name === candidateTitle);

      if (
        matchedJsonLd &&
        matchedJsonLd.ingredients.length > 0 &&
        matchedJsonLd.instructions.length > 0
      ) {
        const deterministicResult = buildDeterministicExtractionResultFromJsonLd(
          matchedJsonLd,
          {
            pageTitle: webpageData.pageTitle,
            htmlLang: webpageData.htmlLang,
            author: webpageData.author,
          },
          categories
        );
        if (deterministicResult.recipe) {
          setSelectedJsonLdIndex(index);
          setExtractionMethodTag('json_ld');
          setProviderUsed(null);
          setExtractionResult(deterministicResult);
          setReviewSelection(createDefaultReviewSelection(deterministicResult.recipe));
          setWarnings(
            Array.from(
              new Set([
                ...(webpageData.warnings || []),
                'Đã trích xuất trực tiếp từ Schema.org Recipe của trang web (không tiêu tốn hạn mức AI).',
              ])
            )
          );
          setUrlInput('');
          setStatus('ready_for_review');
          return;
        }
      }

      await runGeminiExtraction(
        {
          sourceType: 'url',
          sourceUrl: webpageData.url,
          rawText: webpageData.mainText,
          selectedCandidateTitle: candidateTitle,
          pageTitle: webpageData.pageTitle,
          htmlLang: webpageData.htmlLang,
          jsonLdRecipe: matchedJsonLd,
          existingWarnings: webpageData.warnings,
        },
        controller,
        requestId
      );
      return;
    }

    await runGeminiExtraction(
      {
        sourceType: 'text',
        sourceUrl: textSourceUrl.trim(),
        rawText: textBody.trim(),
        selectedCandidateTitle: candidateTitle,
        pageTitle: textTitle.trim(),
      },
      controller,
      requestId
    );
  };

  const handleOptionalAiEnhanceFromJsonLd = async () => {
    if (isRunning || !webpageData || isOffline) return;
    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    const requestId = ++activeRequestIdRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const matchedJsonLd = webpageData.jsonLdRecipes[selectedJsonLdIndex];
    await runGeminiExtraction(
      {
        sourceType: 'url',
        sourceUrl: webpageData.url,
        rawText: webpageData.mainText,
        selectedCandidateTitle: matchedJsonLd?.name || undefined,
        pageTitle: webpageData.pageTitle,
        htmlLang: webpageData.htmlLang,
        jsonLdRecipe: matchedJsonLd,
        existingWarnings: webpageData.warnings,
      },
      controller,
      requestId
    );
  };

  const handleStartTextImport = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isRunning) return;

    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    setWarnings([]);
    setConfirmClosePrompt(false);
    setActiveSourceType('text');

    const trimmedBody = textBody.trim();
    const trimmedTitle = textTitle.trim();
    if (!trimmedBody && !trimmedTitle) {
      setStatus('failed');
      setFailureSource('validation');
      setErrorCode('empty_text');
      setErrorMessage('Vui lòng nhập hoặc dán nội dung công thức trước khi trích xuất.');
      return;
    }

    if (textSourceUrl.trim()) {
      const urlCheck = validateUrlClient(textSourceUrl);
      if (!urlCheck.valid) {
        setStatus('failed');
        setFailureSource('validation');
        setErrorCode('invalid_url');
        setErrorMessage(urlCheck.error || 'URL nguồn tham khảo không hợp lệ.');
        return;
      }
    }

    if (isOffline) {
      setStatus('failed');
      setFailureSource('validation');
      setErrorCode('offline');
      setErrorMessage(
        'Thiết bị đang ngoại tuyến nên không gọi được AI. Bạn vẫn có thể mở biểu mẫu với văn bản đã dán bên dưới.'
      );
      return;
    }

    const requestId = ++activeRequestIdRef.current;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    const combinedText = trimmedTitle
      ? `Tiêu đề: ${trimmedTitle}\n\n${trimmedBody}`
      : trimmedBody;

    await runGeminiExtraction(
      {
        sourceType: 'text',
        sourceUrl: textSourceUrl.trim(),
        rawText: combinedText,
        pageTitle: trimmedTitle,
      },
      controller,
      requestId
    );
  };

  const handleDownloadCandidateImage = async (cand: CandidateImportImage) => {
    if (downloadedImages.some((d) => d.sourceUrl === cand.url)) return;
    setImageFetchError(null);
    setDownloadingImageUrl(cand.url);
    try {
      const { blob } = await downloadVerifiedImageBlob(cand.url);
      const urlName = cand.url.split('/').pop()?.split('?')[0] || 'imported-image.jpg';
      const stored = await imageService.storeExternalImageBlob(blob, {
        recipeId: importDraftId,
        role: downloadedImages.length === 0 ? 'cover' : 'gallery',
        order: downloadedImages.length,
        fileName: urlName.slice(0, 80),
        sourceUrl: cand.url,
      });

      const objectUrl = URL.createObjectURL(stored.blob);
      setDownloadedImages((prev) => [
        ...prev,
        {
          imageId: stored.id,
          sourceUrl: cand.url,
          objectUrl,
          mimeType: stored.mimeType,
          width: stored.width,
          height: stored.height,
        },
      ]);
      setCoverImageId((prev) => prev || stored.id);
    } catch (err) {
      setImageFetchError(
        err instanceof Error ? err.message : 'Không thể tải và lưu ảnh này.'
      );
    } finally {
      setDownloadingImageUrl(null);
    }
  };

  const handleRemoveDownloadedImage = async (imageId: string) => {
    const target = downloadedImages.find((i) => i.imageId === imageId);
    if (target) {
      URL.revokeObjectURL(target.objectUrl);
    }
    await imageRepository.delete(imageId).catch(() => {});
    setDownloadedImages((prev) => {
      const next = prev.filter((i) => i.imageId !== imageId);
      setCoverImageId((curr) => (curr === imageId ? (next[0]?.imageId ?? null) : curr));
      return next;
    });
  };

  const handleUseJsonLdFallback = () => {
    if (!webpageData || webpageData.jsonLdRecipes.length === 0) return;
    const prefill = buildFallbackFormDataFromJsonLd(
      webpageData.jsonLdRecipes[0],
      {
        sourceUrl: webpageData.url,
        pageTitle: webpageData.pageTitle,
        htmlLang: webpageData.htmlLang,
        imageIds: downloadedImages.map((d) => d.imageId),
        coverImageId,
      },
      categories
    );
    const launchDraftId = importDraftId;
    revokeAllPreviewUrls(downloadedImages);
    setDownloadedImages([]);
    resetModalState();
    onProceedToReviewForm({
      prefill,
      draftIdOverride: launchDraftId,
    });
  };

  const handleOpenRawTextInForm = () => {
    const sourceUrl = textSourceUrl.trim() || urlInput.trim();
    const isValidSrc = sourceUrl && validateUrlClient(sourceUrl).valid;
    const prefill = {
      vietnameseName: textTitle.trim(),
      description: textBody.trim(),
      personalNotes: '',
      source: {
        sourceUrl: isValidSrc ? sourceUrl : '',
        sourceType: (activeSourceType === 'url' ? 'url' : 'text') as 'url' | 'text',
        sourceLanguage: '',
        originalTitle: textTitle.trim(),
        originalAuthor: '',
        importDate: new Date().toISOString(),
      },
      provenance:
        activeSourceType === 'url'
          ? ('imported_from_url' as const)
          : ('imported_from_text' as const),
      reviewStatus: 'pending_review' as const,
    };
    resetModalState();
    onProceedToReviewForm({ prefill });
  };

  const handleConfirmReviewToForm = () => {
    if (!extractionResult?.recipe || !reviewSelection) return;
    const resolvedUrl =
      activeSourceType === 'url'
        ? webpageData?.url || lastExtractedSourceUrl || urlInput.trim()
        : textSourceUrl.trim();
    const prefill = buildFormDataFromExtraction(
      extractionResult.recipe,
      {
        sourceType: activeSourceType,
        sourceUrl: resolvedUrl,
        pageTitle:
          activeSourceType === 'url'
            ? webpageData?.pageTitle
            : textTitle.trim(),
        author: webpageData?.author,
        imageIds: downloadedImages.map((i) => i.imageId),
        coverImageId,
        extractionMode: extractionMethodTag === 'json_ld' ? 'json_ld' : 'ai',
      },
      categories,
      reviewSelection
    );

    const launchDraftId = importDraftId;
    revokeAllPreviewUrls(downloadedImages);
    setDownloadedImages([]);
    resetModalState();
    onProceedToReviewForm({
      prefill,
      draftIdOverride: launchDraftId,
    });
  };

  const handleSwitchToManualTextFallback = (prefillFromWebpage = false) => {
    const preservedUrl = urlInput.trim() || lastExtractedSourceUrl || webpageData?.url || '';
    if (prefillFromWebpage && webpageData?.mainText.trim()) {
      setTextBody(webpageData.mainText.trim());
      if (webpageData.pageTitle && !textTitle.trim()) {
        setTextTitle(webpageData.pageTitle);
      }
    }
    setStatus('idle');
    setErrorMessage(null);
    setErrorCode(null);
    setFailureSource(null);
    setMode('text');
    if (preservedUrl) {
      setTextSourceUrl(preservedUrl);
    }
  };

  if (!open) return null;

  const extracted = extractionResult?.recipe || null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div className="w-full sm:max-w-2xl bg-white dark:bg-[#1A1D1B] rounded-t-3xl sm:rounded-2xl border border-[#E6E4DD] dark:border-[#2A2F2C] p-5 sm:p-6 shadow-xl max-h-[92dvh] overflow-y-auto overscroll-contain space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-5 h-5 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
            <h2
              id="import-modal-title"
              className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate"
            >
              Nhập công thức thông minh
            </h2>
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            aria-label="Đóng"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Unsaved close confirmation */}
        {confirmClosePrompt && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-3"
          >
            <span>
              Bạn đang có nội dung nhập hoặc kết quả trích xuất chưa chuyển vào biểu mẫu. Đóng cửa sổ sẽ bỏ dữ liệu tạm thời này.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmClosePrompt(false)}
                className="min-h-[34px] px-3 py-1 rounded-lg border border-amber-300 dark:border-amber-800 font-medium"
              >
                Tiếp tục kiểm tra
              </button>
              <button
                type="button"
                onClick={() => void cleanupUncommittedAndClose()}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-red-600 text-white font-medium"
              >
                Đóng & hủy dữ liệu tạm
              </button>
            </div>
          </div>
        )}

        {/* Offline notice */}
        {isOffline && (
          <div className="p-3 rounded-xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-900/40 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>
              Thiết bị đang ngoại tuyến. Tải trang từ URL và trích xuất AI cần kết nối mạng, nhưng bạn vẫn có thể dán văn bản để chuyển thẳng sang biểu mẫu cục bộ.
            </span>
          </div>
        )}

        {/* Mode Switch (visible when not in final review or still idle/failed) */}
        {status !== 'ready_for_review' && status !== 'multiple_recipes' && (
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F3F2EE] dark:bg-[#121413]">
            <button
              type="button"
              disabled={isRunning}
              onClick={() => {
                setMode('url');
                setErrorMessage(null);
                setErrorCode(null);
                setFailureSource(null);
                if (status === 'failed' || status === 'cancelled') setStatus('idle');
              }}
              className={`min-h-[40px] rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                mode === 'url'
                  ? 'bg-white dark:bg-[#232725] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-xs'
                  : 'text-[#5C615E] dark:text-[#A4A9A5]'
              }`}
            >
              <LinkIcon className="w-3.5 h-3.5" />
              <span>Từ URL</span>
            </button>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => {
                setMode('text');
                setErrorMessage(null);
                setErrorCode(null);
                setFailureSource(null);
                if (status === 'failed' || status === 'cancelled') setStatus('idle');
              }}
              className={`min-h-[40px] rounded-lg text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors ${
                mode === 'text'
                  ? 'bg-white dark:bg-[#232725] text-[#1A1C1B] dark:text-[#F2F1EC] shadow-xs'
                  : 'text-[#5C615E] dark:text-[#A4A9A5]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Từ văn bản</span>
            </button>
          </div>
        )}

        {/* Live pipeline status indicator */}
        {isRunning && (
          <div className="p-4 rounded-2xl bg-[#F3F2EE] dark:bg-[#232725] border border-[#E6E4DD] dark:border-[#2A2F2C] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm text-[#1A1C1B] dark:text-[#F2F1EC]">
              <Loader2 className="w-4 h-4 animate-spin text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
              <span>{STATUS_MESSAGES[status]}</span>
            </div>
            <button
              type="button"
              onClick={handleCancelOperation}
              className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#D5D2C8] dark:border-[#3A403C] text-xs font-medium text-[#1A1C1B] dark:text-[#F2F1EC] hover:bg-white dark:hover:bg-[#1A1D1B]"
            >
              Hủy yêu cầu
            </button>
          </div>
        )}

        {/* Error & Fallback Banner */}
        {(status === 'failed' || status === 'cancelled') && errorMessage && (
          <div
            role="alert"
            className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 space-y-3 text-xs text-red-800 dark:text-red-200"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold break-words">
                  {status === 'cancelled'
                    ? 'Đã hủy nhập công thức'
                    : errorCode === 'FACEBOOK_POST_ACCESS_RESTRICTED'
                      ? 'Không thể tự động đọc bài viết Facebook này'
                      : failureSource === 'ai'
                        ? errorCode === 'INVALID_API_KEY'
                          ? 'Lỗi nhà cung cấp AI: API Key không hợp lệ'
                          : errorCode === 'API_QUOTA_EXCEEDED'
                            ? 'Lỗi nhà cung cấp AI: Đã hết hạn mức (Quota)'
                            : 'Lỗi xử lý bằng nhà cung cấp AI'
                        : failureSource === 'worker'
                          ? errorCode === 'WORKER_TIMEOUT' || errorCode === 'timeout'
                            ? 'Cloudflare Worker quá thời gian chờ'
                            : errorCode === 'WORKER_UNREACHABLE' || errorCode === 'network_error'
                              ? 'Không thể kết nối tới Cloudflare Worker'
                              : errorCode === 'RATE_LIMITED' || errorCode === 'rate_limited'
                                ? 'Vượt giới hạn tần suất truy cập'
                                : 'Không thể lấy nội dung từ website'
                          : 'Không thể tự động trích xuất'}
                </p>
                <p className="leading-relaxed break-words [overflow-wrap:anywhere]">{errorMessage}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  mode === 'url' ? void handleStartUrlImport() : void handleStartTextImport()
                }
                disabled={isOffline && mode === 'url'}
                className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-red-200 dark:border-red-800 text-[#1A1C1B] dark:text-[#F2F1EC] font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Thử lại</span>
              </button>

              {mode === 'url' && failureSource === 'ai' && webpageData?.mainText.trim() && (
                <button
                  type="button"
                  onClick={() => handleSwitchToManualTextFallback(true)}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] font-medium inline-flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Dùng nội dung đã tải ở tab Từ văn bản</span>
                </button>
              )}

              {mode === 'url' && !(failureSource === 'ai' && webpageData?.mainText.trim()) && (
                <button
                  type="button"
                  onClick={() => handleSwitchToManualTextFallback(false)}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] font-medium inline-flex items-center gap-1.5"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>
                    {errorCode === 'FACEBOOK_POST_ACCESS_RESTRICTED'
                      ? 'Mở tab Từ văn bản để dán bài viết'
                      : 'Chuyển sang dán văn bản thủ công'}
                  </span>
                </button>
              )}

              {webpageData && webpageData.jsonLdRecipes.length > 0 && (
                <button
                  type="button"
                  onClick={handleUseJsonLdFallback}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2F5D50]/40 bg-[#2F5D50]/10 text-[#2F5D50] dark:text-[#7AC4AE] font-medium inline-flex items-center gap-1.5"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Dùng dữ liệu có cấu trúc từ trang web (không cần AI)</span>
                </button>
              )}

              {mode === 'text' && (textBody.trim() || textTitle.trim()) && (
                <button
                  type="button"
                  onClick={handleOpenRawTextInForm}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#2F5D50]/40 bg-[#2F5D50]/10 text-[#2F5D50] dark:text-[#7AC4AE] font-medium inline-flex items-center gap-1.5"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                  <span>Mở biểu mẫu với văn bản thô</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* STAGE: MULTIPLE RECIPES DISAMBIGUATION */}
        {status === 'multiple_recipes' && extractionResult && (
          <div className="space-y-3">
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                Phát hiện nhiều công thức trong cùng một nguồn. Hãy chọn đúng công thức bạn muốn trích xuất:
              </span>
            </div>

            <div className="space-y-2">
              {extractionResult.candidates.map((cand, idx) => (
                <button
                  key={`${cand.title}-${idx}`}
                  type="button"
                  onClick={() => void handleSelectCandidateRecipe(cand.title, idx)}
                  className="w-full text-left p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:border-[#2F5D50] dark:hover:border-[#4E9A84] transition-colors flex items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                      {cand.title}
                    </p>
                    {cand.summary && (
                      <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] line-clamp-2 mt-0.5 break-words">
                        {cand.summary}
                      </p>
                    )}
                  </div>
                  <ArrowRight className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
                </button>
              ))}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setStatus('idle')}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
              >
                Quay lại nhập nguồn
              </button>
            </div>
          </div>
        )}

        {/* STAGE: AI REVIEW PREVIEW BEFORE OPENING RECIPE FORM */}
        {status === 'ready_for_review' && extracted && reviewSelection && (
          <div className="space-y-4">
            {/* Warnings Banner */}
            {warnings.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Lưu ý khi trích xuất</span>
                </p>
                {warnings.map((w, i) => (
                  <p key={i}>• {w}</p>
                ))}
              </div>
            )}

            {/* Extraction Method Info & Quick Accept All */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-[#F3F2EE] dark:bg-[#232725]">
              <div className="text-xs text-[#404442] dark:text-[#C5C9C6] space-y-0.5">
                <p>
                  {extractionMethodTag === 'json_ld'
                    ? 'Nguồn trích xuất: Dữ liệu có cấu trúc Schema.org (không dùng AI).'
                    : providerUsed
                      ? `Nguồn trích xuất: ${PROVIDER_DISPLAY_NAMES[providerUsed]}.`
                      : 'Chọn hoặc bỏ chọn từng phần bên dưới trước khi đưa vào biểu mẫu chỉnh sửa.'}
                </p>
                <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                  Đang chờ người dùng xác nhận — công thức chỉ được lưu sau khi bạn kiểm tra và lưu trong biểu mẫu.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {extractionMethodTag === 'json_ld' && webpageData && !isOffline && (
                  <button
                    type="button"
                    onClick={() => void handleOptionalAiEnhanceFromJsonLd()}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-[#2F5D50]/35 dark:border-[#7AC4AE]/40 text-[#2F5D50] dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Dùng AI dịch / chuẩn hóa</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setReviewSelection(createDefaultReviewSelection(extracted))}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Chấp nhận tất cả gợi ý an toàn</span>
                </button>
              </div>
            </div>

            {/* Basic info & Categorization */}
            <div className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2.5">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reviewSelection.acceptNameAndDescription}
                  onChange={(e) =>
                    setReviewSelection((prev) =>
                      prev ? { ...prev, acceptNameAndDescription: e.target.checked } : prev
                    )
                  }
                  className="mt-1 w-4 h-4 accent-[#2F5D50]"
                />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] break-words">
                    {extracted.vietnameseName || extracted.originalName || '(Chưa xác định tên)'}
                  </p>
                  {extracted.originalName &&
                    extracted.originalName !== extracted.vietnameseName && (
                      <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] break-words">
                        Tên gốc: {extracted.originalName}
                      </p>
                    )}
                  {extracted.description && (
                    <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1 line-clamp-3 break-words">
                      {extracted.description}
                    </p>
                  )}
                </div>
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-2 border-t border-[#E6E4DD]/60 dark:border-[#2A2F2C]">
                <label className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewSelection.acceptCategory}
                    onChange={(e) =>
                      setReviewSelection((prev) =>
                        prev ? { ...prev, acceptCategory: e.target.checked } : prev
                      )
                    }
                    className="mt-0.5 w-3.5 h-3.5 accent-[#2F5D50]"
                  />
                  <div>
                    <div className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                      {MAIN_CATEGORY_LABELS[extracted.mainCategory]} ·{' '}
                      {categoryNameMap.get(extracted.subCategoryId) || 'Chưa phân loại'}
                    </div>
                    <div className="mt-0.5">
                      <ConfidenceTag level={extracted.categoryConfidence} />
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewSelection.acceptYield}
                    onChange={(e) =>
                      setReviewSelection((prev) =>
                        prev ? { ...prev, acceptYield: e.target.checked } : prev
                      )
                    }
                    className="mt-0.5 w-3.5 h-3.5 accent-[#2F5D50]"
                  />
                  <div>
                    <div className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                      Khẩu phần:{' '}
                      {extracted.yieldLabel ||
                        (extracted.yieldValue !== null
                          ? `${extracted.yieldValue} ${extracted.yieldUnit}`
                          : 'Chưa rõ')}
                    </div>
                    <div className="mt-0.5">
                      <ConfidenceTag level={extracted.yieldConfidence} />
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={reviewSelection.acceptTimings}
                    onChange={(e) =>
                      setReviewSelection((prev) =>
                        prev ? { ...prev, acceptTimings: e.target.checked } : prev
                      )
                    }
                    className="mt-0.5 w-3.5 h-3.5 accent-[#2F5D50]"
                  />
                  <div className="text-[#1A1C1B] dark:text-[#F2F1EC]">
                    Thời gian:{' '}
                    {extracted.totalTime !== null
                      ? `${extracted.totalTime} phút`
                      : extracted.cookingTime !== null
                        ? `${extracted.cookingTime} phút nấu`
                        : 'Chưa rõ'}
                  </div>
                </label>
              </div>
            </div>

            {/* Candidate Images Picker */}
            {(webpageData?.candidateImages?.length || downloadedImages.length > 0) && (
              <div className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-[#2F5D50] dark:text-[#7AC4AE]" />
                    <span>Hình ảnh từ trang nguồn (tải lưu cục bộ nếu bạn chọn)</span>
                  </h3>
                  <span className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                    Đã tải: {downloadedImages.length}
                  </span>
                </div>

                {imageFetchError && (
                  <p className="text-xs text-red-600 dark:text-red-400">{imageFetchError}</p>
                )}

                {/* Downloaded Local Blobs */}
                {downloadedImages.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {downloadedImages.map((img) => {
                      const isCover = coverImageId === img.imageId;
                      return (
                        <div
                          key={img.imageId}
                          className={`rounded-lg overflow-hidden border ${
                            isCover
                              ? 'border-[#2F5D50] ring-1 ring-[#2F5D50]'
                              : 'border-[#E6E4DD] dark:border-[#2A2F2C]'
                          }`}
                        >
                          <img
                            src={img.objectUrl}
                            alt="Ảnh đã tải cục bộ"
                            className="w-full h-24 object-cover"
                          />
                          <div className="p-1.5 flex items-center justify-between gap-1 bg-[#FAFAF8] dark:bg-[#121413]">
                            <button
                              type="button"
                              onClick={() => setCoverImageId(img.imageId)}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-medium inline-flex items-center gap-1 ${
                                isCover
                                  ? 'bg-[#2F5D50] text-white'
                                  : 'text-[#5C615E] dark:text-[#A4A9A5]'
                              }`}
                            >
                              <Star className={`w-3 h-3 ${isCover ? 'fill-current' : ''}`} />
                              <span>{isCover ? 'Bìa' : 'Đặt bìa'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleRemoveDownloadedImage(img.imageId)}
                              className="p-1 text-red-600 dark:text-red-400"
                              aria-label="Xóa ảnh đã tải"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Available Candidate URLs */}
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {webpageData?.candidateImages.slice(0, 6).map((cand, idx) => {
                    const alreadyDownloaded = downloadedImages.some(
                      (d) => d.sourceUrl === cand.url
                    );
                    const isFetchingThis = downloadingImageUrl === cand.url;
                    return (
                      <div
                        key={cand.url}
                        className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[#1A1C1B] dark:text-[#F2F1EC]">
                            {cand.alt || `Ảnh ứng viên #${idx + 1} (${cand.source})`}
                          </p>
                          <p className="truncate text-[10px] text-[#5C615E] dark:text-[#A4A9A5]">
                            {cand.url}
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={alreadyDownloaded || Boolean(downloadingImageUrl)}
                          onClick={() => void handleDownloadCandidateImage(cand)}
                          className="min-h-[32px] px-2.5 py-1 rounded-lg bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] font-medium inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                        >
                          {isFetchingThis ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Download className="w-3 h-3" />
                          )}
                          <span>{alreadyDownloaded ? 'Đã lưu tạm' : 'Tải ảnh'}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Ingredients checklist */}
            <div className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2">
              <h3 className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                Nguyên liệu trích xuất ({extracted.ingredients.length})
              </h3>
              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                {extracted.ingredients.map((ing, idx) => (
                  <label
                    key={`${ing.originalName}-${idx}`}
                    className="flex items-start gap-2 p-2 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] text-xs cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(reviewSelection.acceptedIngredientIndices[idx])}
                      onChange={(e) =>
                        setReviewSelection((prev) =>
                          prev
                            ? {
                                ...prev,
                                acceptedIngredientIndices: {
                                  ...prev.acceptedIngredientIndices,
                                  [idx]: e.target.checked,
                                },
                              }
                            : prev
                        )
                      }
                      className="mt-0.5 w-3.5 h-3.5 accent-[#2F5D50]"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC] break-words">
                          {[ing.quantity, ing.unit, ing.nameVi].filter(Boolean).join(' ')}
                        </span>
                        {ing.nameCs && (
                          <span className="text-[#5C615E] dark:text-[#A4A9A5] break-words">
                            (CZ: {ing.nameCs})
                          </span>
                        )}
                        <ConfidenceTag level={ing.confidence} />
                        {ing.isApproximateTranslation && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100/80 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[10px]">
                            Dịch gần đúng
                          </span>
                        )}
                      </div>
                      {ing.originalName && ing.originalName !== ing.nameVi && (
                        <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] break-words">
                          Gốc: {ing.originalName}
                        </p>
                      )}
                      {ing.uncertaintyReason && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-300 break-words">
                          Lưu ý: {ing.uncertaintyReason}
                        </p>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* Steps checklist */}
            <div className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2">
              <h3 className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                Các bước thực hiện ({extracted.steps.length})
              </h3>
              <div className="max-h-52 overflow-y-auto space-y-1.5 pr-1">
                {extracted.steps.map((st, idx) => (
                  <label
                    key={idx}
                    className="flex items-start gap-2 p-2 rounded-lg bg-[#FAFAF8] dark:bg-[#121413] text-xs cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(reviewSelection.acceptedStepIndices[idx])}
                      onChange={(e) =>
                        setReviewSelection((prev) =>
                          prev
                            ? {
                                ...prev,
                                acceptedStepIndices: {
                                  ...prev.acceptedStepIndices,
                                  [idx]: e.target.checked,
                                },
                              }
                            : prev
                        )
                      }
                      className="mt-0.5 w-3.5 h-3.5 accent-[#2F5D50]"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-[#2F5D50] dark:text-[#7AC4AE] break-words">
                          Bước {idx + 1}
                          {st.title ? ` — ${st.title}` : ''}
                        </span>
                        <ConfidenceTag level={st.confidence} />
                      </div>
                      <p className="text-[#1A1C1B] dark:text-[#F2F1EC] mt-0.5 leading-relaxed break-words [overflow-wrap:anywhere]">
                        {st.description}
                      </p>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            {/* Actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <button
                type="button"
                onClick={() => void handleImportAnotherSource()}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium"
              >
                {activeSourceType === 'url' ? 'Nhập URL khác' : 'Nhập lại nguồn khác'}
              </button>

              <button
                type="button"
                onClick={handleConfirmReviewToForm}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] text-white dark:text-[#121413] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5"
              >
                <span>Chuyển vào biểu mẫu kiểm tra & lưu</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* STAGE: INPUT FORM (URL OR TEXT) */}
        {status !== 'ready_for_review' && status !== 'multiple_recipes' && (
          <>
            {mode === 'url' ? (
              <form onSubmit={(e) => void handleStartUrlImport(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="import-url-input"
                    className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
                  >
                    Đường dẫn trang công thức (HTTP/HTTPS)
                  </label>
                  <div className="relative flex items-center">
                    <input
                      ref={urlInputRef}
                      id="import-url-input"
                      type="url"
                      value={urlInput}
                      disabled={isRunning}
                      onChange={(e) => setUrlInput(e.target.value)}
                      placeholder="https://example.com/cong-thuc"
                      className="w-full min-h-[44px] pl-3.5 pr-11 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50] disabled:opacity-60"
                    />
                    {urlInput.length > 0 && (
                      <button
                        type="button"
                        onClick={handleClearUrlInput}
                        disabled={isRunning}
                        aria-label="Xóa URL"
                        title="Xóa URL"
                        className="absolute right-1.5 w-8 h-8 rounded-lg flex items-center justify-center text-[#5C615E] hover:text-[#1A1C1B] dark:text-[#A4A9A5] dark:hover:text-[#F2F1EC] hover:bg-[#E6E4DD]/60 dark:hover:bg-[#232725] disabled:opacity-40 disabled:pointer-events-none transition-colors"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <p className="mt-1.5 text-[11px] text-[#5C615E] dark:text-[#A4A9A5] leading-relaxed">
                    Ứng dụng kết nối tới Cloudflare Worker để tải trang công khai (hỗ trợ Schema.org Recipe, trang HTML công khai và bài viết Facebook công khai ở mức best-effort). Dữ liệu công thức và API key AI vẫn chỉ được giữ cục bộ trên thiết bị của bạn; nếu trang chặn truy cập tự động, hãy dán nội dung vào tab <strong>Từ văn bản</strong>.
                  </p>
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={handleRequestClose}
                    className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium"
                  >
                    Đóng
                  </button>
                  <button
                    type="submit"
                    disabled={isRunning || isOffline}
                    className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] disabled:opacity-50 text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-1.5"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Tải & trích xuất công thức</span>
                  </button>
                </div>
              </form>
            ) : (
              <form onSubmit={(e) => void handleStartTextImport(e)} className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="import-text-title"
                      className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
                    >
                      Tên món dự kiến (tùy chọn)
                    </label>
                    <input
                      id="import-text-title"
                      type="text"
                      value={textTitle}
                      disabled={isRunning}
                      onChange={(e) => setTextTitle(e.target.value)}
                      placeholder="Ví dụ: Svíčková hoặc Bún chả"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="import-text-source-url"
                      className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
                    >
                      URL nguồn lưu tham khảo (tùy chọn)
                    </label>
                    <input
                      id="import-text-source-url"
                      type="url"
                      value={textSourceUrl}
                      disabled={isRunning}
                      onChange={(e) => setTextSourceUrl(e.target.value)}
                      placeholder="https://..."
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                </div>

                <div>
                  <label
                    htmlFor="import-text-body"
                    className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
                  >
                    Dán nội dung công thức (tiếng Việt, tiếng Séc, tiếng Anh hoặc hỗn hợp)
                  </label>
                  <textarea
                    id="import-text-body"
                    rows={7}
                    value={textBody}
                    disabled={isRunning}
                    onChange={(e) => setTextBody(e.target.value)}
                    placeholder="Dán nguyên văn công thức từ blog, ghi chú điện thoại, bài đăng mạng xã hội..."
                    className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={isRunning || (!textBody.trim() && !textTitle.trim())}
                    onClick={handleOpenRawTextInForm}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium disabled:opacity-50"
                  >
                    Chuyển thẳng sang biểu mẫu thủ công
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleRequestClose}
                      className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium"
                    >
                      Đóng
                    </button>
                    <button
                      type="submit"
                      disabled={isRunning || isOffline}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] disabled:opacity-50 text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-1.5"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>Phân tích bằng trợ lý AI</span>
                    </button>
                  </div>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  );
}
