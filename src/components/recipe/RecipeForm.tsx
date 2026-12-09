import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FolderPlus,
  ImagePlus,
  Maximize2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { imageRepository } from '../../repositories/imageRepository';
import {
  createEmptyRecipeFormData,
  draftService,
  hasMeaningfulDraftContent,
  recipeToFormData,
  withFieldProvenance,
} from '../../services/draftService';
import { imageService } from '../../services/imageService';
import {
  computeAutoTotalTime,
  recipeService,
  validateRecipeForm,
} from '../../services/recipeService';
import { findPotentialDuplicates } from '../../services/import/duplicateDetector';
import { DuplicateCandidate } from '../../types/import';
import {
  INGREDIENT_ROLE_LABELS,
  resolveIngredientClassification,
} from '../../services/scaling/ingredientScalingService';
import {
  Draft,
  DraftFormType,
  ImageAttributionMetadata,
  Ingredient,
  IngredientGroup,
  IngredientRole,
  MAIN_CATEGORY_LABELS,
  MainCategory,
  Recipe,
  RecipeFormData,
  RecipeImage,
  Step,
  SubCategory,
  YieldType,
} from '../../types/recipe';
import { generateId } from '../../utils/id';
import { buildGoogleImagesSearchUrl } from '../../utils/photosAppLauncher';
import { AiAssistantModal } from '../ai/AiAssistantModal';
import { RecipeImageView } from '../common/RecipeImageView';
import { PhotoSavedNoticeCard } from './PhotoSavedNoticeCard';
import { WikimediaImagePickerModal } from './WikimediaImagePickerModal';

interface RecipeFormProps {
  mode: DraftFormType;
  existingRecipe?: Recipe | null;
  existingRecipes?: Recipe[];
  initialDraft?: Draft | null;
  prefillData?: Partial<RecipeFormData> | null;
  draftIdOverride?: string | null;
  categories: SubCategory[];
  isOffline: boolean;
  onSaved: (savedRecipe: Recipe) => void;
  onCancel: () => void;
  onDraftChanged: () => void;
  onOpenExistingRecipe?: (recipe: Recipe) => void;
}

type AutosaveState = 'idle' | 'saving' | 'saved' | 'error';

export function RecipeForm({
  mode,
  existingRecipe,
  existingRecipes = [],
  initialDraft,
  prefillData,
  draftIdOverride,
  categories,
  isOffline,
  onSaved,
  onCancel,
  onDraftChanged,
  onOpenExistingRecipe,
}: RecipeFormProps) {
  const [draftId] = useState<string>(() => {
    if (initialDraft) return initialDraft.id;
    if (draftIdOverride) return draftIdOverride;
    return draftService.createDraftId(mode, existingRecipe?.id ?? null);
  });
  const [draftCreatedAt] = useState<string>(
    () => initialDraft?.createdAt || new Date().toISOString()
  );

  const [formData, setFormData] = useState<RecipeFormData>(() => {
    if (initialDraft) return initialDraft.data;
    if (existingRecipe) return recipeToFormData(existingRecipe);
    const defaultCat: MainCategory = prefillData?.mainCategory || 'food';
    return createEmptyRecipeFormData(defaultCat, categories, prefillData || undefined);
  });

  const [autosaveState, setAutosaveState] = useState<AutosaveState>(
    initialDraft ? 'saved' : 'idle'
  );
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(
    initialDraft?.lastSavedAt || null
  );
  const [autosaveError, setAutosaveError] = useState<string | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [duplicateCandidates, setDuplicateCandidates] = useState<DuplicateCandidate[] | null>(
    null
  );
  const [imageErrors, setImageErrors] = useState<string[]>([]);
  const [isProcessingImages, setIsProcessingImages] = useState(false);
  const [fullscreenImageId, setFullscreenImageId] = useState<string | null>(null);
  const [newGroupName, setNewGroupName] = useState('');
  const [draggedStepIndex, setDraggedStepIndex] = useState<number | null>(null);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [wikimediaPickerOpen, setWikimediaPickerOpen] = useState(false);
  const [googleImagesGuideVisible, setGoogleImagesGuideVisible] = useState(false);
  const [photoSavedNotice, setPhotoSavedNotice] = useState<{
    savedCount: number;
    target: 'gallery' | string;
  } | null>(null);
  const [stepImageError, setStepImageError] = useState<{
    stepId: string;
    message: string;
  } | null>(null);
  const [imageAttributionById, setImageAttributionById] = useState<
    Record<string, ImageAttributionMetadata>
  >({});

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const isFirstRenderRef = useRef(true);
  const latestFormDataRef = useRef(formData);
  latestFormDataRef.current = formData;

  // Phase 2 concurrency & deferred image integrity refs
  const isSubmittingRef = useRef(false);
  const isClosedOrSavedRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const draftEpochRef = useRef(0);
  const pendingDeleteImageIdsRef = useRef<Set<string>>(new Set());
  const sessionUploadedImageIdsRef = useRef<Set<string>>(
    new Set(!existingRecipe && prefillData?.imageIds ? prefillData.imageIds : [])
  );

  const filteredSubCategories = useMemo(
    () =>
      categories.filter(
        (c) => c.mainCategory === formData.mainCategory && !c.isHidden
      ),
    [categories, formData.mainCategory]
  );

  const validation = useMemo(
    () => validateRecipeForm(formData, categories),
    [formData, categories]
  );

  const performDraftSave = useCallback(
    async (dataToSave: RecipeFormData) => {
      if (isClosedOrSavedRef.current || isSubmittingRef.current) return;
      if (!hasMeaningfulDraftContent(dataToSave)) return;
      const writeEpoch = draftEpochRef.current;

      setAutosaveState('saving');
      setAutosaveError(null);
      try {
        const saved = await draftService.persistDraft({
          draftId,
          recipeId: existingRecipe?.id ?? initialDraft?.recipeId ?? null,
          formType: mode,
          data: dataToSave,
          createdAt: draftCreatedAt,
        });
        if (
          isClosedOrSavedRef.current ||
          isSubmittingRef.current ||
          writeEpoch !== draftEpochRef.current
        ) {
          return;
        }
        setAutosaveState('saved');
        setLastSavedAt(saved.lastSavedAt);
        onDraftChanged();
      } catch (err) {
        if (isClosedOrSavedRef.current) return;
        setAutosaveState('error');
        setAutosaveError(
          err instanceof Error
            ? err.message
            : 'Không thể tự động lưu bản nháp vào IndexedDB.'
        );
      }
    },
    [draftId, existingRecipe?.id, initialDraft?.recipeId, mode, draftCreatedAt, onDraftChanged]
  );

  // Debounced autosave on form changes
  useEffect(() => {
    if (isFirstRenderRef.current) {
      isFirstRenderRef.current = false;
      if (prefillData && hasMeaningfulDraftContent(formData)) {
        void performDraftSave(formData);
      }
      return;
    }

    if (!hasMeaningfulDraftContent(formData) || isClosedOrSavedRef.current) {
      return;
    }

    draftEpochRef.current += 1;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
    }

    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void performDraftSave(latestFormDataRef.current);
    }, 650);

    return () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
    };
  }, [formData, performDraftSave, prefillData]);

  // Warn before closing tab only if currently saving or unsaved error
  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (autosaveState === 'saving' || autosaveState === 'error') {
        e.preventDefault();
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [autosaveState]);

  useEffect(() => {
    let active = true;
    const ids = formData.imageIds;
    if (ids.length === 0) {
      setImageAttributionById({});
      return;
    }
    void Promise.all(ids.map((id) => imageRepository.getById(id)))
      .then((records) => {
        if (!active) return;
        const map: Record<string, ImageAttributionMetadata> = {};
        for (const rec of records) {
          if (rec?.attribution) {
            map[rec.id] = rec.attribution;
          }
        }
        setImageAttributionById(map);
      })
      .catch(() => {
        // Non-fatal metadata preview lookup
      });
    return () => {
      active = false;
    };
  }, [formData.imageIds]);

  const handleMainCategoryChange = (nextCategory: MainCategory) => {
    setFormData((prev) => {
      const validSubs = categories.filter(
        (c) => c.mainCategory === nextCategory && !c.isHidden
      );
      const keepsCurrent = validSubs.some((c) => c.id === prev.subCategoryId);
      const nextSubId = keepsCurrent
        ? prev.subCategoryId
        : recipeService.getDefaultSubCategoryId(nextCategory, categories);

      // Update default yield type if user hasn't customized it yet
      let nextYield = prev.yield;
      if (nextYield && !nextYield.label && nextYield.value === null) {
        nextYield = null;
      }

      return {
        ...prev,
        mainCategory: nextCategory,
        subCategoryId: nextSubId,
        yield: nextYield,
        fieldProvenance: withFieldProvenance(prev, 'mainCategory'),
      };
    });
  };

  const handleTimeChange = (
    field: 'preparationTime' | 'cookingTime' | 'totalTime',
    raw: string
  ) => {
    const trimmed = raw.trim();
    const num = trimmed === '' ? null : Math.max(0, Number.parseInt(trimmed, 10));
    const safeNum = num !== null && Number.isNaN(num) ? null : num;

    setFormData((prev) => {
      if (field === 'totalTime') {
        return {
          ...prev,
          totalTime: safeNum,
          totalTimeManual: safeNum !== null,
          fieldProvenance: withFieldProvenance(prev, 'totalTime'),
        };
      }
      const nextPrep = field === 'preparationTime' ? safeNum : prev.preparationTime;
      const nextCook = field === 'cookingTime' ? safeNum : prev.cookingTime;
      const nextTotal = prev.totalTimeManual
        ? prev.totalTime
        : computeAutoTotalTime(nextPrep, nextCook);

      return {
        ...prev,
        preparationTime: nextPrep,
        cookingTime: nextCook,
        totalTime: nextTotal,
        fieldProvenance: withFieldProvenance(prev, field),
      };
    });
  };

  const handleYieldChange = (patch: { value?: string; unit?: string; label?: string }) => {
    setFormData((prev) => {
      const defaultUnit = prev.mainCategory === 'food' ? 'servings' : 'ml';
      const defaultType: YieldType = prev.mainCategory === 'food' ? 'servings' : 'volume';
      const current = prev.yield || {
        value: null,
        unit: defaultUnit,
        label: '',
        type: defaultType,
      };

      const nextVal =
        patch.value !== undefined
          ? patch.value.trim() === ''
            ? null
            : Number.parseFloat(patch.value)
          : current.value;
      const safeVal = nextVal !== null && Number.isNaN(nextVal) ? null : nextVal;
      const nextUnit = patch.unit !== undefined ? patch.unit : current.unit;

      let nextLabel = patch.label !== undefined ? patch.label : current.label;
      if (patch.label === undefined && (patch.value !== undefined || patch.unit !== undefined)) {
        if (safeVal !== null) {
          const unitDisplay = nextUnit === 'servings' ? 'người ăn' : nextUnit;
          nextLabel = `${safeVal} ${unitDisplay}`.trim();
        } else {
          nextLabel = '';
        }
      }

      if (safeVal === null && !nextLabel.trim()) {
        return {
          ...prev,
          yield: null,
          fieldProvenance: withFieldProvenance(prev, 'yield'),
        };
      }

      return {
        ...prev,
        yield: {
          value: safeVal,
          unit: nextUnit,
          label: nextLabel,
          type:
            nextUnit === 'servings'
              ? 'servings'
              : nextUnit === 'g' || nextUnit === 'kg'
                ? 'weight'
                : 'volume',
        },
        fieldProvenance: withFieldProvenance(prev, 'yield'),
      };
    });
  };

  const handleGalleryUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setIsProcessingImages(true);
    setImageErrors([]);
    setStepImageError(null);
    setPhotoSavedNotice(null);
    try {
      const files = Array.from(fileList);
      const targetId = existingRecipe?.id || draftId;
      const { saved, errors } = await imageService.processAndStoreImages(
        files,
        targetId,
        formData.imageIds.length === 0 ? 'cover' : 'gallery',
        formData.imageIds.length
      );

      if (errors.length > 0) {
        setImageErrors(errors.map((e) => `${e.fileName}: ${e.reason}`));
      }

      if (saved.length > 0) {
        for (const s of saved) {
          sessionUploadedImageIdsRef.current.add(s.id);
          pendingDeleteImageIdsRef.current.delete(s.id);
        }
        setFormData((prev) => {
          const addedIds = saved.map((s) => s.id);
          const nextImageIds = [...prev.imageIds, ...addedIds];
          const nextCover = prev.coverImageId || addedIds[0];
          return {
            ...prev,
            imageIds: nextImageIds,
            coverImageId: nextCover,
          };
        });
        setGoogleImagesGuideVisible(false);
        setPhotoSavedNotice({ savedCount: saved.length, target: 'gallery' });
      }
    } catch (err) {
      setImageErrors([
        err instanceof Error && err.message
          ? err.message
          : 'Không thể lưu ảnh vào bộ nhớ thiết bị (IndexedDB).',
      ]);
      setPhotoSavedNotice(null);
    } finally {
      setIsProcessingImages(false);
    }
  };

  const handleWikimediaImageSaved = (saved: RecipeImage, setAsCover: boolean) => {
    setImageErrors([]);
    sessionUploadedImageIdsRef.current.add(saved.id);
    pendingDeleteImageIdsRef.current.delete(saved.id);
    if (saved.attribution) {
      setImageAttributionById((prev) => ({
        ...prev,
        [saved.id]: saved.attribution as ImageAttributionMetadata,
      }));
    }
    setFormData((prev) => ({
      ...prev,
      imageIds: [...prev.imageIds, saved.id],
      coverImageId: setAsCover ? saved.id : prev.coverImageId || saved.id,
    }));
  };

  const handleMoveImage = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= formData.imageIds.length) return;
    setFormData((prev) => {
      const next = [...prev.imageIds];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return { ...prev, imageIds: next };
    });
  };

  /**
   * Deferred deletion: NEVER delete Blob from IndexedDB immediately during editing,
   * so canceling an edit never leaves existingRecipe with missing image references.
   */
  const handleRemoveImage = async (imageId: string) => {
    pendingDeleteImageIdsRef.current.add(imageId);

    setFormData((prev) => {
      const nextIds = prev.imageIds.filter((id) => id !== imageId);
      const nextCover =
        prev.coverImageId === imageId ? (nextIds[0] ?? null) : prev.coverImageId;
      return {
        ...prev,
        imageIds: nextIds,
        coverImageId: nextCover,
      };
    });
  };

  const handleStepImageUpload = async (stepId: string, files: FileList | null) => {
    if (!files || files.length === 0) return;
    setIsProcessingImages(true);
    setImageErrors([]);
    setStepImageError(null);
    setPhotoSavedNotice(null);
    try {
      const targetId = existingRecipe?.id || draftId;
      const { saved, errors } = await imageService.processAndStoreImages(
        [files[0]],
        targetId,
        'step',
        formData.imageIds.length
      );
      if (errors.length > 0) {
        const msg = errors.map((e) => `${e.fileName}: ${e.reason}`).join(' ');
        setImageErrors(errors.map((e) => `${e.fileName}: ${e.reason}`));
        setStepImageError({ stepId, message: msg });
      }
      if (saved[0]) {
        const uploadedId = saved[0].id;
        sessionUploadedImageIdsRef.current.add(uploadedId);
        pendingDeleteImageIdsRef.current.delete(uploadedId);
        setFormData((prev) => ({
          ...prev,
          steps: prev.steps.map((s) =>
            s.id === stepId
              ? {
                  ...s,
                  imageId: uploadedId,
                  userEdited: true,
                  provenance:
                    s.provenance === 'user_entered' ? 'user_entered' : 'manually_corrected',
                }
              : s
          ),
          fieldProvenance: withFieldProvenance(prev, 'steps'),
        }));
        setPhotoSavedNotice({ savedCount: 1, target: stepId });
      }
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'Không thể lưu ảnh vào bộ nhớ thiết bị (IndexedDB).';
      setImageErrors([msg]);
      setStepImageError({ stepId, message: msg });
      setPhotoSavedNotice(null);
    } finally {
      setIsProcessingImages(false);
    }
  };

  const handleRemoveStepImage = async (stepId: string, imageId: string) => {
    pendingDeleteImageIdsRef.current.add(imageId);

    setFormData((prev) => ({
      ...prev,
      steps: prev.steps.map((s) => (s.id === stepId ? { ...s, imageId: null } : s)),
      fieldProvenance: withFieldProvenance(prev, 'steps'),
    }));
  };

  // Ingredient CRUD
  const handleAddGroup = () => {
    const name = newGroupName.trim();
    if (!name) return;
    const newGroup: IngredientGroup = {
      id: generateId('grp'),
      name,
      order: formData.ingredientGroups.length + 1,
    };
    setFormData((prev) => ({
      ...prev,
      ingredientGroups: [...prev.ingredientGroups, newGroup],
    }));
    setNewGroupName('');
  };

  const handleRemoveGroup = (groupId: string) => {
    setFormData((prev) => ({
      ...prev,
      ingredientGroups: prev.ingredientGroups.filter((g) => g.id !== groupId),
      ingredients: prev.ingredients.map((i) =>
        i.groupId === groupId ? { ...i, groupId: null } : i
      ),
    }));
  };

  const handleAddIngredient = (groupId: string | null = null) => {
    const newIng: Ingredient = {
      id: generateId('ing'),
      nameVi: '',
      originalName: '',
      nameCs: '',
      quantity: '',
      unit: '',
      preparationNote: '',
      groupId,
      optional: false,
      translationStatus: 'untranslated',
      provenance: 'user_entered',
      userEdited: true,
      order: formData.ingredients.length + 1,
    };
    setFormData((prev) => ({
      ...prev,
      ingredients: [...prev.ingredients, newIng],
    }));
  };

  const handleUpdateIngredient = (id: string, patch: Partial<Ingredient>) => {
    setFormData((prev) => ({
      ...prev,
      ingredients: prev.ingredients.map((ing) => {
        if (ing.id !== id) return ing;
        const nextProvenance =
          ing.provenance === 'user_entered' ? 'user_entered' : 'manually_corrected';
        const editedTranslation =
          (patch.nameVi !== undefined || patch.nameCs !== undefined) &&
          ing.translationStatus === 'ai_translated'
            ? 'user_edited'
            : ing.translationStatus;
        return {
          ...ing,
          ...patch,
          userEdited: true,
          provenance: nextProvenance,
          translationStatus: editedTranslation,
        };
      }),
      fieldProvenance: withFieldProvenance(prev, 'ingredients'),
    }));
  };

  const handleMoveIngredient = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= formData.ingredients.length) return;
    setFormData((prev) => {
      const next = [...prev.ingredients];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return {
        ...prev,
        ingredients: next,
        fieldProvenance: withFieldProvenance(prev, 'ingredients'),
      };
    });
  };

  const handleDeleteIngredient = (id: string) => {
    setFormData((prev) => ({
      ...prev,
      ingredients: prev.ingredients.filter((i) => i.id !== id),
      fieldProvenance: withFieldProvenance(prev, 'ingredients'),
    }));
  };

  // Step CRUD + Drag/Move
  const handleAddStep = () => {
    const newStep: Step = {
      id: generateId('step'),
      title: '',
      description: '',
      duration: null,
      temperature: null,
      temperatureUnit: 'C',
      imageId: null,
      note: '',
      order: formData.steps.length + 1,
      provenance: 'user_entered',
      userEdited: true,
    };
    setFormData((prev) => ({
      ...prev,
      steps: [...prev.steps, newStep],
      fieldProvenance: withFieldProvenance(prev, 'steps'),
    }));
  };

  const handleUpdateStep = (id: string, patch: Partial<Step>) => {
    setFormData((prev) => ({
      ...prev,
      steps: prev.steps.map((s) =>
        s.id === id
          ? {
              ...s,
              ...patch,
              userEdited: true,
              provenance:
                s.provenance === 'user_entered' ? 'user_entered' : 'manually_corrected',
            }
          : s
      ),
      fieldProvenance: withFieldProvenance(prev, 'steps'),
    }));
  };

  const handleMoveStep = (fromIndex: number, toIndex: number) => {
    if (
      fromIndex === toIndex ||
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= formData.steps.length ||
      toIndex >= formData.steps.length
    ) {
      return;
    }
    setFormData((prev) => {
      const next = [...prev.steps];
      const [item] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, item);
      return {
        ...prev,
        steps: next,
        fieldProvenance: withFieldProvenance(prev, 'steps'),
      };
    });
  };

  const handleDeleteStep = async (step: Step) => {
    if (step.imageId) {
      pendingDeleteImageIdsRef.current.add(step.imageId);
    }
    setFormData((prev) => ({
      ...prev,
      steps: prev.steps.filter((s) => s.id !== step.id),
      fieldProvenance: withFieldProvenance(prev, 'steps'),
    }));
  };

  const executeFinalSave = async () => {
    if (isSubmittingRef.current || isSubmitting) return;

    // Cancel pending autosave timer and bump epoch so no stale draft write races with save
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    draftEpochRef.current += 1;

    isSubmittingRef.current = true;
    setIsSubmitting(true);
    setSubmitError(null);
    setDuplicateCandidates(null);
    try {
      const savedRecipe = await recipeService.saveRecipeFromForm(formData, {
        existingRecipe,
        draftIdToDelete: draftId,
        pendingDeleteImageIds: Array.from(pendingDeleteImageIdsRef.current),
      });
      isClosedOrSavedRef.current = true;
      onDraftChanged();
      onSaved(savedRecipe);
    } catch (err) {
      setSubmitError(
        err instanceof Error
          ? err.message
          : 'Không thể lưu công thức vào IndexedDB. Vui lòng thử lại.'
      );
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current || isSubmitting) return;

    if (!validation.isValid) {
      setSubmitError(validation.blockingErrors[0]);
      return;
    }

    if (!existingRecipe && existingRecipes.length > 0) {
      const matches = findPotentialDuplicates(formData, existingRecipes);
      if (matches.length > 0) {
        setDuplicateCandidates(matches);
        return;
      }
    }

    await executeFinalSave();
  };

  const handleDiscardAndExit = async () => {
    isClosedOrSavedRef.current = true;
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    draftEpochRef.current += 1;

    if (!hasMeaningfulDraftContent(formData)) {
      await draftService
        .discardDraftSafely(draftId, Array.from(sessionUploadedImageIdsRef.current))
        .catch(() => {});
      onDraftChanged();
    }
    onCancel();
  };

  const formatSavedTime = (iso: string | null) => {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleTimeString('vi-VN', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      return '';
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6 pb-20 min-w-0">
      {/* Sticky Top Action & Draft Status Bar */}
      <div className="sticky top-[calc(3.25rem+env(safe-area-inset-top))] lg:top-0 z-20 -mx-4 sm:-mx-6 lg:-mx-8 px-4 sm:px-6 lg:px-8 py-3 bg-[#FAFAF8]/95 dark:bg-[#121413]/95 backdrop-blur-md border-b border-[#E6E4DD] dark:border-[#2A2F2C] flex flex-wrap items-center justify-between gap-3 min-w-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleDiscardAndExit}
            className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            aria-label="Quay lại"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
              {existingRecipe
                ? 'Chỉnh sửa công thức'
                : mode === 'ai_review'
                  ? 'Kiểm tra & chỉnh sửa công thức'
                  : 'Thêm công thức mới'}
            </h1>
            <div className="text-xs text-[#5C615E] dark:text-[#A4A9A5] flex items-center gap-2">
              {autosaveState === 'saving' && <span>Đang lưu bản nháp...</span>}
              {autosaveState === 'saved' && (
                <span className="inline-flex items-center gap-1 text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
                  <Check className="w-3.5 h-3.5" />
                  Đã lưu bản nháp {lastSavedAt ? `lúc ${formatSavedTime(lastSavedAt)}` : ''}
                </span>
              )}
              {autosaveState === 'error' && (
                <span className="inline-flex items-center gap-1.5 text-red-600 dark:text-red-400">
                  <AlertCircle className="w-3.5 h-3.5" />
                  Lưu nháp thất bại
                  <button
                    type="button"
                    onClick={() => void performDraftSave(formData)}
                    className="underline font-medium inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Thử lại
                  </button>
                </span>
              )}
              {autosaveState === 'idle' && (
                <span>Tự động lưu bản nháp khi bạn nhập liệu</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 max-w-full min-w-0">
          <button
            type="button"
            onClick={() => setAiModalOpen(true)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#2F5D50]/35 dark:border-[#4E9A84]/45 bg-[#2F5D50]/10 dark:bg-[#4E9A84]/15 hover:bg-[#2F5D50]/15 dark:hover:bg-[#4E9A84]/25 text-[#2F5D50] dark:text-[#7AC4AE] text-xs sm:text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Sparkles className="w-4 h-4" />
            <span>Trợ lý Gemini AI</span>
          </button>

          <button
            type="submit"
            disabled={isSubmitting}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] disabled:opacity-60 text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap"
          >
            <Save className="w-4 h-4" />
            <span>{isSubmitting ? 'Đang lưu...' : 'Lưu công thức'}</span>
          </button>
        </div>
      </div>

      {/* Validation & Error Notices */}
      {(submitError || autosaveError) && (
        <div
          role="alert"
          className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-sm text-red-700 dark:text-red-300 flex items-start gap-2.5"
        >
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-medium">Lỗi lưu dữ liệu</p>
            <p className="mt-0.5">{submitError || autosaveError}</p>
          </div>
        </div>
      )}

      {validation.warnings.length > 0 && (
        <div className="p-3.5 rounded-2xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-900/40 text-xs text-amber-900 dark:text-amber-200">
          <p className="font-medium">Lưu ý dữ liệu chưa đầy đủ (vẫn có thể lưu):</p>
          <p className="mt-0.5 text-amber-800/90 dark:text-amber-300/80">
            {validation.warnings.join(' · ')}
          </p>
        </div>
      )}

      {/* PHẦN 1 — THÔNG TIN CƠ BẢN */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
          Phần 1 — Thông tin cơ bản
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
          <div className="min-w-0">
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Danh mục chính <span className="text-red-600">*</span>
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(['food', 'beverage', 'sauce'] as MainCategory[]).map((cat) => {
                const active = formData.mainCategory === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => handleMainCategoryChange(cat)}
                    className={`min-h-[44px] min-w-0 px-2 sm:px-2.5 py-2 rounded-xl text-xs font-medium border transition-colors truncate ${
                      active
                        ? 'bg-[#2F5D50] text-white border-[#2F5D50] dark:bg-[#4E9A84] dark:text-[#121413] dark:border-[#4E9A84]'
                        : 'bg-[#FAFAF8] dark:bg-[#121413] text-[#1A1C1B] dark:text-[#F2F1EC] border-[#E6E4DD] dark:border-[#2A2F2C]'
                    }`}
                  >
                    {MAIN_CATEGORY_LABELS[cat]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="min-w-0">
            <label
              htmlFor="recipe-subcategory"
              className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
            >
              Danh mục phụ <span className="text-red-600">*</span>
            </label>
            <select
              id="recipe-subcategory"
              value={formData.subCategoryId}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  subCategoryId: e.target.value,
                  fieldProvenance: withFieldProvenance(prev, 'subCategoryId'),
                }))
              }
              className="w-full max-w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
            >
              {filteredSubCategories.map((sub) => (
                <option key={sub.id} value={sub.id}>
                  {sub.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
          <div className="min-w-0">
            <label
              htmlFor="recipe-name-vi"
              className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
            >
              Tên tiếng Việt <span className="text-red-600">*</span>
            </label>
            <input
              id="recipe-name-vi"
              type="text"
              required
              value={formData.vietnameseName}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  vietnameseName: e.target.value,
                  fieldProvenance: withFieldProvenance(prev, 'vietnameseName'),
                }))
              }
              placeholder="Ví dụ: Bún bò Huế"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div className="min-w-0">
            <label
              htmlFor="recipe-name-orig"
              className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
            >
              Tên gốc (không bắt buộc)
            </label>
            <input
              id="recipe-name-orig"
              type="text"
              value={formData.originalName}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  originalName: e.target.value,
                  fieldProvenance: withFieldProvenance(prev, 'originalName'),
                }))
              }
              placeholder="Ví dụ: Svíčková na smetaně"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="recipe-desc"
            className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
          >
            Mô tả ngắn
          </label>
          <textarea
            id="recipe-desc"
            rows={2}
            value={formData.description}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                description: e.target.value,
                fieldProvenance: withFieldProvenance(prev, 'description'),
              }))
            }
            placeholder="Hương vị, đặc điểm nổi bật hoặc dịp thưởng thức..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm text-[#1A1C1B] dark:text-[#F2F1EC] focus:outline-none focus:border-[#2F5D50]"
          />
        </div>
      </section>

      {/* PHẦN 2 — HÌNH ẢNH */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
              Phần 2 — Hình ảnh
            </h2>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
              Ảnh được lưu trực tiếp dạng Blob trong IndexedDB để xem ngoại tuyến.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => {
                void handleGalleryUpload(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <input
              ref={galleryInputRef}
              type="file"
              accept="image/*,.heic,.heif"
              multiple
              onChange={(e) => {
                void handleGalleryUpload(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => cameraInputRef.current?.click()}
              disabled={isProcessingImages}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Camera className="w-4 h-4" />
              <span>Chụp ảnh</span>
            </button>
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              disabled={isProcessingImages}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ImagePlus className="w-4 h-4" />
              <span>{isProcessingImages ? 'Đang xử lý...' : 'Chọn từ thư viện'}</span>
            </button>
            <button
              type="button"
              onClick={() => setWikimediaPickerOpen(true)}
              disabled={isProcessingImages}
              className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#2F5D50]/30 dark:border-[#4E9A84]/40 bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-[#2F5D50] dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Search className="w-4 h-4" />
              <span>Tìm ảnh minh họa</span>
            </button>
            {(() => {
              const googleKeyword =
                formData.vietnameseName.trim() || formData.originalName.trim();
              const googleUrl = buildGoogleImagesSearchUrl(googleKeyword);
              if (googleUrl) {
                return (
                  <a
                    href={googleUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => {
                      setImageErrors([]);
                      setGoogleImagesGuideVisible(true);
                    }}
                    className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-[#1A1C1B] dark:text-[#F2F1EC] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    <ExternalLink className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
                    <span>Tìm ảnh trên Google</span>
                  </a>
                );
              }
              return (
                <button
                  type="button"
                  onClick={() =>
                    setImageErrors([
                      'Vui lòng nhập Tên món ăn ở Phần 1 trước khi mở Google Images.',
                    ])
                  }
                  disabled={isProcessingImages}
                  className="min-h-[44px] px-3.5 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-[#1A1C1B] dark:text-[#F2F1EC] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ExternalLink className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
                  <span>Tìm ảnh trên Google</span>
                </button>
              );
            })()}
          </div>
        </div>

        {googleImagesGuideVisible && (
          <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#1A1C1B] dark:text-[#F2F1EC] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <p className="font-medium">
                Đã mở Google Images theo từ khóa &ldquo;
                {formData.vietnameseName.trim() || formData.originalName.trim()}
                &rdquo;
              </p>
              <p className="text-[#5C615E] dark:text-[#A4A9A5]">
                Sau khi tải ảnh về Photos trên iPhone, hãy quay lại đây và nhấn{' '}
                <strong>Chọn từ thư viện</strong> để lưu bản sao riêng vào Sổ Công Thức.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                disabled={isProcessingImages}
                className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium whitespace-nowrap"
              >
                Chọn từ Photos
              </button>
              <button
                type="button"
                onClick={() => setGoogleImagesGuideVisible(false)}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#5C615E] dark:text-[#A4A9A5]"
              >
                Ẩn
              </button>
            </div>
          </div>
        )}

        {imageErrors.length > 0 && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300 space-y-1"
          >
            {imageErrors.map((err, i) => (
              <p key={i}>{err}</p>
            ))}
          </div>
        )}

        {photoSavedNotice?.target === 'gallery' && (
          <PhotoSavedNoticeCard
            savedCount={photoSavedNotice.savedCount}
            onDismiss={() => setPhotoSavedNotice(null)}
          />
        )}

        {formData.imageIds.length === 0 ? (
          <div className="border border-dashed border-[#D5D2C8] dark:border-[#323834] rounded-xl p-6 text-center text-xs text-[#5C615E] dark:text-[#A4A9A5]">
            Chưa có ảnh nào. Bạn có thể chọn nhiều ảnh hoặc chụp trực tiếp từ điện thoại.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
            {formData.imageIds.map((imgId, idx) => {
              const isCover = formData.coverImageId === imgId;
              return (
                <div
                  key={imgId}
                  className={`rounded-xl overflow-hidden border ${
                    isCover
                      ? 'border-[#2F5D50] dark:border-[#4E9A84] ring-1 ring-[#2F5D50] dark:ring-[#4E9A84]'
                      : 'border-[#E6E4DD] dark:border-[#2A2F2C]'
                  } bg-[#FAFAF8] dark:bg-[#121413] flex flex-col`}
                >
                  <div className="relative aspect-[4/3]">
                    <RecipeImageView
                      imageId={imgId}
                      mainCategory={formData.mainCategory}
                      alt={`Ảnh ${idx + 1}`}
                      className="w-full h-full"
                    />
                    <button
                      type="button"
                      onClick={() => setFullscreenImageId(imgId)}
                      className="absolute top-1.5 right-1.5 w-8 h-8 rounded-lg bg-black/55 text-white flex items-center justify-center hover:bg-black/75"
                      aria-label="Xem ảnh toàn màn hình"
                    >
                      <Maximize2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="p-2 flex items-center justify-between gap-1">
                    <button
                      type="button"
                      onClick={() =>
                        setFormData((prev) => ({ ...prev, coverImageId: imgId }))
                      }
                      className={`min-h-[32px] px-2 py-1 rounded-lg text-[11px] font-medium inline-flex items-center gap-1 whitespace-nowrap ${
                        isCover
                          ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                          : 'text-[#5C615E] dark:text-[#A4A9A5] hover:bg-[#EAE8E1] dark:hover:bg-[#232725]'
                      }`}
                    >
                      <Star className={`w-3 h-3 ${isCover ? 'fill-current' : ''}`} />
                      <span>{isCover ? 'Ảnh bìa' : 'Đặt bìa'}</span>
                    </button>

                    <div className="flex items-center">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => handleMoveImage(idx, -1)}
                        className="w-7 h-7 flex items-center justify-center rounded text-[#5C615E] disabled:opacity-30"
                        aria-label="Chuyển ảnh sang trái"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === formData.imageIds.length - 1}
                        onClick={() => handleMoveImage(idx, 1)}
                        className="w-7 h-7 flex items-center justify-center rounded text-[#5C615E] disabled:opacity-30"
                        aria-label="Chuyển ảnh sang phải"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveImage(imgId)}
                        className="w-7 h-7 flex items-center justify-center rounded text-red-600 dark:text-red-400"
                        aria-label="Xóa ảnh"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {imageAttributionById[imgId] && (
                    <div className="px-2 pb-2 text-[10px] text-[#5C615E] dark:text-[#A4A9A5] truncate">
                      {imageAttributionById[imgId].sourceName} · {imageAttributionById[imgId].licenseName}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* PHẦN 3 — KHẨU PHẦN VÀ THỜI GIAN */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
          Phần 3 — Khẩu phần và thời gian
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 min-w-0">
          <div className="min-w-0">
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              {formData.mainCategory === 'food' ? 'Số khẩu phần / người ăn' : 'Giá trị sản lượng'}
            </label>
            <input
              type="number"
              min="0"
              step="any"
              value={formData.yield?.value ?? ''}
              onChange={(e) => handleYieldChange({ value: e.target.value })}
              placeholder={formData.mainCategory === 'food' ? 'Ví dụ: 4' : 'Ví dụ: 500'}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div className="min-w-0">
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              {formData.mainCategory === 'food' ? 'Đơn vị khẩu phần' : 'Đơn vị sản lượng'}
            </label>
            <select
              value={
                formData.yield?.unit ||
                (formData.mainCategory === 'food' ? 'servings' : 'ml')
              }
              onChange={(e) => handleYieldChange({ unit: e.target.value })}
              className="w-full max-w-full min-w-0 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            >
              {formData.mainCategory === 'food' ? (
                <>
                  <option value="servings">người ăn</option>
                  <option value="phần">phần</option>
                  <option value="chiếc">chiếc / cái</option>
                  <option value="g">g</option>
                </>
              ) : (
                <>
                  <option value="ml">ml</option>
                  <option value="l">lít</option>
                  <option value="ly">ly / cốc</option>
                  <option value="chai">chai</option>
                  <option value="hũ">hũ</option>
                  <option value="g">g</option>
                </>
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Nhãn hiển thị (tùy chỉnh)
            </label>
            <input
              type="text"
              value={formData.yield?.label ?? ''}
              onChange={(e) => handleYieldChange({ label: e.target.value })}
              placeholder={formData.mainCategory === 'food' ? '4 người ăn' : '500 ml'}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-1 min-w-0">
          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Thời gian chuẩn bị (phút)
            </label>
            <input
              type="number"
              min="0"
              value={formData.preparationTime ?? ''}
              onChange={(e) => handleTimeChange('preparationTime', e.target.value)}
              placeholder="Chưa nhập"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Thời gian nấu / pha chế (phút)
            </label>
            <input
              type="number"
              min="0"
              value={formData.cookingTime ?? ''}
              onChange={(e) => handleTimeChange('cookingTime', e.target.value)}
              placeholder="Chưa nhập"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Tổng thời gian (phút)
            </label>
            <input
              type="number"
              min="0"
              value={formData.totalTime ?? ''}
              onChange={(e) => handleTimeChange('totalTime', e.target.value)}
              placeholder="Tự tính khi đủ 2 ô"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
            />
          </div>
        </div>
      </section>

      {/* PHẦN 4 — NGUYÊN LIỆU */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
              Phần 4 — Nguyên liệu
            </h2>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
              Hỗ trợ định lượng phân số (1/2), khoảng (1–2) hoặc mô tả (Một ít, Vừa đủ).
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleAddIngredient(null)}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm nguyên liệu</span>
          </button>
        </div>

        {/* Ingredient Groups */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <input
            type="text"
            value={newGroupName}
            onChange={(e) => setNewGroupName(e.target.value)}
            placeholder="Tên nhóm mới (VD: Phần nước dùng, Phần sốt)..."
            className="w-full sm:flex-1 min-w-0 sm:min-w-[200px] min-h-[40px] px-3 py-1.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs focus:outline-none focus:border-[#2F5D50]"
          />
          <button
            type="button"
            onClick={handleAddGroup}
            className="min-h-[40px] px-3 py-1.5 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[#F3F2EE] dark:hover:bg-[#232725] whitespace-nowrap"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>Thêm nhóm</span>
          </button>
        </div>

        {formData.ingredientGroups.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {formData.ingredientGroups.map((grp) => (
              <div
                key={grp.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#F3F2EE] dark:bg-[#232725] text-xs"
              >
                <span className="font-medium">{grp.name}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveGroup(grp.id)}
                  className="text-[#5C615E] hover:text-red-600"
                  aria-label={`Xóa nhóm ${grp.name}`}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        {formData.ingredients.length === 0 ? (
          <div className="border border-dashed border-[#D5D2C8] dark:border-[#323834] rounded-xl p-5 text-center text-xs text-[#5C615E] dark:text-[#A4A9A5]">
            Chưa có nguyên liệu nào. Nhấn "Thêm nguyên liệu" để bắt đầu.
          </div>
        ) : (
          <div className="space-y-3">
            {formData.ingredients.map((ing, idx) => (
              <div
                key={ing.id}
                className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                    Nguyên liệu #{idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveIngredient(idx, -1)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-[#5C615E] disabled:opacity-30 hover:bg-[#EAE8E1] dark:hover:bg-[#232725]"
                      aria-label="Di chuyển lên"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === formData.ingredients.length - 1}
                      onClick={() => handleMoveIngredient(idx, 1)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-[#5C615E] disabled:opacity-30 hover:bg-[#EAE8E1] dark:hover:bg-[#232725]"
                      aria-label="Di chuyển xuống"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteIngredient(ing.id)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      aria-label="Xóa nguyên liệu"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 min-w-0">
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={ing.nameVi}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, { nameVi: e.target.value })
                      }
                      placeholder="Tên tiếng Việt *"
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      value={ing.quantity}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, { quantity: e.target.value })
                      }
                      placeholder="Số lượng (500, 1/2...)"
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm tabular-nums focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <input
                      type="text"
                      value={ing.unit}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, { unit: e.target.value })
                      }
                      placeholder="Đơn vị (g, ml, tép...)"
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={ing.preparationNote}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, {
                          preparationNote: e.target.value,
                        })
                      }
                      placeholder="Ghi chú sơ chế (băm nhuyễn, thái lát...)"
                      className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center min-w-0">
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={ing.originalName}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, {
                          originalName: e.target.value,
                        })
                      }
                      placeholder="Tên gốc (nếu có)"
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  <div className="sm:col-span-4">
                    <input
                      type="text"
                      value={ing.nameCs}
                      onChange={(e) =>
                        handleUpdateIngredient(ing.id, { nameCs: e.target.value })
                      }
                      placeholder="Tên tiếng Séc (VD: Česnek)"
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs focus:outline-none focus:border-[#2F5D50]"
                    />
                  </div>
                  {formData.ingredientGroups.length > 0 && (
                    <div className="sm:col-span-2">
                      <select
                        value={ing.groupId || ''}
                        onChange={(e) =>
                          handleUpdateIngredient(ing.id, {
                            groupId: e.target.value || null,
                          })
                        }
                        className="w-full max-w-full min-w-0 min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs"
                      >
                        <option value="">Không nhóm</option>
                        {formData.ingredientGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="sm:col-span-2 flex items-center">
                    <label className="inline-flex items-center gap-2 text-xs text-[#5C615E] dark:text-[#A4A9A5] cursor-pointer min-h-[38px]">
                      <input
                        type="checkbox"
                        checked={ing.optional}
                        onChange={(e) =>
                          handleUpdateIngredient(ing.id, {
                            optional: e.target.checked,
                          })
                        }
                        className="rounded border-[#D5D2C8] text-[#2F5D50]"
                      />
                      <span>Tùy chọn</span>
                    </label>
                  </div>
                </div>
                {(() => {
                  const resolvedCls = resolveIngredientClassification(ing);
                  return (
                    <div className="flex flex-wrap items-center gap-3 pt-0.5 text-xs text-[#5C615E] dark:text-[#A4A9A5] min-w-0">
                      <div className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 min-w-0 max-w-full">
                        <label
                          htmlFor={`ing-role-${ing.id}`}
                          className="text-[11px] font-medium whitespace-nowrap"
                        >
                          Vai trò:
                        </label>
                        <select
                          id={`ing-role-${ing.id}`}
                          value={ing.role || ''}
                          onChange={(e) => {
                            const val = e.target.value as IngredientRole | '';
                            if (!val) {
                              handleUpdateIngredient(ing.id, {
                                role: undefined,
                                includeInMainTotal: undefined,
                              });
                            } else {
                              handleUpdateIngredient(ing.id, {
                                role: val,
                                includeInMainTotal: val === 'main',
                              });
                            }
                          }}
                          className="max-w-full min-w-0 min-h-[38px] px-2.5 py-1 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#1A1C1B] dark:text-[#F2F1EC]"
                        >
                          <option value="">
                            Tự động ({INGREDIENT_ROLE_LABELS[resolvedCls.role]})
                          </option>
                          <option value="main">Nguyên liệu chính</option>
                          <option value="secondary">Nguyên liệu phụ</option>
                          <option value="seasoning">Gia vị</option>
                          <option value="liquid">Chất lỏng &amp; hỗ trợ</option>
                        </select>
                      </div>

                      <label className="inline-flex items-center gap-1.5 cursor-pointer min-h-[34px]">
                        <input
                          type="checkbox"
                          checked={resolvedCls.includeInMainTotal}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            handleUpdateIngredient(ing.id, {
                              role: ing.role || (checked ? 'main' : resolvedCls.role),
                              includeInMainTotal: checked,
                            });
                          }}
                          className="rounded border-[#D5D2C8] text-[#2F5D50]"
                        />
                        <span className="text-xs">Tính vào tổng chính</span>
                      </label>
                    </div>
                  );
                })()}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* PHẦN 5 — CÁC BƯỚC THỰC HIỆN */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
              Phần 5 — Các bước thực hiện
            </h2>
            <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
              Kéo thả hoặc dùng nút mũi tên để đổi thứ tự. Số bước tự cập nhật theo thứ tự.
            </p>
          </div>
          <button
            type="button"
            onClick={handleAddStep}
            className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] text-xs font-medium inline-flex items-center gap-1.5 self-start sm:self-auto whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm bước</span>
          </button>
        </div>

        {formData.steps.length === 0 ? (
          <div className="border border-dashed border-[#D5D2C8] dark:border-[#323834] rounded-xl p-5 text-center text-xs text-[#5C615E] dark:text-[#A4A9A5]">
            Chưa có bước thực hiện nào.
          </div>
        ) : (
          <div className="space-y-3">
            {formData.steps.map((step, idx) => (
              <div
                key={step.id}
                draggable
                onDragStart={() => setDraggedStepIndex(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (draggedStepIndex !== null) {
                    handleMoveStep(draggedStepIndex, idx);
                    setDraggedStepIndex(null);
                  }
                }}
                onDragEnd={() => setDraggedStepIndex(null)}
                className={`p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border transition-colors space-y-3 ${
                  draggedStepIndex === idx
                    ? 'border-[#2F5D50] opacity-70'
                    : 'border-[#E6E4DD] dark:border-[#2A2F2C]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#2F5D50] dark:text-[#7AC4AE] tabular-nums">
                    Bước {idx + 1}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveStep(idx, idx - 1)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-[#5C615E] disabled:opacity-30 hover:bg-[#EAE8E1] dark:hover:bg-[#232725]"
                      aria-label="Chuyển bước lên"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === formData.steps.length - 1}
                      onClick={() => handleMoveStep(idx, idx + 1)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-[#5C615E] disabled:opacity-30 hover:bg-[#EAE8E1] dark:hover:bg-[#232725]"
                      aria-label="Chuyển bước xuống"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteStep(step)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                      aria-label="Xóa bước"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <input
                  type="text"
                  value={step.title}
                  onChange={(e) =>
                    handleUpdateStep(step.id, { title: e.target.value })
                  }
                  placeholder="Tiêu đề bước (không bắt buộc, VD: Sơ chế nguyên liệu)"
                  className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-medium focus:outline-none focus:border-[#2F5D50]"
                />

                <textarea
                  rows={2}
                  value={step.description}
                  onChange={(e) =>
                    handleUpdateStep(step.id, { description: e.target.value })
                  }
                  placeholder="Mô tả chi tiết thao tác..."
                  className="w-full px-3 py-2 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
                />

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 min-w-0">
                  <input
                    type="number"
                    min="0"
                    value={step.duration ?? ''}
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      const parsed = v === '' ? null : Number.parseInt(v, 10);
                      handleUpdateStep(step.id, {
                        duration:
                          parsed === null || Number.isNaN(parsed)
                            ? null
                            : Math.max(0, parsed),
                      });
                    }}
                    placeholder="Thời gian (phút)"
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs tabular-nums focus:outline-none focus:border-[#2F5D50]"
                  />

                  <div className="flex gap-1.5 min-w-0">
                    <input
                      type="number"
                      value={step.temperature ?? ''}
                      onChange={(e) => {
                        const v = e.target.value.trim();
                        const parsed = v === '' ? null : Number.parseFloat(v);
                        handleUpdateStep(step.id, {
                          temperature:
                            parsed === null || Number.isNaN(parsed) ? null : parsed,
                        });
                      }}
                      placeholder="Nhiệt độ"
                      className="flex-1 min-w-0 min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs tabular-nums focus:outline-none focus:border-[#2F5D50]"
                    />
                    <select
                      value={step.temperatureUnit}
                      onChange={(e) =>
                        handleUpdateStep(step.id, {
                          temperatureUnit: e.target.value as 'C' | 'F',
                        })
                      }
                      className="min-h-[40px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs shrink-0"
                    >
                      <option value="C">°C</option>
                      <option value="F">°F</option>
                    </select>
                  </div>

                  <input
                    type="text"
                    value={step.note}
                    onChange={(e) =>
                      handleUpdateStep(step.id, { note: e.target.value })
                    }
                    placeholder="Ghi chú riêng cho bước"
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs focus:outline-none focus:border-[#2F5D50]"
                  />
                </div>

                {/* Per-step illustration image */}
                <div className="flex items-center gap-3 pt-1">
                  {step.imageId ? (
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setFullscreenImageId(step.imageId)}
                        className="w-16 h-12 rounded-lg overflow-hidden border border-[#E6E4DD] dark:border-[#2A2F2C]"
                      >
                        <RecipeImageView
                          imageId={step.imageId}
                          mainCategory={formData.mainCategory}
                          alt={`Ảnh minh họa bước ${idx + 1}`}
                          className="w-full h-full"
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          step.imageId &&
                          void handleRemoveStepImage(step.id, step.imageId)
                        }
                        className="text-xs text-red-600 dark:text-red-400 hover:underline"
                      >
                        Xóa ảnh bước
                      </button>
                    </div>
                  ) : (
                    <label className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs text-[#5C615E] dark:text-[#A4A9A5] inline-flex items-center gap-1.5 cursor-pointer hover:bg-[#F3F2EE] dark:hover:bg-[#232725]">
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>Ảnh minh họa bước</span>
                      <input
                        type="file"
                        accept="image/*,.heic,.heif"
                        onChange={(e) => {
                          void handleStepImageUpload(step.id, e.target.files);
                          e.target.value = '';
                        }}
                        className="hidden"
                      />
                    </label>
                  )}
                </div>

                {stepImageError?.stepId === step.id && (
                  <div
                    role="alert"
                    className="p-2.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-700 dark:text-red-300"
                  >
                    {stepImageError.message}
                  </div>
                )}

                {photoSavedNotice?.target === step.id && (
                  <PhotoSavedNoticeCard
                    savedCount={photoSavedNotice.savedCount}
                    onDismiss={() => setPhotoSavedNotice(null)}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* PHẦN 6 — MẸO VÀ GHI CHÚ */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
          Phần 6 — Mẹo và ghi chú
        </h2>

        <div>
          <label
            htmlFor="recipe-tips"
            className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
          >
            Mẹo nấu ăn (Tips)
          </label>
          <textarea
            id="recipe-tips"
            rows={2}
            value={formData.tips}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                tips: e.target.value,
                fieldProvenance: withFieldProvenance(prev, 'tips'),
              }))
            }
            placeholder="Mẹo nhỏ giúp món ăn ngon hơn..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
          />
        </div>

        <div>
          <label
            htmlFor="recipe-cooking-notes"
            className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
          >
            Ghi chú chế biến (Cooking Notes)
          </label>
          <textarea
            id="recipe-cooking-notes"
            rows={2}
            value={formData.cookingNotes}
            onChange={(e) =>
              setFormData((prev) => ({
                ...prev,
                cookingNotes: e.target.value,
                fieldProvenance: withFieldProvenance(prev, 'cookingNotes'),
              }))
            }
            placeholder="Lưu ý về nhiệt độ, thời gian bảo quản, biến tấu..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
          />
        </div>

        <div>
          <label
            htmlFor="recipe-personal-notes"
            className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5"
          >
            Ghi chú cá nhân (Personal Notes — chỉ lưu cục bộ, không gửi lên AI)
          </label>
          <textarea
            id="recipe-personal-notes"
            rows={2}
            value={formData.personalNotes}
            onChange={(e) =>
              setFormData((prev) => ({ ...prev, personalNotes: e.target.value }))
            }
            placeholder="Ghi chú riêng cho khẩu vị gia đình, lần thử nghiệm..."
            className="w-full px-3.5 py-2.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
          />
        </div>
      </section>

      {/* PHẦN 7 — NGUỒN CÔNG THỨC */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-6 space-y-4">
        <h2 className="text-lg font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
          Phần 7 — Nguồn công thức
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 min-w-0">
          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              URL nguồn (nếu có)
            </label>
            <input
              type="url"
              value={formData.source.sourceUrl}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  source: { ...prev.source, sourceUrl: e.target.value },
                  fieldProvenance: withFieldProvenance(prev, 'source'),
                }))
              }
              placeholder="https://..."
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Tác giả / Nguồn xuất bản
            </label>
            <input
              type="text"
              value={formData.source.originalAuthor}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  source: { ...prev.source, originalAuthor: e.target.value },
                  fieldProvenance: withFieldProvenance(prev, 'source'),
                }))
              }
              placeholder="Tên tác giả, sách hoặc trang web"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Tiêu đề gốc
            </label>
            <input
              type="text"
              value={formData.source.originalTitle}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  source: { ...prev.source, originalTitle: e.target.value },
                  fieldProvenance: withFieldProvenance(prev, 'source'),
                }))
              }
              placeholder="Tiêu đề bài viết gốc"
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5] mb-1.5">
              Ngôn ngữ nguồn
            </label>
            <input
              type="text"
              value={formData.source.sourceLanguage}
              onChange={(e) =>
                setFormData((prev) => ({
                  ...prev,
                  source: { ...prev.source, sourceLanguage: e.target.value },
                  fieldProvenance: withFieldProvenance(prev, 'source'),
                }))
              }
              placeholder="vi, cs, en..."
              className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
          <span className="min-w-0 break-words">
            Nguồn dữ liệu: {formData.provenance} · Trạng thái kiểm tra: {formData.reviewStatus}
            {formData.source.importDate
              ? ` · Nhập lúc ${new Date(formData.source.importDate).toLocaleDateString('vi-VN')}`
              : ''}
          </span>
          {formData.reviewStatus === 'pending_review' && (
            <button
              type="button"
              onClick={() =>
                setFormData((prev) => ({ ...prev, reviewStatus: 'reviewed' }))
              }
              className="min-h-[32px] px-3 py-1 rounded-lg bg-[#2F5D50]/10 text-[#2F5D50] dark:bg-[#4E9A84]/15 dark:text-[#7AC4AE] font-medium"
            >
              Xác nhận đã kiểm tra (Reviewed)
            </button>
          )}
        </div>
      </section>

      {/* Bottom Save & Cancel Action Bar (ergonomic on mobile after long form edits) */}
      <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
        <button
          type="button"
          onClick={handleDiscardAndExit}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-sm font-medium"
        >
          Hủy
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="min-h-[44px] px-5 py-2 rounded-xl bg-[#2F5D50] hover:bg-[#264C41] dark:bg-[#4E9A84] dark:hover:bg-[#418471] disabled:opacity-60 text-white dark:text-[#121413] text-sm font-medium inline-flex items-center gap-2"
        >
          <Save className="w-4 h-4" />
          <span>{isSubmitting ? 'Đang lưu...' : 'Lưu công thức'}</span>
        </button>
      </div>

      {/* Duplicate Warning Confirmation Modal */}
      {duplicateCandidates && duplicateCandidates.length > 0 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="duplicate-dialog-title"
        >
          <div className="w-full max-w-lg max-h-[90dvh] overflow-y-auto overscroll-contain bg-white dark:bg-[#1A1D1B] rounded-2xl border border-[#E6E4DD] dark:border-[#2A2F2C] p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
              <div className="min-w-0">
                <h3
                  id="duplicate-dialog-title"
                  className="text-base font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]"
                >
                  Phát hiện công thức có thể trùng lặp
                </h3>
                <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1">
                  Hệ thống tìm thấy công thức tương tự đã lưu. Hệ thống không tự động ghi đè; hãy chọn cách xử lý:
                </p>
              </div>
            </div>

            <div className="max-h-52 overflow-y-auto overscroll-contain space-y-2">
              {duplicateCandidates.map((cand) => (
                <div
                  key={cand.recipe.id}
                  className="p-3 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] flex flex-wrap items-center justify-between gap-2 min-w-0"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#1A1C1B] dark:text-[#F2F1EC] truncate">
                      {cand.recipe.vietnameseName}
                      {cand.recipe.status === 'trashed' ? ' (Trong thùng rác)' : ''}
                    </p>
                    <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5]">
                      Trùng theo:{' '}
                      {cand.reasons
                        .map((r) =>
                          r === 'source_url'
                            ? 'URL nguồn'
                            : r === 'vietnamese_name'
                              ? 'Tên tiếng Việt'
                              : 'Tên gốc'
                        )
                        .join(', ')}
                    </p>
                  </div>
                  {onOpenExistingRecipe && (
                    <button
                      type="button"
                      onClick={() => {
                        setDuplicateCandidates(null);
                        onOpenExistingRecipe(cand.recipe);
                      }}
                      className="min-h-[34px] px-3 py-1 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium shrink-0"
                    >
                      Xem công thức đã có
                    </button>
                  )}
                </div>
              ))}
            </div>

            <div className="flex flex-wrap justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDuplicateCandidates(null)}
                className="min-h-[42px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs sm:text-sm font-medium"
              >
                Quay lại chỉnh sửa
              </button>
              <button
                type="button"
                onClick={() => void executeFinalSave()}
                disabled={isSubmitting}
                className="min-h-[42px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs sm:text-sm font-medium"
              >
                Lưu thành công thức mới
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Fullscreen Image Lightbox */}
      {fullscreenImageId && (
        <div
          className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
          onClick={() => setFullscreenImageId(null)}
          role="dialog"
          aria-modal="true"
        >
          <button
            type="button"
            onClick={() => setFullscreenImageId(null)}
            className="absolute top-4 right-4 w-11 h-11 rounded-full bg-white/15 text-white flex items-center justify-center hover:bg-white/25"
            aria-label="Đóng ảnh toàn màn hình"
          >
            <X className="w-5 h-5" />
          </button>
          <div
            className="max-w-4xl max-h-[85dvh] w-full h-full flex items-center justify-center"
            onClick={(e) => e.stopPropagation()}
          >
            <RecipeImageView
              imageId={fullscreenImageId}
              mainCategory={formData.mainCategory}
              alt="Xem ảnh toàn màn hình"
              className="max-w-full max-h-[85dvh] w-auto h-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}
      <AiAssistantModal
        open={aiModalOpen}
        isOffline={isOffline}
        formData={formData}
        categories={categories}
        onClose={() => setAiModalOpen(false)}
        onApplyToForm={(updated) => setFormData(updated)}
      />
      <WikimediaImagePickerModal
        open={wikimediaPickerOpen}
        initialQuery={formData.vietnameseName}
        alternateQuery={formData.originalName}
        hasExistingImages={formData.imageIds.length > 0}
        hasExistingCover={Boolean(formData.coverImageId)}
        isOffline={isOffline}
        recipeOrDraftId={existingRecipe?.id || draftId}
        currentImageCount={formData.imageIds.length}
        onClose={() => setWikimediaPickerOpen(false)}
        onImageSaved={handleWikimediaImageSaved}
      />
    </form>
  );
}
