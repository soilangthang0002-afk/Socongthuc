import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { HomeView } from './components/home/HomeView';
import { ImportRecipeModal } from './components/import/ImportRecipeModal';
import { AppShell } from './components/layout/AppShell';
import { RecipeLibraryView } from './components/library/RecipeLibraryView';
import { RecipeDetailView } from './components/recipe/RecipeDetailView';
import { RecipeForm } from './components/recipe/RecipeForm';
import { SettingsView } from './components/settings/SettingsView';
import { ShoppingListView } from './components/shopping/ShoppingListView';
import { categoryRepository } from './repositories/categoryRepository';
import { draftRepository } from './repositories/draftRepository';
import { recipeRepository } from './repositories/recipeRepository';
import { settingsRepository } from './repositories/settingsRepository';
import { shoppingListRepository } from './repositories/shoppingListRepository';
import { draftService, isValidDraft } from './services/draftService';
import { recipeService } from './services/recipeService';
import { IngredientClassificationOverride } from './services/scaling/ingredientScalingService';
import {
  ScaledIngredientResult,
} from './services/scaling/recipeScalingService';
import {
  buildMergedShoppingItem,
  buildShoppingItemsFromRecipes,
  classifyShoppingCategory,
  MergeSuggestionGroup,
  RecipeSelectionForShopping,
  restoreUnmergedItems,
} from './services/shopping/shoppingListService';
import {
  AppSettings,
  Draft,
  DraftFormType,
  MainCategory,
  NavTab,
  Recipe,
  RecipeFormData,
  SCHEMA_VERSION,
  ShoppingList,
  ShoppingListItem,
  SortOption,
  SubCategory,
  ThemeMode,
  ViewMode,
} from './types/recipe';
import { generateId } from './utils/id';

type ActiveScreen =
  | { type: 'tab' }
  | { type: 'detail'; recipeId: string }
  | {
      type: 'form';
      mode: DraftFormType;
      existingRecipe: Recipe | null;
      initialDraft: Draft | null;
      prefillData: Partial<RecipeFormData> | null;
      draftIdOverride?: string | null;
    };

function applyThemeToDocument(theme: ThemeMode) {
  if (typeof document === 'undefined') return;
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const shouldDark = theme === 'dark' || (theme === 'system' && prefersDark);
  document.documentElement.classList.toggle('dark', shouldDark);
}

export default function App() {
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState<string | null>(null);

  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [categories, setCategories] = useState<SubCategory[]>([]);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [shoppingLists, setShoppingLists] = useState<ShoppingList[]>([]);
  const [activeShoppingListId, setActiveShoppingListId] = useState<string | null>(null);
  const [shoppingItems, setShoppingItems] = useState<ShoppingListItem[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    id: 'app_settings',
    schemaVersion: SCHEMA_VERSION,
    theme: 'system',
    defaultYieldUnit: 'servings',
    defaultYieldValue: 4,
    kitchenUnitSystem: 'metric',
    sampleDataInitialized: false,
  });

  const [activeTab, setActiveTab] = useState<NavTab>('home');
  const [screen, setScreen] = useState<ActiveScreen>({ type: 'tab' });
  const [isOffline, setIsOffline] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  // Library / Favorites filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedMainCategory, setSelectedMainCategory] = useState<MainCategory | 'all'>('all');
  const [selectedSubCategoryId, setSelectedSubCategoryId] = useState<string | 'all'>('all');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');

  // Import modal
  const [importModalState, setImportModalState] = useState<{
    open: boolean;
    mode: 'url' | 'text';
  }>({ open: false, mode: 'url' });
  const [actionError, setActionError] = useState<string | null>(null);

  const reloadDrafts = useCallback(async () => {
    const list = await draftRepository.getAll();
    setDrafts(list);
  }, []);

  const reloadCoreData = useCallback(async () => {
    const [loadedRecipes, loadedCats, loadedDrafts] = await Promise.all([
      recipeRepository.getAll(),
      categoryRepository.getAll(),
      draftRepository.getAll(),
    ]);
    setRecipes(loadedRecipes);
    setCategories(loadedCats);
    setDrafts(loadedDrafts);
  }, []);

  const loadShoppingItemsForList = useCallback(async (listId: string | null) => {
    if (!listId) {
      setShoppingItems([]);
      return;
    }
    const listItems = await shoppingListRepository.getItemsByListId(listId);
    setShoppingItems(listItems);
  }, []);

  const initializeApp = useCallback(async () => {
    setLoading(true);
    setBootError(null);
    try {
      const [{ recipes: loadedRecipes, categories: loadedCats }, loadedDrafts, loadedSettings, loadedLists] =
        await Promise.all([
          recipeService.bootstrapAppData(),
          draftRepository.getAll(),
          settingsRepository.get(),
          shoppingListRepository.getAllLists(),
        ]);

      setRecipes(loadedRecipes);
      setCategories(loadedCats);
      setDrafts(loadedDrafts);
      setSettings(loadedSettings);
      applyThemeToDocument(loadedSettings.theme);

      setShoppingLists(loadedLists);
      const firstListId = loadedLists[0]?.id ?? null;
      setActiveShoppingListId(firstListId);
      if (firstListId) {
        const items = await shoppingListRepository.getItemsByListId(firstListId);
        setShoppingItems(items);
      } else {
        setShoppingItems([]);
      }
    } catch (err) {
      setBootError(
        err instanceof Error
          ? err.message
          : 'Không thể khởi tạo cơ sở dữ liệu cục bộ IndexedDB.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void initializeApp();
  }, [initializeApp]);

  // Listen to online/offline events
  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Sync system theme change when theme === 'system'
  useEffect(() => {
    applyThemeToDocument(settings.theme);
    if (settings.theme !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => applyThemeToDocument('system');
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [settings.theme]);

  const handleSelectTab = (tab: NavTab) => {
    setActiveTab(tab);
    setScreen({ type: 'tab' });
  };

  const handleCreateRecipe = (
    prefill?: Partial<RecipeFormData>,
    draftIdOverride?: string
  ) => {
    setScreen({
      type: 'form',
      mode: prefill ? 'ai_review' : 'create',
      existingRecipe: null,
      initialDraft: null,
      prefillData: prefill || null,
      draftIdOverride: draftIdOverride || null,
    });
  };

  const handleOpenRecipe = (recipe: Recipe) => {
    setScreen({ type: 'detail', recipeId: recipe.id });
  };

  const handleEditRecipe = async (recipe: Recipe) => {
    const existingDraft = await draftRepository.getByRecipeId(recipe.id);
    setScreen({
      type: 'form',
      mode: 'edit',
      existingRecipe: recipe,
      initialDraft: isValidDraft(existingDraft) ? existingDraft : null,
      prefillData: null,
    });
  };

  const handleResumeDraft = async (draft: Draft) => {
    if (!isValidDraft(draft)) return;
    const existingRecipe = draft.recipeId
      ? recipes.find((r) => r.id === draft.recipeId) || null
      : null;
    setScreen({
      type: 'form',
      mode: draft.formType,
      existingRecipe,
      initialDraft: draft,
      prefillData: null,
    });
  };

  const handleDiscardDraft = async (draftId: string) => {
    const targetDraft = drafts.find((d) => d.id === draftId);
    const candidateImageIds = targetDraft?.data
      ? Array.from(
          new Set([
            ...(targetDraft.data.coverImageId ? [targetDraft.data.coverImageId] : []),
            ...(targetDraft.data.imageIds || []),
            ...(targetDraft.data.steps || [])
              .map((s) => s.imageId)
              .filter((id): id is string => Boolean(id)),
          ])
        )
      : [];
    await draftService.discardDraftSafely(draftId, candidateImageIds);
    await reloadDrafts();
  };

  const handleRecipeSaved = (saved: Recipe) => {
    setActionError(null);
    setRecipes((prev) => {
      const exists = prev.some((r) => r.id === saved.id);
      if (exists) {
        return prev.map((r) => (r.id === saved.id ? saved : r));
      }
      return [saved, ...prev];
    });
    setScreen({ type: 'detail', recipeId: saved.id });
  };

  const handleDuplicateRecipe = async (recipe: Recipe) => {
    setActionError(null);
    try {
      const duplicated = await recipeService.duplicateRecipe(recipe.id);
      setRecipes((prev) => [duplicated, ...prev]);
      setScreen({ type: 'detail', recipeId: duplicated.id });
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Không thể nhân bản công thức vào lúc này.'
      );
    }
  };

  const handleSaveScaledRecipeCopy = async (
    sourceRecipe: Recipe,
    options: {
      newVietnameseName: string;
      adjustedYieldValue?: number | null;
      adjustedYieldLabel?: string | null;
      ingredientOverrides: Array<{
        sourceIngredientId: string;
        quantity: string;
        unit: string;
      }>;
      classificationOverrides?: Record<string, IngredientClassificationOverride>;
    }
  ) => {
    setActionError(null);
    const created = await recipeService.saveScaledCopyFromRecipe(
      sourceRecipe.id,
      options
    );
    setRecipes((prev) => [created, ...prev]);
    setScreen({ type: 'detail', recipeId: created.id });
  };

  const handleUpdateIngredientClassifications = async (
    recipe: Recipe,
    updates: Record<string, IngredientClassificationOverride>
  ) => {
    setActionError(null);
    try {
      const updated = await recipeService.updateIngredientClassifications(
        recipe.id,
        updates
      );
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      setActionError(
        err instanceof Error
          ? err.message
          : 'Không thể lưu phân loại nguyên liệu.'
      );
      throw err;
    }
  };

  const handleToggleFavorite = async (recipe: Recipe) => {
    const updated = await recipeRepository.toggleFavorite(recipe.id);
    if (updated) {
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
  };

  const handleSoftDelete = async (recipe: Recipe) => {
    const updated = await recipeRepository.softDelete(recipe.id);
    if (updated) {
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
      if (screen.type === 'detail' && screen.recipeId === recipe.id) {
        setScreen({ type: 'tab' });
      }
    }
  };

  const handleRestoreRecipe = async (recipe: Recipe) => {
    const updated = await recipeRepository.restore(recipe.id);
    if (updated) {
      setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    }
  };

  const handlePermanentDelete = async (recipeId: string) => {
    await recipeRepository.permanentDelete(recipeId);
    setRecipes((prev) => prev.filter((r) => r.id !== recipeId));
    await reloadDrafts();
  };

  // Shopping List handlers
  const ensureDefaultShoppingList = async (): Promise<ShoppingList> => {
    if (activeShoppingListId) {
      const found = shoppingLists.find((l) => l.id === activeShoppingListId);
      if (found) return found;
    }
    if (shoppingLists.length > 0) return shoppingLists[0];

    const now = new Date().toISOString();
    const created: ShoppingList = {
      id: generateId('slist'),
      name: 'Danh sách mua sắm',
      createdAt: now,
      updatedAt: now,
    };
    await shoppingListRepository.saveList(created);
    setShoppingLists([created]);
    setActiveShoppingListId(created.id);
    return created;
  };

  const handleAddRecipeToShoppingList = async (
    recipe: Recipe,
    factor: number,
    scaledIngredients?: Record<string, ScaledIngredientResult>,
    isScaled = false
  ) => {
    const list = await ensureDefaultShoppingList();
    const existingItems = await shoppingListRepository.getItemsByListId(list.id);
    const maxOrder = existingItems.reduce((m, it) => Math.max(m, it.order), 0);

    const newItems = buildShoppingItemsFromRecipes(
      [
        {
          recipe,
          useScaled: isScaled,
          scaleFactor: factor,
          scaledIngredientsById: scaledIngredients,
        },
      ],
      list.id,
      maxOrder
    );

    await shoppingListRepository.saveItems(newItems);
    if (activeShoppingListId === list.id || !activeShoppingListId) {
      setShoppingItems([...existingItems, ...newItems]);
    }
  };

  const handleAddFromRecipesToShoppingList = async (
    listId: string,
    selections: RecipeSelectionForShopping[]
  ) => {
    const existingItems = await shoppingListRepository.getItemsByListId(listId);
    const maxOrder = existingItems.reduce((m, it) => Math.max(m, it.order), 0);
    const newItems = buildShoppingItemsFromRecipes(selections, listId, maxOrder);
    await shoppingListRepository.saveItems(newItems);
    if (activeShoppingListId === listId) {
      setShoppingItems([...existingItems, ...newItems]);
    }
  };

  const handleCreateShoppingList = async (name: string) => {
    const now = new Date().toISOString();
    const created: ShoppingList = {
      id: generateId('slist'),
      name,
      createdAt: now,
      updatedAt: now,
    };
    await shoppingListRepository.saveList(created);
    setShoppingLists((prev) => [created, ...prev]);
    setActiveShoppingListId(created.id);
    setShoppingItems([]);
  };

  const handleRenameShoppingList = async (listId: string, name: string) => {
    const target = shoppingLists.find((l) => l.id === listId);
    if (!target) return;
    const updated: ShoppingList = {
      ...target,
      name,
      updatedAt: new Date().toISOString(),
    };
    await shoppingListRepository.saveList(updated);
    setShoppingLists((prev) => prev.map((l) => (l.id === listId ? updated : l)));
  };

  const handleDeleteShoppingList = async (listId: string) => {
    await shoppingListRepository.deleteList(listId);
    const remaining = shoppingLists.filter((l) => l.id !== listId);
    setShoppingLists(remaining);
    const nextId = remaining[0]?.id ?? null;
    setActiveShoppingListId(nextId);
    await loadShoppingItemsForList(nextId);
  };

  const handleAddShoppingItem = async (
    listId: string,
    payload: { name: string; quantity: string; unit: string; note?: string }
  ) => {
    const now = new Date().toISOString();
    const maxOrder = shoppingItems.reduce((m, it) => Math.max(m, it.order), 0);
    const newItem: ShoppingListItem = {
      id: generateId('sitem'),
      listId,
      name: payload.name,
      quantity: payload.quantity,
      unit: payload.unit,
      note: payload.note,
      checked: false,
      recipeId: null,
      ingredientId: null,
      sourceRecipeName: null,
      categoryGroup: classifyShoppingCategory(payload.name),
      order: maxOrder + 1,
      createdAt: now,
      updatedAt: now,
    };
    await shoppingListRepository.saveItem(newItem);
    setShoppingItems((prev) => [...prev, newItem]);
  };

  const handleUpdateShoppingItem = async (updatedItem: ShoppingListItem) => {
    await shoppingListRepository.saveItem(updatedItem);
    setShoppingItems((prev) => prev.map((i) => (i.id === updatedItem.id ? updatedItem : i)));
  };

  const handleToggleShoppingItem = async (item: ShoppingListItem) => {
    const updated: ShoppingListItem = {
      ...item,
      checked: !item.checked,
      updatedAt: new Date().toISOString(),
    };
    await shoppingListRepository.saveItem(updated);
    setShoppingItems((prev) => prev.map((i) => (i.id === item.id ? updated : i)));
  };

  const handleDeleteShoppingItem = async (itemId: string) => {
    await shoppingListRepository.deleteItem(itemId);
    setShoppingItems((prev) => prev.filter((i) => i.id !== itemId));
  };

  const handleClearCheckedShoppingItems = async (listId: string) => {
    await shoppingListRepository.clearCheckedItems(listId);
    setShoppingItems((prev) => prev.filter((i) => !i.checked));
  };

  const handleMergeShoppingSuggestion = async (
    listId: string,
    suggestion: MergeSuggestionGroup
  ) => {
    const { mergedItem, removedItemIds } = buildMergedShoppingItem(suggestion, listId);
    await shoppingListRepository.replaceItemsAtomic(removedItemIds, [mergedItem]);
    const refreshed = await shoppingListRepository.getItemsByListId(listId);
    setShoppingItems(refreshed);
  };

  const handleUnmergeShoppingItem = async (listId: string, mergedItem: ShoppingListItem) => {
    const restored = restoreUnmergedItems(mergedItem, listId);
    if (restored.length === 0) return;
    await shoppingListRepository.replaceItemsAtomic([mergedItem.id], restored);
    const refreshed = await shoppingListRepository.getItemsByListId(listId);
    setShoppingItems(refreshed);
  };

  // Settings & Category handlers
  const handleUpdateTheme = async (theme: ThemeMode) => {
    const next = { ...settings, theme };
    setSettings(next);
    applyThemeToDocument(theme);
    await settingsRepository.save(next);
  };

  const handleUpdateGeneralSettings = async (patch: Partial<AppSettings>) => {
    const next: AppSettings = { ...settings, ...patch };
    setSettings(next);
    await settingsRepository.save(next);
  };

  const handleFullRestoreCompleted = async () => {
    const [loadedRecipes, loadedCats, loadedDrafts, loadedSettings, loadedLists] =
      await Promise.all([
        recipeRepository.getAll(),
        categoryRepository.getAll(),
        draftRepository.getAll(),
        settingsRepository.get(),
        shoppingListRepository.getAllLists(),
      ]);

    setRecipes(loadedRecipes);
    setCategories(loadedCats);
    setDrafts(loadedDrafts);
    setSettings(loadedSettings);
    applyThemeToDocument(loadedSettings.theme);

    setShoppingLists(loadedLists);
    const nextListId = loadedLists[0]?.id ?? null;
    setActiveShoppingListId(nextListId);
    await loadShoppingItemsForList(nextListId);
  };

  const handleAddSubCategory = async (mainCategory: MainCategory, name: string) => {
    const sameMain = categories.filter((c) => c.mainCategory === mainCategory);
    const created: SubCategory = {
      id: generateId(`sub_${mainCategory}`),
      mainCategory,
      name,
      order: sameMain.length + 1,
      isDefault: false,
      isHidden: false,
    };
    await categoryRepository.save(created);
    setCategories((prev) => [...prev, created]);
  };

  const handleRenameSubCategory = async (id: string, name: string) => {
    const target = categories.find((c) => c.id === id);
    if (!target) return;
    const updated = { ...target, name };
    await categoryRepository.save(updated);
    setCategories((prev) => prev.map((c) => (c.id === id ? updated : c)));
  };

  const handleDeleteSubCategory = async (id: string) => {
    await categoryRepository.delete(id);
    setCategories((prev) => prev.filter((c) => c.id !== id));
  };

  const handleDeleteSampleRecipes = async () => {
    await recipeRepository.deleteSampleRecipes();
    setRecipes((prev) => prev.filter((r) => !r.isSample));
    await reloadDrafts();
  };

  const handleClearAllData = async () => {
    await settingsRepository.clearAllLocalData();
    const updatedSettings: AppSettings = { ...settings, sampleDataInitialized: true };
    await settingsRepository.save(updatedSettings);
    setSettings(updatedSettings);
    setRecipes([]);
    setDrafts([]);
    setShoppingLists([]);
    setShoppingItems([]);
    setActiveShoppingListId(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFAF8] dark:bg-[#121413]">
        <div className="text-center space-y-2">
          <p className="font-display text-2xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
            Sổ Công Thức
          </p>
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
            Đang mở dữ liệu cục bộ IndexedDB...
          </p>
        </div>
      </div>
    );
  }

  if (bootError) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#FAFAF8] dark:bg-[#121413] p-4">
        <div className="max-w-md w-full bg-white dark:bg-[#1A1D1B] border border-red-200 dark:border-red-900/50 rounded-2xl p-6 space-y-3">
          <div className="flex items-center gap-2 text-red-600 dark:text-red-400">
            <AlertCircle className="w-5 h-5" />
            <h1 className="text-base font-semibold">Không thể khởi tạo cơ sở dữ liệu</h1>
          </div>
          <p className="text-sm text-[#5C615E] dark:text-[#A4A9A5]">{bootError}</p>
          <button
            type="button"
            onClick={() => void initializeApp()}
            className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2F5D50] text-white text-sm font-medium"
          >
            Thử lại
          </button>
        </div>
      </div>
    );
  }

  const favoriteCount = recipes.filter((r) => r.status === 'active' && r.favorite).length;
  const shoppingUncheckedCount = shoppingItems.filter((i) => !i.checked).length;

  const detailRecipe =
    screen.type === 'detail'
      ? recipes.find((r) => r.id === screen.recipeId) || null
      : null;

  return (
    <AppShell
      activeTab={activeTab}
      onSelectTab={handleSelectTab}
      onCreateRecipe={() => handleCreateRecipe()}
      isOffline={isOffline}
      favoriteCount={favoriteCount}
      shoppingUncheckedCount={shoppingUncheckedCount}
      hasUnsavedDrafts={screen.type === 'form' || drafts.length > 0}
    >
      {actionError && (
        <div
          role="alert"
          className="mb-4 p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 text-xs text-red-800 dark:text-red-200 flex items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="min-w-[32px] min-h-[32px] rounded-lg flex items-center justify-center hover:bg-red-100 dark:hover:bg-red-900/40 shrink-0"
            aria-label="Đóng thông báo lỗi"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {screen.type === 'form' ? (
        <RecipeForm
          mode={screen.mode}
          existingRecipe={screen.existingRecipe}
          existingRecipes={recipes}
          initialDraft={screen.initialDraft}
          prefillData={screen.prefillData}
          draftIdOverride={screen.draftIdOverride}
          categories={categories}
          isOffline={isOffline}
          onSaved={handleRecipeSaved}
          onCancel={() => {
            if (screen.existingRecipe) {
              setScreen({ type: 'detail', recipeId: screen.existingRecipe.id });
            } else {
              setScreen({ type: 'tab' });
            }
          }}
          onDraftChanged={() => void reloadDrafts()}
          onOpenExistingRecipe={(existing) =>
            setScreen({ type: 'detail', recipeId: existing.id })
          }
        />
      ) : screen.type === 'detail' && detailRecipe ? (
        <RecipeDetailView
          recipe={detailRecipe}
          subCategories={categories}
          onBack={() => setScreen({ type: 'tab' })}
          onEdit={(r) => void handleEditRecipe(r)}
          onDuplicate={handleDuplicateRecipe}
          onSaveScaledCopy={handleSaveScaledRecipeCopy}
          onUpdateIngredientClassifications={handleUpdateIngredientClassifications}
          onToggleFavorite={(r) => void handleToggleFavorite(r)}
          onSoftDelete={(r) => void handleSoftDelete(r)}
          onRestore={(r) => void handleRestoreRecipe(r)}
          onAddToShoppingList={handleAddRecipeToShoppingList}
        />
      ) : activeTab === 'home' ? (
        <div className="space-y-4">
          {drafts.some((d) => !isValidDraft(d)) && (
            <div
              role="alert"
              className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 rounded-2xl p-4 text-xs text-amber-900 dark:text-amber-200"
            >
              Phát hiện {drafts.filter((d) => !isValidDraft(d)).length} bản nháp có cấu trúc không đầy đủ trong IndexedDB. Hệ thống vẫn giữ nguyên bản ghi này để tránh mất dữ liệu; bạn có thể kiểm tra trong mục Cài đặt.
            </div>
          )}
          <HomeView
            recipes={recipes}
            subCategories={categories}
            drafts={drafts.filter(isValidDraft)}
          onCreateRecipe={() => handleCreateRecipe()}
          onOpenImportUrl={() => setImportModalState({ open: true, mode: 'url' })}
          onOpenImportText={() => setImportModalState({ open: true, mode: 'text' })}
          onQuickSearch={(q) => {
            setSearchQuery(q);
            setActiveTab('library');
            setScreen({ type: 'tab' });
          }}
          onSelectCategory={(cat) => {
            setSelectedMainCategory(cat);
            setSelectedSubCategoryId('all');
            setActiveTab('library');
            setScreen({ type: 'tab' });
          }}
          onOpenRecipe={handleOpenRecipe}
          onToggleFavorite={(r) => void handleToggleFavorite(r)}
          onResumeDraft={(d) => void handleResumeDraft(d)}
          onDiscardDraft={(id) => void handleDiscardDraft(id)}
          onGoToLibrary={() => {
            setSelectedMainCategory('all');
            setSelectedSubCategoryId('all');
            setActiveTab('library');
          }}
          onGoToFavorites={() => setActiveTab('favorites')}
        />
        </div>
      ) : activeTab === 'library' || activeTab === 'favorites' ? (
        <RecipeLibraryView
          mode={activeTab === 'favorites' ? 'favorites' : 'library'}
          recipes={recipes}
          subCategories={categories}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          selectedMainCategory={selectedMainCategory}
          onSelectMainCategory={setSelectedMainCategory}
          selectedSubCategoryId={selectedSubCategoryId}
          onSelectSubCategoryId={setSelectedSubCategoryId}
          sortBy={sortBy}
          onSortByChange={setSortBy}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
          onCreateRecipe={() => handleCreateRecipe()}
          onOpenRecipe={handleOpenRecipe}
          onToggleFavorite={(r) => void handleToggleFavorite(r)}
          onRestoreRecipe={(r) => void handleRestoreRecipe(r)}
          onPermanentDeleteRecipe={(id) => void handlePermanentDelete(id)}
        />
      ) : activeTab === 'shopping' ? (
        <ShoppingListView
          lists={shoppingLists}
          activeListId={activeShoppingListId}
          items={shoppingItems}
          recipes={recipes}
          onSelectList={(listId) => {
            setActiveShoppingListId(listId);
            void loadShoppingItemsForList(listId);
          }}
          onCreateList={handleCreateShoppingList}
          onRenameList={handleRenameShoppingList}
          onDeleteList={handleDeleteShoppingList}
          onAddItem={handleAddShoppingItem}
          onAddFromRecipes={handleAddFromRecipesToShoppingList}
          onUpdateItem={handleUpdateShoppingItem}
          onToggleItem={handleToggleShoppingItem}
          onDeleteItem={handleDeleteShoppingItem}
          onClearChecked={handleClearCheckedShoppingItems}
          onMergeSuggestion={handleMergeShoppingSuggestion}
          onUnmergeItem={handleUnmergeShoppingItem}
        />
      ) : (
        <SettingsView
          settings={settings}
          categories={categories}
          recipes={recipes}
          drafts={drafts}
          isOffline={isOffline}
          onUpdateTheme={handleUpdateTheme}
          onUpdateGeneralSettings={handleUpdateGeneralSettings}
          onAddSubCategory={handleAddSubCategory}
          onRenameSubCategory={handleRenameSubCategory}
          onDeleteSubCategory={handleDeleteSubCategory}
          onDeleteSampleRecipes={handleDeleteSampleRecipes}
          onClearAllData={handleClearAllData}
          onDataChanged={reloadCoreData}
          onFullRestoreCompleted={handleFullRestoreCompleted}
        />
      )}

      <ImportRecipeModal
        open={importModalState.open}
        initialMode={importModalState.mode}
        isOffline={isOffline}
        categories={categories}
        onClose={() => setImportModalState((s) => ({ ...s, open: false }))}
        onProceedToReviewForm={({ prefill, draftIdOverride }) => {
          setImportModalState((s) => ({ ...s, open: false }));
          handleCreateRecipe(prefill, draftIdOverride);
        }}
      />
    </AppShell>
  );
}
