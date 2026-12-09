import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  Globe,
  Info,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import {
  applyAcceptedCategory,
  applyAcceptedCleanup,
  applyAcceptedCzechGuides,
  applyAcceptedNormalizations,
  applyAcceptedTranslations,
  isFieldUserProtected,
} from '../../services/ai/aiSuggestionApplier';
import { geminiClient, TranslationDirection } from '../../services/ai/geminiClient';
import {
  AiConfidence,
  AiOperationId,
  CategorySuggestionResult,
  CzechAssistanceResult,
  IngredientNormalizationResult,
  IngredientTranslationResult,
  RecipeCleanupResult,
  RecipeReviewResult,
} from '../../types/ai';
import { MAIN_CATEGORY_LABELS, RecipeFormData, SubCategory } from '../../types/recipe';

interface AiAssistantModalProps {
  open: boolean;
  isOffline: boolean;
  formData: RecipeFormData;
  categories: SubCategory[];
  onClose: () => void;
  onApplyToForm: (updatedFormData: RecipeFormData) => void;
}

interface ReviewItemDecision {
  accepted: boolean;
  editedValue: string;
  editedSecondaryValue?: string;
  userEditedInReview: boolean;
}

const OPERATIONS: Array<{
  id: AiOperationId;
  title: string;
  subtitle: string;
}> = [
  {
    id: 'ingredient_translation',
    title: 'Dịch nguyên liệu (Việt ↔ Séc)',
    subtitle: 'Dịch tên nguyên liệu song ngữ mà giữ nguyên số lượng & đơn vị.',
  },
  {
    id: 'recipe_cleanup',
    title: 'Làm sạch văn bản công thức',
    subtitle: 'Chỉnh chính tả, định dạng, ghi chú sơ chế và bước nấu rõ ràng hơn.',
  },
  {
    id: 'ingredient_normalization',
    title: 'Chuẩn hóa tên nguyên liệu',
    subtitle: 'Gợi ý tên tiếng Việt thống nhất (thịt lợn/heo, rau mùi/ngò rí...).',
  },
  {
    id: 'category_suggestion',
    title: 'Gợi ý phân loại',
    subtitle: 'Đề xuất nhóm chính & danh mục phụ từ danh mục sẵn có.',
  },
  {
    id: 'recipe_review',
    title: 'Rà soát chất lượng công thức',
    subtitle: 'Phát hiện định lượng, đơn vị, bước nấu hoặc thời gian có thể thiếu.',
  },
  {
    id: 'czech_assistance',
    title: 'Hỗ trợ nấu ăn tại Séc',
    subtitle: 'Từ khóa tìm mua tại siêu thị Séc, thuật ngữ bếp & nguyên liệu thay thế.',
  },
];

function ConfidenceText({ confidence, uncertain }: { confidence?: AiConfidence; uncertain?: boolean }) {
  if (uncertain || confidence === 'low') {
    return <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">Không chắc chắn</span>;
  }
  if (confidence === 'medium') {
    return <span className="text-[11px] font-medium text-[#5C615E] dark:text-[#A4A9A5]">Gợi ý tham khảo</span>;
  }
  return <span className="text-[11px] font-medium text-[#2F5D50] dark:text-[#7AC4AE]">Độ tin cậy cao</span>;
}

export function AiAssistantModal({
  open,
  isOffline,
  formData,
  categories,
  onClose,
  onApplyToForm,
}: AiAssistantModalProps) {
  const [selectedOp, setSelectedOp] = useState<AiOperationId>('ingredient_translation');
  const [direction, setDirection] = useState<TranslationDirection>('vi_to_cs');
  const [includeCookingNotes, setIncludeCookingNotes] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const [cleanupResult, setCleanupResult] = useState<RecipeCleanupResult | null>(null);
  const [translationResult, setTranslationResult] = useState<IngredientTranslationResult | null>(
    null
  );
  const [normResult, setNormResult] = useState<IngredientNormalizationResult | null>(null);
  const [categoryResult, setCategoryResult] = useState<CategorySuggestionResult | null>(null);
  const [reviewResult, setReviewResult] = useState<RecipeReviewResult | null>(null);
  const [czechResult, setCzechResult] = useState<CzechAssistanceResult | null>(null);

  // Per-item review decisions keyed by logical item key
  const [decisions, setDecisions] = useState<Record<string, ReviewItemDecision>>({});
  const [selectedCategoryIdx, setSelectedCategoryIdx] = useState<number | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const clearResults = () => {
    setErrorMessage(null);
    setWarnings([]);
    setCleanupResult(null);
    setTranslationResult(null);
    setNormResult(null);
    setCategoryResult(null);
    setReviewResult(null);
    setCzechResult(null);
    setDecisions({});
    setSelectedCategoryIdx(null);
  };

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort();
      abortRef.current = null;
      setIsLoading(false);
    }
  }, [open]);

  if (!open) return null;

  const handleCancelRequest = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsLoading(false);
  };

  const handleRunAi = async () => {
    if (isLoading) return;
    clearResults();

    const controller = new AbortController();
    abortRef.current = controller;
    setIsLoading(true);

    try {
      const response = await geminiClient.runOperation(selectedOp, formData, categories, {
        includeCookingNotes,
        direction,
        signal: controller.signal,
      });

      if (!response.success || !response.result) {
        setErrorMessage(
          response.errors?.[0]?.message ||
            'Không thể xử lý yêu cầu Gemini AI. Dữ liệu đang nhập của bạn vẫn an toàn.'
        );
        return;
      }

      setWarnings(response.warnings || []);

      // Initialize review decisions with non-destructive defaults (conflicts unchecked!)
      const initDecisions: Record<string, ReviewItemDecision> = {};

      if (selectedOp === 'recipe_cleanup') {
        const res = response.result as RecipeCleanupResult;
        setCleanupResult(res);

        if (res.vietnameseName && res.vietnameseName !== formData.vietnameseName) {
          const protectedField = isFieldUserProtected(
            formData,
            'vietnameseName',
            formData.vietnameseName
          );
          initDecisions['field_vietnameseName'] = {
            accepted: !protectedField && !formData.vietnameseName.trim(),
            editedValue: res.vietnameseName,
            userEditedInReview: false,
          };
        }
        if (res.originalName && res.originalName !== formData.originalName) {
          const protectedField = isFieldUserProtected(
            formData,
            'originalName',
            formData.originalName
          );
          initDecisions['field_originalName'] = {
            accepted: !protectedField && !formData.originalName.trim(),
            editedValue: res.originalName,
            userEditedInReview: false,
          };
        }
        if (res.description && res.description !== formData.description) {
          const protectedField = isFieldUserProtected(
            formData,
            'description',
            formData.description
          );
          initDecisions['field_description'] = {
            accepted: !protectedField && !formData.description.trim(),
            editedValue: res.description,
            userEditedInReview: false,
          };
        }
        if (res.tips && res.tips !== formData.tips) {
          const protectedField = isFieldUserProtected(formData, 'tips', formData.tips);
          initDecisions['field_tips'] = {
            accepted: !protectedField && !formData.tips.trim(),
            editedValue: res.tips,
            userEditedInReview: false,
          };
        }
        for (const item of res.cleanedIngredients) {
          const orig = formData.ingredients.find((i) => i.id === item.ingredientId);
          if (!orig) continue;
          const hasChange =
            item.nameVi !== orig.nameVi || item.preparationNote !== orig.preparationNote;
          if (!hasChange) continue;
          const hasUserContent = Boolean(orig.nameVi.trim()) && orig.userEdited;
          initDecisions[`ing_${item.ingredientId}`] = {
            accepted: !hasUserContent && item.confidence !== 'low',
            editedValue: item.nameVi,
            editedSecondaryValue: item.preparationNote,
            userEditedInReview: false,
          };
        }
        for (const st of res.cleanedSteps) {
          const orig = formData.steps.find((s) => s.id === st.stepId);
          if (!orig) continue;
          const hasChange =
            st.title !== orig.title || st.description !== orig.description || st.note !== orig.note;
          if (!hasChange) continue;
          const hasUserContent = Boolean(orig.description.trim()) && orig.userEdited;
          initDecisions[`step_${st.stepId}`] = {
            accepted: !hasUserContent && st.confidence !== 'low',
            editedValue: st.description,
            editedSecondaryValue: st.title,
            userEditedInReview: false,
          };
        }
      } else if (selectedOp === 'ingredient_translation') {
        const res = response.result as IngredientTranslationResult;
        setTranslationResult(res);
        for (const item of res.items) {
          const orig = formData.ingredients.find((i) => i.id === item.ingredientId);
          if (!orig) continue;
          // Auto-accept ONLY empty target fields that aren't low-confidence conflicts
          const csMissing = !orig.nameCs.trim() && Boolean(item.nameCs.trim());
          const viMissing = !orig.nameVi.trim() && Boolean(item.nameVi.trim());
          initDecisions[`trans_${item.ingredientId}`] = {
            accepted: (csMissing || viMissing) && item.confidence !== 'low',
            editedValue: direction === 'cs_to_vi' ? item.nameVi : item.nameCs,
            editedSecondaryValue: direction === 'bilingual' ? item.nameVi : undefined,
            userEditedInReview: false,
          };
        }
      } else if (selectedOp === 'ingredient_normalization') {
        const res = response.result as IngredientNormalizationResult;
        setNormResult(res);
        for (const item of res.items) {
          if (item.suggestedNameVi === item.currentNameVi) continue;
          initDecisions[`norm_${item.ingredientId}`] = {
            // Normalization changes an existing name -> require explicit user accept
            accepted: false,
            editedValue: item.suggestedNameVi,
            userEditedInReview: false,
          };
        }
      } else if (selectedOp === 'category_suggestion') {
        const res = response.result as CategorySuggestionResult;
        setCategoryResult(res);
        if (res.suggestions.length === 1 && !res.uncertain) {
          setSelectedCategoryIdx(0);
        }
      } else if (selectedOp === 'recipe_review') {
        setReviewResult(response.result as RecipeReviewResult);
      } else if (selectedOp === 'czech_assistance') {
        const res = response.result as CzechAssistanceResult;
        setCzechResult(res);
        for (const g of res.ingredientGuides) {
          const orig = formData.ingredients.find((i) => i.id === g.ingredientId);
          if (!orig) continue;
          initDecisions[`cs_${g.ingredientId}`] = {
            accepted: !orig.nameCs.trim() && g.isExactMatch && g.confidence !== 'low',
            editedValue: g.directTranslationCs,
            userEditedInReview: false,
          };
        }
      }

      setDecisions(initDecisions);
    } finally {
      abortRef.current = null;
      setIsLoading(false);
    }
  };

  const toggleDecision = (key: string, accepted: boolean) => {
    setDecisions((prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      return {
        ...prev,
        [key]: { ...existing, accepted },
      };
    });
  };

  const updateDecisionValue = (
    key: string,
    value: string,
    secondaryValue?: string
  ) => {
    setDecisions((prev) => {
      const existing = prev[key];
      if (!existing) return prev;
      return {
        ...prev,
        [key]: {
          ...existing,
          accepted: true,
          editedValue: value,
          ...(secondaryValue !== undefined ? { editedSecondaryValue: secondaryValue } : {}),
          userEditedInReview: true,
        },
      };
    });
  };

  const handleAcceptAllSafe = () => {
    setDecisions((prev) => {
      const next: Record<string, ReviewItemDecision> = { ...prev };
      for (const [key, dec] of Object.entries(prev)) {
        if (key.startsWith('trans_') && translationResult) {
          const id = key.replace('trans_', '');
          const orig = formData.ingredients.find((i) => i.id === id);
          const aiItem = translationResult.items.find((i) => i.ingredientId === id);
          if (!orig || !aiItem) continue;
          const targetEmpty =
            direction === 'cs_to_vi'
              ? !orig.nameVi.trim()
              : direction === 'vi_to_cs'
                ? !orig.nameCs.trim()
                : !orig.nameCs.trim() || !orig.nameVi.trim();
          if (targetEmpty && !aiItem.isApproximate && aiItem.confidence !== 'low') {
            next[key] = { ...dec, accepted: true };
          }
        } else if (key.startsWith('cs_') && czechResult) {
          const id = key.replace('cs_', '');
          const orig = formData.ingredients.find((i) => i.id === id);
          const g = czechResult.ingredientGuides.find((i) => i.ingredientId === id);
          if (orig && g && !orig.nameCs.trim() && g.isExactMatch && g.confidence !== 'low') {
            next[key] = { ...dec, accepted: true };
          }
        } else if (key.startsWith('field_')) {
          const f = key.replace('field_', '') as 'vietnameseName' | 'originalName' | 'description' | 'tips';
          if (!formData[f].trim()) {
            next[key] = { ...dec, accepted: true };
          }
        }
      }
      return next;
    });
  };

  const acceptedCount =
    Object.values(decisions).filter((d) => d.accepted).length +
    (selectedOp === 'category_suggestion' && selectedCategoryIdx !== null ? 1 : 0);

  const handleApplySelected = () => {
    let nextFormData = formData;

    if (selectedOp === 'recipe_cleanup' && cleanupResult) {
      const ingPatches: Record<
        string,
        { nameVi?: string; preparationNote?: string; userEditedInReview: boolean }
      > = {};
      for (const item of cleanupResult.cleanedIngredients) {
        const d = decisions[`ing_${item.ingredientId}`];
        if (d?.accepted) {
          ingPatches[item.ingredientId] = {
            nameVi: d.editedValue,
            preparationNote: d.editedSecondaryValue ?? item.preparationNote,
            userEditedInReview: d.userEditedInReview,
          };
        }
      }

      const stepPatches: Record<
        string,
        { title?: string; description?: string; note?: string; userEditedInReview: boolean }
      > = {};
      for (const st of cleanupResult.cleanedSteps) {
        const d = decisions[`step_${st.stepId}`];
        if (d?.accepted) {
          stepPatches[st.stepId] = {
            title: d.editedSecondaryValue ?? st.title,
            description: d.editedValue,
            note: st.note,
            userEditedInReview: d.userEditedInReview,
          };
        }
      }

      nextFormData = applyAcceptedCleanup(formData, {
        ...(decisions['field_vietnameseName']?.accepted
          ? {
              vietnameseName: {
                value: decisions['field_vietnameseName'].editedValue,
                userEditedInReview: decisions['field_vietnameseName'].userEditedInReview,
              },
            }
          : {}),
        ...(decisions['field_originalName']?.accepted
          ? {
              originalName: {
                value: decisions['field_originalName'].editedValue,
                userEditedInReview: decisions['field_originalName'].userEditedInReview,
              },
            }
          : {}),
        ...(decisions['field_description']?.accepted
          ? {
              description: {
                value: decisions['field_description'].editedValue,
                userEditedInReview: decisions['field_description'].userEditedInReview,
              },
            }
          : {}),
        ...(decisions['field_tips']?.accepted
          ? {
              tips: {
                value: decisions['field_tips'].editedValue,
                userEditedInReview: decisions['field_tips'].userEditedInReview,
              },
            }
          : {}),
        ingredients: ingPatches,
        steps: stepPatches,
      });
    } else if (selectedOp === 'ingredient_translation' && translationResult) {
      const items = translationResult.items
        .map((item) => {
          const d = decisions[`trans_${item.ingredientId}`];
          if (!d?.accepted) return null;
          return {
            ingredientId: item.ingredientId,
            applyNameVi: direction === 'cs_to_vi' || direction === 'bilingual',
            nameVi:
              direction === 'cs_to_vi'
                ? d.editedValue
                : direction === 'bilingual'
                  ? d.editedSecondaryValue ?? item.nameVi
                  : item.nameVi,
            applyNameCs: direction === 'vi_to_cs' || direction === 'bilingual',
            nameCs: direction === 'cs_to_vi' ? item.nameCs : d.editedValue,
            userEditedInReview: d.userEditedInReview,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      nextFormData = applyAcceptedTranslations(formData, items);
    } else if (selectedOp === 'ingredient_normalization' && normResult) {
      const items = normResult.items
        .map((item) => {
          const d = decisions[`norm_${item.ingredientId}`];
          if (!d?.accepted) return null;
          return {
            ingredientId: item.ingredientId,
            suggestedNameVi: d.editedValue,
            userEditedInReview: d.userEditedInReview,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      nextFormData = applyAcceptedNormalizations(formData, items);
    } else if (
      selectedOp === 'category_suggestion' &&
      categoryResult &&
      selectedCategoryIdx !== null
    ) {
      const chosen = categoryResult.suggestions[selectedCategoryIdx];
      if (chosen) {
        nextFormData = applyAcceptedCategory(
          formData,
          { mainCategory: chosen.mainCategory, subCategoryId: chosen.subCategoryId },
          categories
        );
      }
    } else if (selectedOp === 'czech_assistance' && czechResult) {
      const items = czechResult.ingredientGuides
        .map((g) => {
          const d = decisions[`cs_${g.ingredientId}`];
          if (!d?.accepted) return null;
          return {
            ingredientId: g.ingredientId,
            nameCs: d.editedValue,
            userEditedInReview: d.userEditedInReview,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);

      nextFormData = applyAcceptedCzechGuides(formData, items);
    }

    onApplyToForm(nextFormData);
    onClose();
  };

  const hasAnyResult = Boolean(
    cleanupResult ||
      translationResult ||
      normResult ||
      categoryResult ||
      reviewResult ||
      czechResult
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ai-assistant-title"
    >
      <div className="w-full sm:max-w-3xl bg-white dark:bg-[#1A1D1B] rounded-t-3xl sm:rounded-2xl border border-[#E6E4DD] dark:border-[#2A2F2C] shadow-xl max-h-[92dvh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Sparkles className="w-5 h-5 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
            <div className="min-w-0">
              <h2
                id="ai-assistant-title"
                className="text-base sm:text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate"
              >
                Trợ lý Gemini AI (Kiểm tra trước khi áp dụng)
              </h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] truncate">
                AI chỉ gợi ý — không tự ghi đè hay lưu công thức nếu bạn chưa xác nhận.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="min-w-[40px] min-h-[40px] rounded-xl flex items-center justify-center text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            aria-label="Đóng Trợ lý AI"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain p-5 space-y-5">
          {/* Privacy & Consent Notice */}
          <div className="p-3.5 rounded-xl bg-[#F3F2EE] dark:bg-[#232725] text-xs text-[#404442] dark:text-[#C5C9C6] space-y-2">
            <div className="flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                Khi bạn bấm <strong>Phân tích với Gemini</strong>, hệ thống chỉ gửi tên món, nguyên liệu và các bước thực hiện qua máy chủ bảo mật của ứng dụng tới Gemini AI.{' '}
                <strong>Ghi chú cá nhân, ảnh, danh sách mua sắm và các công thức khác không được gửi.</strong>
              </p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer pl-6">
              <input
                type="checkbox"
                checked={includeCookingNotes}
                onChange={(e) => setIncludeCookingNotes(e.target.checked)}
                className="w-4 h-4 rounded accent-[#2F5D50]"
              />
              <span>Bao gồm Ghi chú nấu ăn (tùy chọn)</span>
            </label>
          </div>

          {/* Operation Picker */}
          <div className="space-y-2.5">
            <p className="text-xs font-semibold text-[#5C615E] dark:text-[#A4A9A5]">
              Chọn tác vụ hỗ trợ
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {OPERATIONS.map((op) => {
                const active = selectedOp === op.id;
                return (
                  <button
                    key={op.id}
                    type="button"
                    disabled={isLoading}
                    onClick={() => {
                      setSelectedOp(op.id);
                      clearResults();
                    }}
                    className={`text-left p-3 rounded-xl border transition-colors ${
                      active
                        ? 'bg-[#2F5D50]/10 dark:bg-[#4E9A84]/15 border-[#2F5D50] dark:border-[#4E9A84]'
                        : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C] hover:bg-[#F3F2EE] dark:hover:bg-[#1E2220]'
                    }`}
                  >
                    <p className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                      {op.title}
                    </p>
                    <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                      {op.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Translation Direction Option */}
          {selectedOp === 'ingredient_translation' && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] inline-flex items-center gap-1">
                <Globe className="w-3.5 h-3.5" /> Chiều dịch:
              </span>
              {(
                [
                  { id: 'vi_to_cs', label: 'Tiếng Việt → Tiếng Séc' },
                  { id: 'cs_to_vi', label: 'Tiếng Séc → Tiếng Việt' },
                  { id: 'bilingual', label: 'Cả hai chiều' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isLoading}
                  onClick={() => setDirection(opt.id)}
                  className={`min-h-[36px] px-3 py-1 rounded-xl text-xs font-medium border ${
                    direction === opt.id
                      ? 'bg-[#2F5D50] text-white border-[#2F5D50] dark:bg-[#4E9A84] dark:text-[#121413] dark:border-[#4E9A84]'
                      : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          {/* Action Trigger / Cancel / Offline Warning */}
          {isOffline ? (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Thiết bị đang ngoại tuyến (Offline). Tính năng Gemini AI tạm khóa cho tới khi có mạng; mọi dữ liệu công thức cục bộ vẫn chỉnh sửa bình thường.
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isLoading}
                onClick={() => void handleRunAi()}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2 disabled:opacity-60"
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang gửi yêu cầu tới Gemini...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>{hasAnyResult ? 'Chạy lại phân tích' : 'Phân tích với Gemini'}</span>
                  </>
                )}
              </button>

              {isLoading && (
                <button
                  type="button"
                  onClick={handleCancelRequest}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                >
                  Hủy yêu cầu
                </button>
              )}
            </div>
          )}

          {/* Error State with Retry */}
          {errorMessage && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-800 dark:text-red-200 space-y-2.5"
            >
              <p className="font-medium">{errorMessage}</p>
              {!isOffline && (
                <button
                  type="button"
                  onClick={() => void handleRunAi()}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-red-200 dark:border-red-800 text-xs font-medium inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Thử lại</span>
                </button>
              )}
            </div>
          )}

          {/* Warnings from AI */}
          {warnings.length > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              <p className="font-semibold">Lưu ý từ Gemini:</p>
              {warnings.map((w, i) => (
                <p key={i}>· {w}</p>
              ))}
            </div>
          )}

          {/* REVIEW RESULTS SECTION */}
          {hasAnyResult && Object.keys(decisions).length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E6E4DD] dark:border-[#2A2F2C]">
              <p className="text-xs font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                Xem lại &amp; chọn từng gợi ý ({acceptedCount} mục được chọn)
              </p>
              <button
                type="button"
                onClick={handleAcceptAllSafe}
                className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[#2F5D50]/30 dark:border-[#4E9A84]/40 text-xs font-medium text-[#2F5D50] dark:text-[#7AC4AE] inline-flex items-center gap-1.5"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>Chọn các gợi ý an toàn</span>
              </button>
            </div>
          )}

          {/* 1. INGREDIENT TRANSLATION REVIEW */}
          {selectedOp === 'ingredient_translation' && translationResult && (
            <div className="space-y-3">
              {translationResult.items.length === 0 ? (
                <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                  Không có nguyên liệu nào để dịch.
                </p>
              ) : (
                translationResult.items.map((item) => {
                  const key = `trans_${item.ingredientId}`;
                  const dec = decisions[key];
                  const orig = formData.ingredients.find((i) => i.id === item.ingredientId);
                  if (!orig || !dec) return null;
                  const targetCurrent =
                    direction === 'cs_to_vi' ? orig.nameVi : orig.nameCs;
                  const hasConflict = Boolean(targetCurrent.trim()) && targetCurrent.trim() !== dec.editedValue.trim();

                  return (
                    <div
                      key={item.ingredientId}
                      className={`p-3.5 rounded-xl border space-y-2.5 ${
                        dec.accepted
                          ? 'bg-[#2F5D50]/5 dark:bg-[#4E9A84]/10 border-[#2F5D50]/40 dark:border-[#4E9A84]/40'
                          : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-xs">
                          <span className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
                            {orig.nameVi || orig.originalName || 'Nguyên liệu'}
                          </span>
                          {(orig.quantity || orig.unit) && (
                            <span className="ml-2 text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                              ({[orig.quantity, orig.unit].filter(Boolean).join(' ')} — giữ nguyên)
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {item.isApproximate && (
                            <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                              Tương đương gần đúng
                            </span>
                          )}
                          <ConfidenceText confidence={item.confidence} />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs min-w-0">
                        <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] min-w-0">
                          <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                            Hiện tại ({direction === 'cs_to_vi' ? 'Tiếng Việt' : 'Tiếng Séc'})
                          </p>
                          <p className="mt-0.5 font-medium break-words">
                            {targetCurrent || '(Trống)'}
                          </p>
                        </div>
                        <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] min-w-0">
                          <label className="block text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mb-1">
                            Gợi ý ({direction === 'cs_to_vi' ? 'Tiếng Việt' : 'Tiếng Séc'} · có thể sửa)
                          </label>
                          <input
                            type="text"
                            value={dec.editedValue}
                            onChange={(e) => updateDecisionValue(key, e.target.value)}
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
                          />
                          {direction === 'bilingual' && (
                            <input
                              type="text"
                              value={dec.editedSecondaryValue ?? item.nameVi}
                              onChange={(e) =>
                                updateDecisionValue(key, dec.editedValue, e.target.value)
                              }
                              placeholder="Tên tiếng Việt"
                              className="mt-1.5 w-full min-h-[38px] px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
                            />
                          )}
                        </div>
                      </div>

                      {(item.explanation || item.warning || hasConflict) && (
                        <div className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] space-y-0.5">
                          {hasConflict && (
                            <p className="text-amber-700 dark:text-amber-300">
                              Xung đột: Trường này đang có giá trị sẵn, hệ thống không tự ghi đè.
                            </p>
                          )}
                          {item.explanation && <p>{item.explanation}</p>}
                          {item.warning && <p className="text-amber-700 dark:text-amber-300">{item.warning}</p>}
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => toggleDecision(key, true)}
                          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium inline-flex items-center gap-1 ${
                            dec.accepted
                              ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                              : 'border border-[#E6E4DD] dark:border-[#2A2F2C]'
                          }`}
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>{dec.accepted ? 'Đã chọn' : 'Chấp nhận'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleDecision(key, false)}
                          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium ${
                            !dec.accepted
                              ? 'bg-[#F3F2EE] dark:bg-[#232725] text-[#1A1C1B] dark:text-[#F2F1EC]'
                              : 'text-[#5C615E] dark:text-[#A4A9A5]'
                          }`}
                        >
                          Từ chối
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 2. RECIPE CLEANUP REVIEW */}
          {selectedOp === 'recipe_cleanup' && cleanupResult && (
            <div className="space-y-3">
              {(
                [
                  { key: 'field_vietnameseName', label: 'Tên món tiếng Việt', orig: formData.vietnameseName },
                  { key: 'field_originalName', label: 'Tên gốc', orig: formData.originalName },
                  { key: 'field_description', label: 'Mô tả ngắn', orig: formData.description },
                  { key: 'field_tips', label: 'Mẹo nấu ăn', orig: formData.tips },
                ] as const
              ).map((f) => {
                const dec = decisions[f.key];
                if (!dec) return null;
                return (
                  <ReviewFieldCard
                    key={f.key}
                    label={f.label}
                    originalValue={f.orig}
                    editedValue={dec.editedValue}
                    accepted={dec.accepted}
                    onChangeValue={(v) => updateDecisionValue(f.key, v)}
                    onToggle={(acc) => toggleDecision(f.key, acc)}
                  />
                );
              })}

              {cleanupResult.cleanedIngredients.map((item) => {
                const key = `ing_${item.ingredientId}`;
                const dec = decisions[key];
                const orig = formData.ingredients.find((i) => i.id === item.ingredientId);
                if (!dec || !orig) return null;
                return (
                  <div
                    key={key}
                    className={`p-3.5 rounded-xl border space-y-2 ${
                      dec.accepted
                        ? 'bg-[#2F5D50]/5 dark:bg-[#4E9A84]/10 border-[#2F5D50]/40'
                        : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                    }`}
                  >
                    <div className="flex justify-between gap-2 text-xs">
                      <span className="font-semibold">Nguyên liệu: {orig.nameVi}</span>
                      <ConfidenceText confidence={item.confidence} />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs min-w-0">
                      <div className="p-2 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] min-w-0">
                        <p className="text-[11px] text-[#5C615E]">Hiện tại</p>
                        <p className="mt-0.5 break-words">{orig.nameVi} {orig.preparationNote ? `· ${orig.preparationNote}` : ''}</p>
                      </div>
                      <div className="p-2 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-1.5 min-w-0">
                        <input
                          type="text"
                          value={dec.editedValue}
                          onChange={(e) =>
                            updateDecisionValue(key, e.target.value, dec.editedSecondaryValue)
                          }
                          className="w-full min-h-[38px] px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
                        />
                        <input
                          type="text"
                          value={dec.editedSecondaryValue ?? ''}
                          onChange={(e) =>
                            updateDecisionValue(key, dec.editedValue, e.target.value)
                          }
                          placeholder="Ghi chú sơ chế"
                          className="w-full min-h-[38px] px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
                        />
                      </div>
                    </div>
                    {item.warning && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">{item.warning}</p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => toggleDecision(key, true)}
                        className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium ${
                          dec.accepted ? 'bg-[#2F5D50] text-white' : 'border border-[#E6E4DD] dark:border-[#2A2F2C]'
                        }`}
                      >
                        {dec.accepted ? 'Đã chọn' : 'Chấp nhận'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleDecision(key, false)}
                        className="min-h-[34px] px-3 py-1 rounded-lg text-xs text-[#5C615E]"
                      >
                        Từ chối
                      </button>
                    </div>
                  </div>
                );
              })}

              {cleanupResult.cleanedSteps.map((st) => {
                const key = `step_${st.stepId}`;
                const dec = decisions[key];
                const orig = formData.steps.find((s) => s.id === st.stepId);
                if (!dec || !orig) return null;
                return (
                  <ReviewFieldCard
                    key={key}
                    label={`Bước ${orig.order}: ${orig.title || 'Mô tả bước'}`}
                    originalValue={orig.description}
                    editedValue={dec.editedValue}
                    accepted={dec.accepted}
                    multiline
                    onChangeValue={(v) => updateDecisionValue(key, v, st.title)}
                    onToggle={(acc) => toggleDecision(key, acc)}
                  />
                );
              })}

              {Object.keys(decisions).length === 0 && (
                <p className="text-xs text-[#2F5D50] dark:text-[#7AC4AE]">
                  Nội dung công thức hiện tại đã rõ ràng, không có thay đổi nào cần đề xuất.
                </p>
              )}
            </div>
          )}

          {/* 3. INGREDIENT NORMALIZATION REVIEW */}
          {selectedOp === 'ingredient_normalization' && normResult && (
            <div className="space-y-3">
              {Object.keys(decisions).length === 0 ? (
                <p className="text-xs text-[#2F5D50] dark:text-[#7AC4AE]">
                  Tên các nguyên liệu đều đã thống nhất.
                </p>
              ) : (
                normResult.items.map((item) => {
                  const key = `norm_${item.ingredientId}`;
                  const dec = decisions[key];
                  if (!dec) return null;
                  return (
                    <div key={key} className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] space-y-2">
                      <div className="flex justify-between gap-2 text-xs">
                        <span>
                          Hiện tại: <strong>{item.currentNameVi}</strong>
                        </span>
                        <ConfidenceText confidence={item.confidence} />
                      </div>
                      <input
                        type="text"
                        value={dec.editedValue}
                        onChange={(e) => updateDecisionValue(key, e.target.value)}
                        className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs"
                      />
                      <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">{item.reason}</p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => toggleDecision(key, true)}
                          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium ${
                            dec.accepted ? 'bg-[#2F5D50] text-white' : 'border border-[#E6E4DD] dark:border-[#2A2F2C]'
                          }`}
                        >
                          {dec.accepted ? 'Đã chọn' : 'Chấp nhận'}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleDecision(key, false)}
                          className="min-h-[34px] px-3 py-1 rounded-lg text-xs text-[#5C615E]"
                        >
                          Giữ nguyên gốc
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* 4. CATEGORY SUGGESTION REVIEW */}
          {selectedOp === 'category_suggestion' && categoryResult && (
            <div className="space-y-3">
              {categoryResult.uncertain && (
                <p className="text-xs text-amber-700 dark:text-amber-300">
                  Mức độ phân loại chưa chắc chắn tuyệt đối — vui lòng chọn thủ công phương án phù hợp nhất bên dưới.
                </p>
              )}
              {categoryResult.suggestions.length === 0 ? (
                <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                  Không tìm thấy danh mục phù hợp trong cấu hình danh mục hiện có.
                </p>
              ) : (
                categoryResult.suggestions.map((sug, idx) => {
                  const chosen = selectedCategoryIdx === idx;
                  return (
                    <button
                      key={`${sug.subCategoryId}_${idx}`}
                      type="button"
                      onClick={() => setSelectedCategoryIdx(chosen ? null : idx)}
                      className={`w-full text-left p-3.5 rounded-xl border space-y-1 transition-colors ${
                        chosen
                          ? 'bg-[#2F5D50]/10 border-[#2F5D50] dark:bg-[#4E9A84]/15 dark:border-[#4E9A84]'
                          : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          {MAIN_CATEGORY_LABELS[sug.mainCategory]} · {sug.subCategoryName}
                        </span>
                        <ConfidenceText confidence={sug.confidence} uncertain={categoryResult.uncertain} />
                      </div>
                      <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">{sug.reason}</p>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* 5. RECIPE REVIEW (READ-ONLY FINDINGS) */}
          {selectedOp === 'recipe_review' && reviewResult && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs">
                <p className="font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">Tổng quan rà soát</p>
                <p className="mt-1 text-[#404442] dark:text-[#C5C9C6]">{reviewResult.summary}</p>
              </div>
              {reviewResult.findings.map((f, idx) => (
                <div
                  key={idx}
                  className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                    f.severity === 'warning'
                      ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-900/50'
                      : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                  }`}
                >
                  <div className="flex items-center gap-1.5 font-semibold">
                    {f.severity === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    ) : (
                      <Info className="w-3.5 h-3.5 text-[#2F5D50] dark:text-[#7AC4AE]" />
                    )}
                    <span>{f.message}</span>
                  </div>
                  {f.suggestion && (
                    <p className="text-[#5C615E] dark:text-[#A4A9A5] pl-5">Gợi ý: {f.suggestion}</p>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 6. CZECH ASSISTANCE REVIEW */}
          {selectedOp === 'czech_assistance' && czechResult && (
            <div className="space-y-3">
              {czechResult.recipeTitleCs && (
                <div className="p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs">
                  <span className="text-[#5C615E] dark:text-[#A4A9A5]">Tên món gợi ý bằng tiếng Séc: </span>
                  <strong>{czechResult.recipeTitleCs}</strong>
                </div>
              )}

              {czechResult.ingredientGuides.map((g) => {
                const key = `cs_${g.ingredientId}`;
                const dec = decisions[key];
                if (!dec) return null;
                return (
                  <div key={key} className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <strong>{g.nameVi}</strong>
                      <span className={`text-[11px] font-medium ${g.isExactMatch ? 'text-[#2F5D50] dark:text-[#7AC4AE]' : 'text-amber-700 dark:text-amber-300'}`}>
                        {g.isExactMatch ? 'Dịch trực tiếp' : 'Thay thế tương đương'}
                      </span>
                    </div>
                    <input
                      type="text"
                      value={dec.editedValue}
                      onChange={(e) => updateDecisionValue(key, e.target.value)}
                      className="w-full min-h-[36px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C]"
                    />
                    {g.czechSearchTerms.length > 0 && (
                      <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                        Từ khóa tìm mua tại Séc: {g.czechSearchTerms.join(', ')}
                      </p>
                    )}
                    {g.culturalOrSubstituteNote && (
                      <p className="text-[11px] text-amber-800 dark:text-amber-300">
                        {g.culturalOrSubstituteNote}
                      </p>
                    )}
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => toggleDecision(key, true)}
                        className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium ${
                          dec.accepted ? 'bg-[#2F5D50] text-white' : 'border border-[#E6E4DD] dark:border-[#2A2F2C]'
                        }`}
                      >
                        {dec.accepted ? 'Đã chọn chép vào tên tiếng Séc' : 'Áp dụng vào tên tiếng Séc'}
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleDecision(key, false)}
                        className="min-h-[34px] px-3 py-1 rounded-lg text-xs text-[#5C615E]"
                      >
                        Bỏ qua
                      </button>
                    </div>
                  </div>
                );
              })}

              {czechResult.terminologyNotes.length > 0 && (
                <div className="p-3.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] space-y-1.5 text-xs">
                  <p className="font-semibold">Thuật ngữ nấu ăn Việt – Séc</p>
                  {czechResult.terminologyNotes.map((t, i) => (
                    <p key={i} className="text-[#404442] dark:text-[#C5C9C6]">
                      <strong>{t.termVi}</strong> → <strong>{t.termCs}</strong>
                      {t.note ? ` · ${t.note}` : ''}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium"
          >
            {selectedOp === 'recipe_review' ? 'Đóng' : 'Hủy bỏ'}
          </button>

          {selectedOp !== 'recipe_review' && hasAnyResult && (
            <button
              type="button"
              disabled={acceptedCount === 0}
              onClick={handleApplySelected}
              className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-40"
            >
              <Check className="w-4 h-4" />
              <span>Áp dụng {acceptedCount} mục vào biểu mẫu</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function ReviewFieldCard({
  label,
  originalValue,
  editedValue,
  accepted,
  multiline = false,
  onChangeValue,
  onToggle,
}: {
  label: string;
  originalValue: string;
  editedValue: string;
  accepted: boolean;
  multiline?: boolean;
  onChangeValue: (val: string) => void;
  onToggle: (acc: boolean) => void;
}) {
  return (
    <div
      className={`p-3.5 rounded-xl border space-y-2 text-xs ${
        accepted
          ? 'bg-[#2F5D50]/5 dark:bg-[#4E9A84]/10 border-[#2F5D50]/40'
          : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
      }`}
    >
      <p className="font-semibold">{label}</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 min-w-0">
        <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] min-w-0">
          <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">Hiện tại</p>
          <p className="mt-0.5 whitespace-pre-line break-words">{originalValue || '(Trống)'}</p>
        </div>
        <div className="p-2.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] min-w-0">
          <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] mb-1">Gợi ý (có thể sửa)</p>
          {multiline ? (
            <textarea
              rows={3}
              value={editedValue}
              onChange={(e) => onChangeValue(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
            />
          ) : (
            <input
              type="text"
              value={editedValue}
              onChange={(e) => onChangeValue(e.target.value)}
              className="w-full min-h-[38px] px-2.5 py-1.5 rounded border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] text-xs"
            />
          )}
        </div>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onToggle(true)}
          className={`min-h-[34px] px-3 py-1 rounded-lg text-xs font-medium ${
            accepted ? 'bg-[#2F5D50] text-white' : 'border border-[#E6E4DD] dark:border-[#2A2F2C]'
          }`}
        >
          {accepted ? 'Đã chọn' : 'Chấp nhận'}
        </button>
        <button
          type="button"
          onClick={() => onToggle(false)}
          className="min-h-[34px] px-3 py-1 rounded-lg text-xs text-[#5C615E]"
        >
          Từ chối
        </button>
      </div>
    </div>
  );
}
