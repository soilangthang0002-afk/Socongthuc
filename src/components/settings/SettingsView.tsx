import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Database,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  KeyRound,
  Loader2,
  Monitor,
  Moon,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { backupMetadataRepository } from '../../repositories/backupMetadataRepository';
import { settingsRepository } from '../../repositories/settingsRepository';
import { geminiClient } from '../../services/ai/geminiClient';
import {
  DEFAULT_PROVIDER_MODELS,
  localProviderConfigService,
  mapTestResultToProviderStatus,
  PROVIDER_MODEL_PRESETS,
} from '../../services/ai/localProviderConfigService';
import { zipBackupService } from '../../services/backup/zipBackupService';
import { IntegrityReport, integrityService } from '../../services/integrityService';
import {
  AiBackendStatus,
  AiProviderConnectionStatus,
  AiProviderId,
  AiProviderStatusInfo,
  GeminiConnectionState,
  LocalAiProviderSummary,
} from '../../types/ai';
import {
  BackupProgressEvent,
  BackupValidationResult,
  ConflictResolutionMode,
  RestoreExecutionResult,
  RestoreStrategy,
  SelectiveRestoreGroups,
} from '../../types/backup';
import {
  APP_VERSION,
  AppSettings,
  BackupMetadata,
  Draft,
  MAIN_CATEGORY_LABELS,
  MainCategory,
  Recipe,
  SCHEMA_VERSION,
  SubCategory,
  ThemeMode,
} from '../../types/recipe';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { PWAInstallButton } from '../pwa/PWAInstallButton';
import { BackupRestoreModal } from './BackupRestoreModal';

interface SettingsViewProps {
  settings: AppSettings;
  categories: SubCategory[];
  recipes: Recipe[];
  drafts: Draft[];
  isOffline: boolean;
  onUpdateTheme: (theme: ThemeMode) => Promise<void>;
  onUpdateGeneralSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onAddSubCategory: (mainCategory: MainCategory, name: string) => Promise<void>;
  onRenameSubCategory: (id: string, name: string) => Promise<void>;
  onDeleteSubCategory: (id: string) => Promise<void>;
  onDeleteSampleRecipes: () => Promise<void>;
  onClearAllData: () => Promise<void>;
  onDataChanged: () => Promise<void>;
  onFullRestoreCompleted: () => Promise<void>;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Không khả dụng';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function SettingsView({
  settings,
  categories,
  recipes,
  drafts,
  isOffline,
  onUpdateTheme,
  onUpdateGeneralSettings,
  onAddSubCategory,
  onRenameSubCategory,
  onDeleteSubCategory,
  onDeleteSampleRecipes,
  onClearAllData,
  onDataChanged,
  onFullRestoreCompleted,
}: SettingsViewProps) {
  const [storageStats, setStorageStats] = useState<{
    usageBytes: number | null;
    quotaBytes: number | null;
    persisted: boolean | null;
    recipeCount: number;
    imageCount: number;
    draftCount: number;
  } | null>(null);

  const [activeCatTab, setActiveCatTab] = useState<MainCategory>('food');
  const [newSubName, setNewSubName] = useState('');
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [editingSubName, setEditingSubName] = useState('');
  const [catWarning, setCatWarning] = useState<string | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [integrityReport, setIntegrityReport] = useState<IntegrityReport | null>(null);
  const [isScanningIntegrity, setIsScanningIntegrity] = useState(false);
  const [isFixingIntegrity, setIsFixingIntegrity] = useState(false);
  const [integrityFeedback, setIntegrityFeedback] = useState<string | null>(null);
  const [confirmDeleteOrphansOpen, setConfirmDeleteOrphansOpen] = useState(false);

  // Backup & Restore states
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [lastBackup, setLastBackup] = useState<BackupMetadata | null>(null);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [exportProgress, setExportProgress] = useState<BackupProgressEvent | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const [restoreModalOpen, setRestoreModalOpen] = useState(false);
  const [restoreFileName, setRestoreFileName] = useState('');
  const [isValidatingZip, setIsValidatingZip] = useState(false);
  const [restoreValidation, setRestoreValidation] = useState<BackupValidationResult | null>(null);
  const [restoreProgress, setRestoreProgress] = useState<BackupProgressEvent | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreResult, setRestoreResult] = useState<RestoreExecutionResult | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  // PWA SW manual update check
  const [swCheckMessage, setSwCheckMessage] = useState<string | null>(null);

  // Multi-provider AI backend & manual local key states
  const [aiStatus, setAiStatus] = useState<AiBackendStatus>({
    backendAvailable: true,
    configured: false,
    anyConfigured: false,
    state: 'not_configured',
    model: 'gemini-4-hydrogen',
    providers: [],
  });
  const [localProviders, setLocalProviders] = useState<
    Record<AiProviderId, LocalAiProviderSummary>
  >(() => localProviderConfigService.getAllSummaries());
  const [draftKeys, setDraftKeys] = useState<Record<AiProviderId, string>>({
    gemini: '',
    groq: '',
    openrouter: '',
  });
  const [draftModels, setDraftModels] = useState<Record<AiProviderId, string>>(() => {
    const initial = localProviderConfigService.getAllSummaries();
    return {
      gemini: initial.gemini.model,
      groq: initial.groq.model,
      openrouter: initial.openrouter.model,
    };
  });
  const [editingKeyMode, setEditingKeyMode] = useState<Record<AiProviderId, boolean>>({
    gemini: false,
    groq: false,
    openrouter: false,
  });
  const [customModelMode, setCustomModelMode] = useState<Record<AiProviderId, boolean>>({
    gemini: false,
    groq: false,
    openrouter: false,
  });
  const [showKeyInput, setShowKeyInput] = useState<Record<AiProviderId, boolean>>({
    gemini: false,
    groq: false,
    openrouter: false,
  });
  const [providerFeedback, setProviderFeedback] = useState<
    Record<AiProviderId, { type: 'success' | 'error' | 'info'; message: string } | null>
  >({
    gemini: null,
    groq: null,
    openrouter: null,
  });
  const [aiConnectionState, setAiConnectionState] = useState<GeminiConnectionState>('not_configured');
  const [aiTestMessage, setAiTestMessage] = useState<string | null>(null);
  const [lastConnectedAt, setLastConnectedAt] = useState<string | null>(null);
  const [testingProviderId, setTestingProviderId] = useState<AiProviderId | null>(null);
  const [loadingModelsProviderId, setLoadingModelsProviderId] = useState<AiProviderId | null>(null);
  const [togglingProviderId, setTogglingProviderId] = useState<AiProviderId | null>(null);

  const refreshLocalProviders = () => {
    const next = localProviderConfigService.getAllSummaries();
    setLocalProviders(next);
    setDraftModels((prev) => ({
      gemini: customModelMode.gemini ? prev.gemini : next.gemini.model,
      groq: customModelMode.groq ? prev.groq : next.groq.model,
      openrouter: customModelMode.openrouter ? prev.openrouter : next.openrouter.model,
    }));
    return next;
  };

  const loadStatsAndBackup = async () => {
    const [stats, backupMeta] = await Promise.all([
      settingsRepository.getStorageStats(),
      backupMetadataRepository.getLastBackup(),
    ]);
    setStorageStats(stats);
    setLastBackup(backupMeta);
  };

  useEffect(() => {
    void loadStatsAndBackup();
  }, [recipes.length, drafts.length]);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const status = await geminiClient.getStatus(controller.signal);
      if (controller.signal.aborted) return;
      setAiStatus(status);
      const localSummaries = refreshLocalProviders();
      const anyLocalEnabled = (['gemini', 'groq', 'openrouter'] as AiProviderId[]).some(
        (id) => localSummaries[id].hasLocalKey && localSummaries[id].enabled
      );
      const firstSuccess =
        (['gemini', 'groq', 'openrouter'] as AiProviderId[])
          .map((id) => localSummaries[id].lastSuccessAt)
          .find(Boolean) ||
        status.providers?.find((p) => p.lastSuccessAt)?.lastSuccessAt ||
        null;
      if (firstSuccess) {
        setLastConnectedAt((prev) => prev || firstSuccess);
      }
      setAiConnectionState((prev) => {
        if (prev === 'connected' && (status.configured || anyLocalEnabled)) return prev;
        if (anyLocalEnabled) {
          const primaryLocal = (['gemini', 'groq', 'openrouter'] as AiProviderId[])
            .map((id) => localSummaries[id])
            .find((s) => s.hasLocalKey && s.enabled);
          if (primaryLocal?.lastStatus === 'connected') return 'connected';
          if (primaryLocal?.lastStatus === 'quota_exceeded') return 'quota_exceeded';
          if (primaryLocal?.lastStatus === 'temporarily_unavailable') return 'temporarily_unavailable';
          if (
            primaryLocal?.lastStatus === 'invalid_api_key' ||
            primaryLocal?.lastStatus === 'model_unavailable' ||
            primaryLocal?.lastStatus === 'request_failed'
          ) {
            return 'request_failed';
          }
          return 'ready';
        }
        return status.state;
      });
    })();
    return () => controller.abort();
  }, [isOffline]);

  const handleSaveManualKey = (id: AiProviderId) => {
    const rawKey = draftKeys[id];
    const targetModel = draftModels[id];
    const res = localProviderConfigService.saveApiKey(id, rawKey, targetModel);
    if (!res.ok) {
      setProviderFeedback((prev) => ({
        ...prev,
        [id]: { type: 'error', message: res.message },
      }));
      return;
    }

    refreshLocalProviders();
    setDraftKeys((prev) => ({ ...prev, [id]: '' }));
    setEditingKeyMode((prev) => ({ ...prev, [id]: false }));
    setShowKeyInput((prev) => ({ ...prev, [id]: false }));
    setProviderFeedback((prev) => ({
      ...prev,
      [id]: {
        type: 'success',
        message: 'Đã lưu API key cục bộ trên thiết bị này. Bấm "Kiểm tra kết nối" để xác nhận hoạt động.',
      },
    }));
    setAiConnectionState((prev) => (prev === 'not_configured' ? 'ready' : prev));
  };

  const handleSaveProviderModel = (id: AiProviderId, nextModel: string) => {
    setDraftModels((prev) => ({ ...prev, [id]: nextModel }));
    const res = localProviderConfigService.saveModel(id, nextModel);
    if (!res.ok) {
      setProviderFeedback((prev) => ({
        ...prev,
        [id]: { type: 'error', message: res.message },
      }));
      return;
    }
    refreshLocalProviders();
    setProviderFeedback((prev) => ({
      ...prev,
      [id]: {
        type: 'info',
        message: `Đã cập nhật model thành ${res.summary.model}.`,
      },
    }));
  };

  const handleDeleteManualKey = (id: AiProviderId) => {
    localProviderConfigService.deleteApiKey(id);
    refreshLocalProviders();
    setDraftKeys((prev) => ({ ...prev, [id]: '' }));
    setEditingKeyMode((prev) => ({ ...prev, [id]: false }));
    setShowKeyInput((prev) => ({ ...prev, [id]: false }));
    setProviderFeedback((prev) => ({
      ...prev,
      [id]: {
        type: 'info',
        message: 'Đã xóa API key cục bộ khỏi thiết bị này.',
      },
    }));
  };

  const handleTestAiConnection = async (provider?: AiProviderId) => {
    if (aiConnectionState === 'checking' || testingProviderId || isOffline) return;

    let usedTemporaryInputKey = false;
    let explicitOverride: { apiKey?: string; model?: string } | undefined;

    if (provider) {
      setTestingProviderId(provider);
      setProviderFeedback((prev) => ({ ...prev, [provider]: null }));
      const trimmedDraft = draftKeys[provider].trim();
      const targetModel = draftModels[provider].trim() || localProviders[provider].model;
      if (trimmedDraft) {
        usedTemporaryInputKey = true;
        explicitOverride = { apiKey: trimmedDraft, model: targetModel };
      } else if (targetModel) {
        explicitOverride = { model: targetModel };
      }
    } else {
      setAiConnectionState('checking');
    }
    setAiTestMessage(null);

    const result = await geminiClient.testConnection(undefined, provider, explicitOverride);
    const resolvedProvider = result.provider || provider;

    if (resolvedProvider) {
      const updated = localProviderConfigService.recordTestOutcome(
        resolvedProvider,
        result,
        usedTemporaryInputKey
      );
      setLocalProviders((prev) => ({ ...prev, [resolvedProvider]: updated }));
      if (!usedTemporaryInputKey && updated.model) {
        setDraftModels((prev) => ({ ...prev, [resolvedProvider]: updated.model }));
      }
      const mappedStatus = mapTestResultToProviderStatus(result);
      setProviderFeedback((prev) => ({
        ...prev,
        [resolvedProvider]: {
          type: result.ok ? 'success' : 'error',
          message:
            result.ok
              ? `${result.message}${usedTemporaryInputKey ? ' (Key đang nhập hợp lệ — bấm "Lưu" để lưu lại trên thiết bị.)' : ''}`
              : mappedStatus === 'invalid_api_key'
                ? result.message
                : result.message,
        },
      }));
    }

    setAiTestMessage(result.message);
    if (!provider) {
      setAiConnectionState(result.state);
    }
    if (result.providers) {
      setAiStatus((prev) => {
        const active = result.providers!.find((p) => p.configured && p.enabled);
        return {
          ...prev,
          backendAvailable: true,
          configured: Boolean(active),
          anyConfigured: result.providers!.some((p) => p.configured),
          model: active?.model || result.model,
          state: active ? (result.ok ? 'connected' : prev.state) : 'not_configured',
          providers: result.providers,
        };
      });
    } else if (result.ok) {
      setAiStatus((prev) => ({
        ...prev,
        configured: true,
        anyConfigured: true,
        model: result.model || prev.model,
        state: 'connected',
      }));
    }
    if (result.ok) {
      setAiConnectionState('connected');
      setLastConnectedAt(result.checkedAt);
    } else if (!provider) {
      setAiConnectionState(result.state);
    }
    setTestingProviderId(null);
  };

  const handleDiscoverProviderModels = async (provider: AiProviderId) => {
    if (loadingModelsProviderId || testingProviderId || isOffline) return;
    setLoadingModelsProviderId(provider);
    setProviderFeedback((prev) => ({ ...prev, [provider]: null }));

    const draftKey = draftKeys[provider].trim();
    const res = await geminiClient.listModels(provider, draftKey || undefined);

    if (res.ok && res.models.length > 0) {
      const updated = localProviderConfigService.saveAvailableModels(
        provider,
        res.models,
        res.recommendedModel
      );
      setLocalProviders((prev) => ({ ...prev, [provider]: updated }));
      setDraftModels((prev) => ({ ...prev, [provider]: updated.model }));
      setCustomModelMode((prev) => ({ ...prev, [provider]: false }));
      setProviderFeedback((prev) => ({
        ...prev,
        [provider]: {
          type: 'info',
          message: `Đã tải ${res.models.length} model khả dụng (${res.models.slice(0, 4).join(', ')}${res.models.length > 4 ? '...' : ''}). Model đang chọn: ${updated.model}.`,
        },
      }));
    } else {
      setProviderFeedback((prev) => ({
        ...prev,
        [provider]: {
          type: 'error',
          message:
            res.message ||
            'Không thể tải danh sách model khả dụng. Kiểm tra lại API key hoặc kết nối mạng.',
        },
      }));
    }
    setLoadingModelsProviderId(null);
  };

  const handleToggleAiProvider = async (provider: AiProviderId, nextEnabled: boolean) => {
    if (togglingProviderId) return;
    setTogglingProviderId(provider);
    setAiTestMessage(null);

    const updatedLocal = localProviderConfigService.setEnabled(provider, nextEnabled);
    setLocalProviders((prev) => ({ ...prev, [provider]: updatedLocal }));

    try {
      if (!isOffline) {
        const res = await geminiClient.toggleProvider(provider, nextEnabled);
        if (res.success && res.providers) {
          const active = res.providers.find((p) => p.configured && p.enabled);
          setAiStatus((prev) => ({
            ...prev,
            configured: Boolean(active),
            anyConfigured: res.anyConfigured ?? res.providers!.some((p) => p.configured),
            model: active?.model || prev.model,
            state: active ? 'ready' : 'not_configured',
            providers: res.providers,
          }));
        }
      }
    } finally {
      setTogglingProviderId(null);
    }
  };

  const handleRequestPersist = async () => {
    if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
      await navigator.storage.persist().catch(() => false);
      await loadStatsAndBackup();
    }
  };

  const handleExportZip = async () => {
    if (isExportingZip) return;
    setIsExportingZip(true);
    setBackupFeedback(null);
    setExportProgress({ stage: 'preparing', message: 'Đang chuẩn bị tạo tệp ZIP...' });
    try {
      const { blob, fileName, metadata } = await zipBackupService.exportFullBackupZip((ev) => {
        setExportProgress(ev);
      });
      zipBackupService.triggerZipDownload(blob, fileName);
      setLastBackup(metadata);
      setBackupFeedback({
        type: 'success',
        message: `Đã xuất bản sao lưu ${fileName} (${formatBytes(metadata.byteSize)} · ${metadata.recipeCount} công thức, ${metadata.imageCount} ảnh).`,
      });
    } catch (err) {
      setBackupFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Không thể tạo tệp sao lưu ZIP.',
      });
    } finally {
      setIsExportingZip(false);
      setExportProgress(null);
    }
  };

  const handleSelectBackupFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setRestoreFileName(file.name);
    setRestoreValidation(null);
    setRestoreResult(null);
    setRestoreError(null);
    setRestoreProgress({ stage: 'validating', message: 'Đang kiểm tra tệp ZIP...' });
    setRestoreModalOpen(true);
    setIsValidatingZip(true);

    try {
      const res = await zipBackupService.validateBackupFile(file, (ev) => {
        setRestoreProgress(ev);
      });
      setRestoreValidation(res);
    } catch (err) {
      setRestoreValidation({
        valid: false,
        blockingErrors: [
          err instanceof Error ? err.message : 'Không thể đọc tệp ZIP sao lưu.',
        ],
        warnings: [],
        staged: null,
        conflicts: null,
      });
    } finally {
      setIsValidatingZip(false);
      setRestoreProgress(null);
    }
  };

  const handleConfirmRestore = async (options: {
    strategy: RestoreStrategy;
    conflictMode: ConflictResolutionMode;
    groups: SelectiveRestoreGroups;
  }) => {
    if (!restoreValidation?.staged) return;
    setIsRestoring(true);
    setRestoreError(null);
    try {
      const res = await zipBackupService.commitRestore(
        restoreValidation.staged,
        options,
        (ev) => setRestoreProgress(ev)
      );
      setRestoreResult(res);
      await onFullRestoreCompleted();
      await loadStatsAndBackup();
    } catch (err) {
      setRestoreError(
        err instanceof Error
          ? `Khôi phục thất bại (dữ liệu hiện tại đã được bảo toàn): ${err.message}`
          : 'Khôi phục thất bại. Dữ liệu hiện tại chưa bị thay đổi.'
      );
    } finally {
      setIsRestoring(false);
    }
  };

  const handleCheckSwUpdate = async () => {
    setSwCheckMessage(null);
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      setSwCheckMessage('Trình duyệt hiện tại không hỗ trợ Service Worker.');
      return;
    }
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) {
        setSwCheckMessage('Service Worker chưa được đăng ký trong phiên chạy này.');
        return;
      }
      await reg.update();
      setSwCheckMessage(
        reg.waiting
          ? 'Đã tìm thấy bản cập nhật mới — xem banner cập nhật ở đầu trang.'
          : 'Bạn đang dùng phiên bản bộ nhớ đệm mới nhất.'
      );
    } catch {
      setSwCheckMessage('Không thể kiểm tra cập nhật khi đang ngoại tuyến.');
    }
  };

  const handleScanIntegrity = async () => {
    setIsScanningIntegrity(true);
    setIntegrityFeedback(null);
    try {
      const report = await integrityService.scanDatabase();
      setIntegrityReport(report);
    } finally {
      setIsScanningIntegrity(false);
    }
  };

  const handleAutoFixIntegrity = async () => {
    setIsFixingIntegrity(true);
    setIntegrityFeedback(null);
    try {
      const fixedCount = await integrityService.applySafeAutoFixes();
      await onDataChanged();
      await loadStatsAndBackup();
      const updatedReport = await integrityService.scanDatabase();
      setIntegrityReport(updatedReport);
      setIntegrityFeedback(
        fixedCount > 0
          ? `Đã sửa an toàn cấu trúc của ${fixedCount} công thức mà không làm thay đổi nội dung người dùng.`
          : 'Không có lỗi cấu trúc nào cần tự động sửa.'
      );
    } finally {
      setIsFixingIntegrity(false);
    }
  };

  const handleDeleteOrphansConfirmed = async () => {
    if (!integrityReport || integrityReport.orphanedImageIds.length === 0) return;
    setIsFixingIntegrity(true);
    setIntegrityFeedback(null);
    try {
      const deletedCount = await integrityService.deleteOrphanedImagesConfirmed(
        integrityReport.orphanedImageIds
      );
      await onDataChanged();
      await loadStatsAndBackup();
      const updatedReport = await integrityService.scanDatabase();
      setIntegrityReport(updatedReport);
      setIntegrityFeedback(`Đã dọn ${deletedCount} ảnh mồ côi không còn được tham chiếu.`);
    } finally {
      setIsFixingIntegrity(false);
    }
  };

  const subsForActiveTab = categories.filter((c) => c.mainCategory === activeCatTab);
  const sampleCount = recipes.filter((r) => r.isSample).length;

  const usageRatio =
    storageStats?.usageBytes && storageStats?.quotaBytes
      ? storageStats.usageBytes / storageStats.quotaBytes
      : 0;

  const handleTryDeleteSub = async (sub: SubCategory) => {
    const usedByRecipes = recipes.filter((r) => r.subCategoryId === sub.id);
    const usedByDrafts = drafts.filter((d) => d.data?.subCategoryId === sub.id);
    if (usedByRecipes.length > 0 || usedByDrafts.length > 0) {
      const parts: string[] = [];
      if (usedByRecipes.length > 0) parts.push(`${usedByRecipes.length} công thức`);
      if (usedByDrafts.length > 0) parts.push(`${usedByDrafts.length} bản nháp`);
      setCatWarning(
        `Không thể xóa danh mục "${sub.name}" vì đang có ${parts.join(' và ')} sử dụng. Hãy chuyển sang danh mục phụ khác trước.`
      );
      return;
    }
    setCatWarning(null);
    await onDeleteSubCategory(sub.id);
  };

  const autoFixableIssues =
    integrityReport?.issues.filter((i) => i.severity === 'auto_fixable') || [];
  const warningIssues =
    integrityReport?.issues.filter((i) => i.severity === 'warning') || [];
  const userConfirmIssues =
    integrityReport?.issues.filter((i) => i.severity === 'user_confirm') || [];

  const aiStatusLabelMap: Record<GeminiConnectionState, string> = {
    not_configured: 'Chưa cấu hình',
    ready: 'Đã nhập key — Chưa kiểm tra',
    checking: 'Đang kiểm tra kết nối...',
    connected: 'Hoạt động (Đã xác minh)',
    request_failed: 'Kiểm tra kết nối thất bại',
    quota_exceeded: 'Hết quota / HTTP 429',
    temporarily_unavailable: 'Tạm thời không khả dụng',
  };

  const providerStatusLabelMap: Record<AiProviderConnectionStatus, string> = {
    not_configured: 'Chưa cấu hình',
    configured: 'Chưa kiểm tra kết nối',
    ready: 'Chưa kiểm tra kết nối',
    disabled: 'Đang tắt',
    checking: 'Đang kiểm tra',
    connected: 'Hoạt động (Đã xác minh)',
    quota_exceeded: 'Vượt hạn mức / 429',
    invalid_api_key: 'Key / Quyền không hợp lệ',
    model_unavailable: 'Model không khả dụng',
    temporarily_unavailable: 'Tạm không khả dụng',
    request_failed: 'Kiểm tra thất bại',
  };

  const providerList: AiProviderStatusInfo[] =
    aiStatus.providers && aiStatus.providers.length > 0
      ? aiStatus.providers
      : [
          {
            id: 'gemini',
            name: 'Google Gemini',
            priority: 1,
            model: localProviders.gemini.model || DEFAULT_PROVIDER_MODELS.gemini,
            configured: localProviders.gemini.hasLocalKey || aiStatus.configured,
            enabled: localProviders.gemini.enabled,
            freeOnly: true,
            connectionStatus: localProviders.gemini.hasLocalKey
              ? localProviders.gemini.lastStatus
              : aiStatus.configured
                ? 'ready'
                : 'not_configured',
            lastError: localProviders.gemini.lastError,
            lastErrorCode: null,
            lastSuccessAt: localProviders.gemini.lastSuccessAt || lastConnectedAt,
            lastCheckedAt: localProviders.gemini.lastCheckedAt,
          },
          {
            id: 'groq',
            name: 'Groq',
            priority: 2,
            model: localProviders.groq.model || DEFAULT_PROVIDER_MODELS.groq,
            configured: localProviders.groq.hasLocalKey,
            enabled: localProviders.groq.enabled,
            freeOnly: true,
            connectionStatus: localProviders.groq.hasLocalKey
              ? localProviders.groq.lastStatus
              : 'not_configured',
            lastError: localProviders.groq.lastError,
            lastErrorCode: null,
            lastSuccessAt: localProviders.groq.lastSuccessAt,
            lastCheckedAt: localProviders.groq.lastCheckedAt,
          },
          {
            id: 'openrouter',
            name: 'OpenRouter (Free Only)',
            priority: 3,
            model: localProviders.openrouter.model || DEFAULT_PROVIDER_MODELS.openrouter,
            configured: localProviders.openrouter.hasLocalKey,
            enabled: localProviders.openrouter.enabled,
            freeOnly: true,
            connectionStatus: localProviders.openrouter.hasLocalKey
              ? localProviders.openrouter.lastStatus
              : 'not_configured',
            lastError: localProviders.openrouter.lastError,
            lastErrorCode: null,
            lastSuccessAt: localProviders.openrouter.lastSuccessAt,
            lastCheckedAt: localProviders.openrouter.lastCheckedAt,
          },
        ];

  return (
    <div className="space-y-6 pb-12 min-w-0">
      <div className="min-w-0">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#1A1C1B] dark:text-[#F2F1EC]">
          Cài đặt
        </h1>
        <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-1">
          Quản lý giao diện, mặc định định lượng, danh mục phụ, sao lưu ZIP, PWA và dữ liệu cục bộ.
        </p>
      </div>

      {/* Giao diện & Mặc định chung */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-5 space-y-5">
        <div className="space-y-3">
          <h2 className="text-base font-semibold">Giao diện hiển thị</h2>
          <div className="grid grid-cols-3 gap-2 sm:gap-2.5 min-w-0">
            {[
              { id: 'light' as ThemeMode, label: 'Sáng', icon: Sun },
              { id: 'dark' as ThemeMode, label: 'Tối', icon: Moon },
              { id: 'system' as ThemeMode, label: 'Hệ thống', icon: Monitor },
            ].map((item) => {
              const Icon = item.icon;
              const active = settings.theme === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void onUpdateTheme(item.id)}
                  className={`min-w-0 min-h-[44px] px-2 sm:px-3 py-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center gap-1.5 sm:gap-2 transition-colors ${
                    active
                      ? 'bg-[#2F5D50] text-white border-[#2F5D50] dark:bg-[#4E9A84] dark:text-[#121413] dark:border-[#4E9A84]'
                      : 'bg-[#FAFAF8] dark:bg-[#121413] border-[#E6E4DD] dark:border-[#2A2F2C]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pt-4 border-t border-[#E6E4DD] dark:border-[#2A2F2C] grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div className="space-y-1.5 min-w-0">
            <label htmlFor="default-yield-value" className="font-medium block">
              Khẩu phần mặc định khi tạo công thức mới
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="default-yield-value"
                type="number"
                min="1"
                max="100"
                value={settings.defaultYieldValue ?? 4}
                onChange={(e) => {
                  const val = Number.parseInt(e.target.value, 10);
                  if (Number.isFinite(val) && val > 0) {
                    void onUpdateGeneralSettings({ defaultYieldValue: val });
                  }
                }}
                className="w-24 min-h-[40px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm font-semibold text-center tabular-nums"
              />
              <span className="text-[#5C615E] dark:text-[#A4A9A5]">người ăn (phần)</span>
            </div>
          </div>

          <div className="space-y-1.5 min-w-0">
            <label htmlFor="kitchen-unit-system" className="font-medium block">
              Hệ đơn vị ưu tiên hiển thị
            </label>
            <select
              id="kitchen-unit-system"
              value={settings.kitchenUnitSystem}
              onChange={(e) =>
                void onUpdateGeneralSettings({
                  kitchenUnitSystem: e.target.value === 'us' ? 'us' : 'metric',
                })
              }
              className="w-full max-w-full min-w-0 min-h-[40px] px-3 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm"
            >
              <option value="metric">Hệ mét (g, kg, ml, l)</option>
              <option value="us">Hệ đo lường US (US cup, tsp, tbsp)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Sao lưu & Khôi phục toàn bộ (ZIP) */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Archive className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-semibold">Sao lưu &amp; Khôi phục toàn bộ (ZIP)</h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                Đóng gói ngoại tuyến toàn bộ công thức, ảnh Blob, danh sách mua sắm, bản nháp, danh mục phụ và cài đặt kèm kiểm tra toàn vẹn SHA-256. Không chứa khóa bí mật hay API key.
              </p>
            </div>
          </div>
        </div>

        <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs space-y-1">
          <p className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
            Bản sao lưu gần nhất:
          </p>
          {lastBackup ? (
            <p className="text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
              {new Date(lastBackup.timestamp).toLocaleString('vi-VN')} · {lastBackup.fileName} (
              {formatBytes(lastBackup.byteSize)} · {lastBackup.recipeCount} công thức ·{' '}
              {lastBackup.imageCount} ảnh · {lastBackup.shoppingListCount} danh sách mua sắm)
            </p>
          ) : (
            <p className="text-[#5C615E] dark:text-[#A4A9A5]">
              Chưa có bản sao lưu ZIP nào được xuất trên thiết bị này. Khuyên dùng xuất tệp ZIP định kỳ để tránh mất dữ liệu khi xóa bộ nhớ trình duyệt.
            </p>
          )}
          <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] pt-1 leading-relaxed">
            Lưu ý chuyển dữ liệu: IndexedDB gắn riêng theo từng địa chỉ web (origin), nên công thức từ AI Studio không tự động chuyển sang GitHub Pages. Hãy bấm <strong>Sao lưu toàn bộ (ZIP)</strong> ở bản cũ rồi dùng <strong>Khôi phục từ tệp ZIP</strong> tại địa chỉ mới.
          </p>
        </div>

        {exportProgress && (
          <div className="p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] flex items-center gap-2 text-xs">
            <Loader2 className="w-4 h-4 animate-spin text-[#2F5D50] dark:text-[#7AC4AE]" />
            <span>{exportProgress.message}</span>
          </div>
        )}

        {backupFeedback && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
              backupFeedback.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50 text-emerald-900 dark:text-emerald-200'
                : 'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900/50 text-red-900 dark:text-red-200'
            }`}
          >
            {backupFeedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{backupFeedback.message}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={isExportingZip || isRestoring}
            onClick={() => void handleExportZip()}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{isExportingZip ? 'Đang tạo ZIP...' : 'Sao lưu toàn bộ (ZIP)'}</span>
          </button>

          <button
            type="button"
            disabled={isExportingZip || isRestoring}
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Upload className="w-4 h-4" />
            <span>Khôi phục từ tệp ZIP</span>
          </button>

          <input
            ref={fileInputRef}
            type="file"
            accept=".zip,application/zip"
            onChange={(e) => void handleSelectBackupFile(e)}
            className="hidden"
            aria-label="Chọn tệp sao lưu ZIP"
          />
        </div>
      </section>

      {/* Cài đặt ứng dụng (PWA) & Hoạt động ngoại tuyến */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Smartphone className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0 mt-0.5" />
            <div>
              <h2 className="text-base font-semibold">Ứng dụng PWA &amp; Chế độ ngoại tuyến</h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
                Cài đặt ra màn hình chính để mở nhanh trên máy tính, Android và iPhone/iPad khi không có Internet.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PWAInstallButton alwaysShowGuideOption />
          <button
            type="button"
            onClick={() => void handleCheckSwUpdate()}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] hover:bg-[#F3F2EE] dark:hover:bg-[#232725] text-xs font-medium inline-flex items-center gap-2"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Kiểm tra cập nhật ứng dụng</span>
          </button>
        </div>

        {swCheckMessage && (
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">{swCheckMessage}</p>
        )}

        <p className="text-[11px] text-[#5C615E] dark:text-[#A4A9A5] leading-relaxed">
          Bộ nhớ đệm ngoại tuyến chỉ lưu giao diện ứng dụng, không lưu cache các yêu cầu AI hay API mạng. Khi có bản cập nhật mới, hệ thống chỉ áp dụng khi bạn bấm xác nhận để không gián đoạn công thức đang chỉnh sửa.
        </p>
      </section>

      {/* Quản lý danh mục phụ */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-4">
        <div>
          <h2 className="text-base font-semibold">Quản lý danh mục phụ</h2>
          <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5] mt-0.5">
            Ứng dụng giữ cố định 3 nhóm chính (Món ăn, Đồ uống, Nước sốt). Bạn có thể thêm hoặc đổi tên danh mục phụ.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {(['food', 'beverage', 'sauce'] as MainCategory[]).map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => {
                setActiveCatTab(cat);
                setCatWarning(null);
              }}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium transition-colors ${
                activeCatTab === cat
                  ? 'bg-[#2F5D50] text-white dark:bg-[#4E9A84] dark:text-[#121413]'
                  : 'bg-[#F3F2EE] dark:bg-[#232725] text-[#5C615E] dark:text-[#A4A9A5]'
              }`}
            >
              {MAIN_CATEGORY_LABELS[cat]}
            </button>
          ))}
        </div>

        {catWarning && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 break-words">
            {catWarning}
          </div>
        )}

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newSubName.trim()) return;
            await onAddSubCategory(activeCatTab, newSubName.trim());
            setNewSubName('');
          }}
          className="flex flex-wrap sm:flex-nowrap gap-2 min-w-0"
        >
          <input
            type="text"
            value={newSubName}
            onChange={(e) => setNewSubName(e.target.value)}
            placeholder={`Thêm danh mục phụ cho ${MAIN_CATEGORY_LABELS[activeCatTab]}...`}
            className="flex-1 min-w-[min(180px,100%)] min-h-[42px] px-3.5 py-2 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-sm focus:outline-none focus:border-[#2F5D50]"
          />
          <button
            type="submit"
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Thêm</span>
          </button>
        </form>

        <ul className="divide-y divide-[#F0EFEA] dark:divide-[#242826]">
          {subsForActiveTab.map((sub) => {
            const count = recipes.filter((r) => r.subCategoryId === sub.id).length;
            return (
              <li key={sub.id} className="py-2 flex items-center justify-between gap-2 min-w-0">
                {editingSubId === sub.id ? (
                  <div className="flex flex-wrap items-center gap-2 flex-1 min-w-0">
                    <input
                      type="text"
                      value={editingSubName}
                      onChange={(e) => setEditingSubName(e.target.value)}
                      className="flex-1 min-w-[min(140px,100%)] min-h-[36px] px-2.5 py-1 rounded-lg border border-[#2F5D50] text-sm bg-[#FAFAF8] dark:bg-[#121413]"
                    />
                    <button
                      type="button"
                      onClick={async () => {
                        if (editingSubName.trim()) {
                          await onRenameSubCategory(sub.id, editingSubName.trim());
                        }
                        setEditingSubId(null);
                      }}
                      className="min-h-[36px] px-3 rounded-lg bg-[#2F5D50] text-white text-xs shrink-0"
                    >
                      Lưu
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0">
                      <span className="text-sm font-medium break-words">{sub.name}</span>
                      <span className="ml-2 text-xs text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                        ({count} công thức)
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSubId(sub.id);
                          setEditingSubName(sub.name);
                        }}
                        className="min-h-[36px] px-2.5 rounded-lg text-xs text-[#5C615E] hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
                      >
                        Đổi tên
                      </button>
                      {!sub.isDefault && (
                        <button
                          type="button"
                          onClick={() => void handleTryDeleteSub(sub)}
                          className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30"
                          aria-label={`Xóa ${sub.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {/* Dung lượng & Dữ liệu cục bộ */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <HardDrive className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE] shrink-0" />
            <h2 className="text-base font-semibold">Dung lượng &amp; Dữ liệu IndexedDB</h2>
          </div>
          <button
            type="button"
            onClick={() => void handleRequestPersist()}
            className="min-h-[36px] px-3 py-1 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
          >
            {storageStats?.persisted ? 'Đã bật lưu bền vững' : 'Yêu cầu lưu bền vững'}
          </button>
        </div>

        {usageRatio > 0.8 && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 text-xs text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>Dung lượng lưu trữ trình duyệt gần đầy (&gt;80%). Nên xuất bản sao lưu ZIP ngay.</span>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
            <p className="text-[#5C615E] dark:text-[#A4A9A5]">Đang sử dụng</p>
            <p className="text-sm font-semibold mt-1 tabular-nums">
              {formatBytes(storageStats?.usageBytes ?? null)}
            </p>
          </div>
          <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
            <p className="text-[#5C615E] dark:text-[#A4A9A5]">Hạn mức ước tính</p>
            <p className="text-sm font-semibold mt-1 tabular-nums">
              {formatBytes(storageStats?.quotaBytes ?? null)}
            </p>
          </div>
          <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
            <p className="text-[#5C615E] dark:text-[#A4A9A5]">Công thức / Bản nháp</p>
            <p className="text-sm font-semibold mt-1 tabular-nums">
              {storageStats?.recipeCount ?? 0} / {storageStats?.draftCount ?? 0}
            </p>
          </div>
          <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
            <p className="text-[#5C615E] dark:text-[#A4A9A5]">Ảnh (Blob)</p>
            <p className="text-sm font-semibold mt-1 tabular-nums">
              {storageStats?.imageCount ?? 0}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2">
          {sampleCount > 0 && (
            <button
              type="button"
              onClick={() => void onDeleteSampleRecipes()}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium hover:bg-[#F3F2EE] dark:hover:bg-[#232725]"
            >
              Xóa {sampleCount} công thức dữ liệu mẫu
            </button>
          )}

          <button
            type="button"
            onClick={() => setConfirmClearOpen(true)}
            className="min-h-[42px] px-4 py-2 rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 text-xs font-medium hover:bg-red-50 dark:hover:bg-red-950/30"
          >
            Xóa toàn bộ dữ liệu cục bộ
          </button>
        </div>
      </section>

      {/* Kiểm tra tính toàn vẹn dữ liệu (Phase 2) */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
            <div>
              <h2 className="text-base font-semibold">Kiểm tra tính toàn vẹn dữ liệu</h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                Phát hiện bản ghi lỗi, tham chiếu ảnh thiếu hoặc ảnh mồ côi mà không tự ý xóa dữ liệu người dùng.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isScanningIntegrity || isFixingIntegrity}
            onClick={() => void handleScanIntegrity()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isScanningIntegrity ? 'animate-spin' : ''}`} />
            <span>{isScanningIntegrity ? 'Đang quét...' : 'Quét kiểm tra dữ liệu'}</span>
          </button>
        </div>

        {integrityFeedback && (
          <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900/50 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{integrityFeedback}</span>
          </div>
        )}

        {integrityReport && (
          <div className="space-y-3 pt-1">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs tabular-nums">
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Đã quét</p>
                <p className="text-sm font-semibold mt-1 break-words">
                  {integrityReport.recipeCount} công thức · {integrityReport.imageCount} ảnh ·{' '}
                  {integrityReport.draftCount} nháp
                </p>
              </div>
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Có thể tự sửa an toàn</p>
                <p className="text-sm font-semibold mt-1">{autoFixableIssues.length}</p>
              </div>
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Cảnh báo cần xem</p>
                <p className="text-sm font-semibold mt-1">{warningIssues.length}</p>
              </div>
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Ảnh mồ côi chờ xác nhận</p>
                <p className="text-sm font-semibold mt-1">{userConfirmIssues.length}</p>
              </div>
            </div>

            {integrityReport.issues.length === 0 ? (
              <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-900/40 text-xs text-emerald-900 dark:text-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Tất cả dữ liệu công thức, ảnh Blob và bản nháp đều nhất quán.</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                <ul className="max-h-56 overflow-y-auto divide-y divide-[#F0EFEA] dark:divide-[#242826] rounded-xl border border-[#E6E4DD] dark:border-[#2A2F2C] bg-[#FAFAF8] dark:bg-[#121413] px-3">
                  {integrityReport.issues.map((issue) => (
                    <li key={issue.id} className="py-2.5 text-xs flex flex-wrap items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 break-words text-[#1A1C1B] dark:text-[#F2F1EC]">
                        {issue.message}
                      </span>
                      <span className="shrink-0 text-[11px] font-medium text-[#5C615E] dark:text-[#A4A9A5]">
                        {issue.severity === 'auto_fixable'
                          ? 'Tự sửa an toàn'
                          : issue.severity === 'user_confirm'
                            ? 'Chờ xác nhận'
                            : 'Cảnh báo'}
                      </span>
                    </li>
                  ))}
                </ul>

                <div className="flex flex-wrap items-center gap-2.5">
                  {autoFixableIssues.length > 0 && (
                    <button
                      type="button"
                      disabled={isFixingIntegrity}
                      onClick={() => void handleAutoFixIntegrity()}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                    >
                      <Wrench className="w-3.5 h-3.5" />
                      <span>Tự sửa {autoFixableIssues.length} lỗi cấu trúc an toàn</span>
                    </button>
                  )}

                  {integrityReport.orphanedImageIds.length > 0 && (
                    <button
                      type="button"
                      disabled={isFixingIntegrity}
                      onClick={() => setConfirmDeleteOrphansOpen(true)}
                      className="min-h-[40px] px-3.5 py-2 rounded-xl border border-amber-300 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-amber-50 dark:hover:bg-amber-950/30 disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Dọn {integrityReport.orphanedImageIds.length} ảnh mồ côi</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Cài đặt → Nhà cung cấp AI */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
            <div>
              <h2 className="text-base font-semibold">Nhà cung cấp AI</h2>
              <p className="text-xs text-[#5C615E] dark:text-[#A4A9A5]">
                Quản lý API key cá nhân trên thiết bị và thứ tự dự phòng tự động: Google Gemini → Groq → OpenRouter (chỉ model miễn phí).
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isOffline || aiConnectionState === 'checking' || Boolean(testingProviderId)}
            onClick={() => void handleTestAiConnection()}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${aiConnectionState === 'checking' ? 'animate-spin' : ''}`}
            />
            <span>
              {aiConnectionState === 'checking'
                ? 'Đang kiểm tra...'
                : 'Kiểm tra nhà cung cấp chính'}
            </span>
          </button>
        </div>

        {!aiStatus.backendAvailable && (
          <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 text-xs text-amber-900 dark:text-amber-200 leading-relaxed space-y-1">
            <p className="font-semibold">Đang chạy ở chế độ tĩnh (không có máy chủ backend /api)</p>
            <p>
              Trên máy chủ tĩnh (như GitHub Pages), trình duyệt sẽ gọi trực tiếp tới API của Gemini, Groq hoặc OpenRouter bằng key cá nhân bạn đã lưu cục bộ. Lưu ý: một số nhà cung cấp hoặc trình duyệt có thể chặn CORS khi gọi trực tiếp từ frontend, và tính năng tải tự động URL cần có backend riêng.
            </p>
          </div>
        )}

        {(() => {
          const activeLocalProvider = providerList.find((p) => {
            const loc = localProviders[p.id];
            return loc.hasLocalKey && loc.enabled;
          });
          const activeAnyProvider =
            activeLocalProvider || providerList.find((p) => p.configured && p.enabled);
          const activeLocalStatus = activeLocalProvider
            ? localProviders[activeLocalProvider.id].lastStatus
            : null;
          const effectiveOverallState: GeminiConnectionState = isOffline
            ? 'temporarily_unavailable'
            : aiConnectionState === 'checking'
              ? 'checking'
              : activeLocalProvider
                ? activeLocalStatus === 'connected'
                  ? 'connected'
                  : activeLocalStatus === 'quota_exceeded'
                    ? 'quota_exceeded'
                    : activeLocalStatus === 'temporarily_unavailable'
                      ? 'temporarily_unavailable'
                      : activeLocalStatus === 'invalid_api_key' ||
                          activeLocalStatus === 'model_unavailable' ||
                          activeLocalStatus === 'request_failed'
                        ? 'request_failed'
                        : 'ready'
                : aiConnectionState;

          const activeDisplayModel = activeAnyProvider
            ? localProviders[activeAnyProvider.id].model?.trim() ||
              activeAnyProvider.model ||
              DEFAULT_PROVIDER_MODELS[activeAnyProvider.id]
            : aiStatus.model || DEFAULT_PROVIDER_MODELS.gemini;

          return (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs min-w-0">
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Trạng thái chung</p>
                <p className="text-sm font-semibold mt-1 break-words">
                  {isOffline ? 'Ngoại tuyến (Offline)' : aiStatusLabelMap[effectiveOverallState]}
                </p>
              </div>
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Ưu tiên hoạt động</p>
                <p className="text-sm font-semibold mt-1 truncate" title={`${activeAnyProvider?.name || 'Chưa chọn'} (${activeDisplayModel})`}>
                  {activeAnyProvider
                    ? `${activeAnyProvider.name} (${activeDisplayModel})`
                    : `Chưa kích hoạt (${activeDisplayModel})`}
                </p>
              </div>
              <div className="min-w-0 p-3 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C]">
                <p className="text-[#5C615E] dark:text-[#A4A9A5]">Kiểm tra thành công gần nhất</p>
                <p className="text-sm font-semibold mt-1 tabular-nums">
                  {lastConnectedAt
                    ? new Date(lastConnectedAt).toLocaleTimeString('vi-VN', {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })
                    : 'Chưa có'}
                </p>
              </div>
            </div>
          );
        })()}

        {/* Per-Provider Manual Key & Model Cards */}
        <div className="space-y-3">
          {(() => {
            const firstPriorityId =
              providerList.find((p) => {
                const loc = localProviders[p.id];
                const enabled = loc.hasLocalKey ? loc.enabled : p.enabled && loc.enabled;
                return enabled && (loc.hasLocalKey || p.configured);
              })?.id ?? null;

            return providerList.map((prov) => {
              const localSummary = localProviders[prov.id];
              const basePresets = PROVIDER_MODEL_PRESETS[prov.id] || [];
              const discoveredExtras = (localSummary.availableModels || [])
                .filter((id) => !basePresets.some((p) => p.id === id))
                .map((id) => ({ id, label: `${id} (Khả dụng từ API)` }));
              const presets = [...basePresets, ...discoveredExtras];
              const resolvedSavedModel =
                localSummary.model?.trim() || prov.model || DEFAULT_PROVIDER_MODELS[prov.id];
              const currentModel = draftModels[prov.id]?.trim() || resolvedSavedModel;
              const isCustomModelActive =
                customModelMode[prov.id] || !presets.some((m) => m.id === currentModel);
              const isTestingThis = testingProviderId === prov.id;
              const isLoadingModels = loadingModelsProviderId === prov.id;
              const isTogglingThis = togglingProviderId === prov.id;
              const isEditingKey = !localSummary.hasLocalKey || editingKeyMode[prov.id];
              const isKeyVisible = showKeyInput[prov.id];
              const draftKey = draftKeys[prov.id] || '';
              const feedback = providerFeedback[prov.id];
              const isPrimaryActive = firstPriorityId === prov.id;

            const effectiveEnabled = localSummary.hasLocalKey
              ? localSummary.enabled
              : prov.enabled && localSummary.enabled;

            let effectiveStatus: AiProviderConnectionStatus;
            if (isTestingThis) {
              effectiveStatus = 'checking';
            } else if (!effectiveEnabled && (localSummary.hasLocalKey || prov.configured)) {
              effectiveStatus = 'disabled';
            } else if (localSummary.hasLocalKey) {
              effectiveStatus = localSummary.lastStatus;
            } else if (prov.configured) {
              effectiveStatus =
                prov.connectionStatus === 'not_configured' ? 'configured' : prov.connectionStatus;
            } else {
              effectiveStatus = 'not_configured';
            }

            const statusBadgeClass = (() => {
              switch (effectiveStatus) {
                case 'connected':
                  return 'bg-emerald-100 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800';
                case 'configured':
                case 'ready':
                  return 'bg-[#2F5D50]/10 dark:bg-[#4E9A84]/20 text-[#2F5D50] dark:text-[#7AC4AE] border-[#2F5D50]/25 dark:border-[#4E9A84]/35';
                case 'checking':
                  return 'bg-sky-100 dark:bg-sky-950/50 text-sky-800 dark:text-sky-200 border-sky-200 dark:border-sky-800';
                case 'invalid_api_key':
                case 'model_unavailable':
                  return 'bg-red-100 dark:bg-red-950/50 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800';
                case 'quota_exceeded':
                case 'temporarily_unavailable':
                case 'request_failed':
                  return 'bg-amber-100 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800';
                default:
                  return 'bg-[#F3F2EE] dark:bg-[#232725] text-[#5C615E] dark:text-[#A4A9A5] border-[#E6E4DD] dark:border-[#2A2F2C]';
              }
            })();

            const keyPlaceholder =
              prov.id === 'gemini'
                ? 'Nhập Gemini API key (ví dụ AIza...)'
                : prov.id === 'groq'
                  ? 'Nhập Groq API key (ví dụ gsk_...)'
                  : 'Nhập OpenRouter API key (ví dụ sk-or-v1-...)';

            const canTestProvider =
              !isOffline &&
              !isTestingThis &&
              aiConnectionState !== 'checking' &&
              (Boolean(draftKey.trim()) || localSummary.hasLocalKey || prov.configured);

            return (
              <div
                key={prov.id}
                className="p-4 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] space-y-3 text-xs"
              >
                {/* Card Header: Priority, Provider Name, Status Badge & Enable Toggle */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="px-2 py-0.5 rounded bg-[#2F5D50]/10 dark:bg-[#4E9A84]/15 text-[#2F5D50] dark:text-[#7AC4AE] font-semibold text-[11px] tabular-nums">
                      Ưu tiên #{prov.priority}
                    </span>
                    <span className="font-semibold text-sm text-[#1A1C1B] dark:text-[#F2F1EC]">
                      {prov.name}
                    </span>
                    {isPrimaryActive && (
                      <span className="px-2 py-0.5 rounded bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-[10px] font-semibold">
                        Đang ưu tiên gọi trước
                      </span>
                    )}
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[11px] font-medium inline-flex items-center gap-1 ${statusBadgeClass}`}
                    >
                      {isTestingThis && <Loader2 className="w-3 h-3 animate-spin" />}
                      <span>{providerStatusLabelMap[effectiveStatus]}</span>
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={isTogglingThis}
                      onClick={() => void handleToggleAiProvider(prov.id, !effectiveEnabled)}
                      className={`min-h-[34px] px-3 py-1 rounded-lg border text-xs font-medium disabled:opacity-50 ${
                        effectiveEnabled
                          ? 'border-[#2F5D50]/35 text-[#2F5D50] dark:text-[#7AC4AE] bg-white dark:bg-[#1A1D1B]'
                          : 'border-[#D5D2C8] dark:border-[#3A403C] text-[#5C615E] dark:text-[#A4A9A5]'
                      }`}
                    >
                      {effectiveEnabled ? 'Đang bật' : 'Đã tắt'}
                    </button>
                  </div>
                </div>

                {/* API Key Status & Active Model Summary Row */}
                <div className="space-y-2 min-w-0">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px] text-[#5C615E] dark:text-[#A4A9A5] min-w-0">
                    <span className="flex flex-wrap items-center gap-1.5 min-w-0 font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                      <KeyRound className="w-3.5 h-3.5 shrink-0 text-[#2F5D50] dark:text-[#7AC4AE]" />
                      <span>Trạng thái API Key:</span>
                      {localSummary.hasLocalKey ? (
                        <code className="px-1.5 py-0.5 rounded bg-[#F3F2EE] dark:bg-[#232725] font-mono break-all">
                          Đã lưu ({localSummary.maskedKey})
                        </code>
                      ) : prov.configured ? (
                        <span>Dùng Secret máy chủ</span>
                      ) : (
                        <span>Chưa nhập</span>
                      )}
                    </span>

                    <span className="flex flex-wrap items-center gap-1.5 min-w-0 font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
                      <span>Model đang dùng:</span>
                      <code className="px-1.5 py-0.5 rounded bg-[#F3F2EE] dark:bg-[#232725] font-mono break-all">
                        {resolvedSavedModel}
                      </code>
                    </span>
                  </div>

                  {(localSummary.lastCheckedAt || localSummary.lastSuccessAt) && (
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[#5C615E] dark:text-[#A4A9A5] tabular-nums">
                      {localSummary.lastCheckedAt && (
                        <span>
                          Kiểm tra gần nhất:{' '}
                          {new Date(localSummary.lastCheckedAt).toLocaleTimeString('vi-VN', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      )}
                      {localSummary.lastSuccessAt && (
                        <span>
                          Thành công lúc:{' '}
                          {new Date(localSummary.lastSuccessAt).toLocaleTimeString('vi-VN', {
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                          })}
                        </span>
                      )}
                    </div>
                  )}

                  {isEditingKey ? (
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <div className="relative w-full min-w-0 sm:flex-1 sm:min-w-[220px]">
                        <input
                          type={isKeyVisible ? 'text' : 'password'}
                          value={draftKey}
                          onChange={(e) => {
                            setDraftKeys((prev) => ({ ...prev, [prov.id]: e.target.value }));
                            if (feedback?.type === 'error') {
                              setProviderFeedback((prev) => ({ ...prev, [prov.id]: null }));
                            }
                          }}
                          placeholder={keyPlaceholder}
                          autoComplete="off"
                          spellCheck={false}
                          aria-label={`API key cho ${prov.name}`}
                          className="w-full min-w-0 min-h-[38px] pl-3 pr-10 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-mono focus:outline-none focus:border-[#2F5D50]"
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setShowKeyInput((prev) => ({ ...prev, [prov.id]: !isKeyVisible }))
                          }
                          aria-label={isKeyVisible ? 'Ẩn API key' : 'Hiện API key'}
                          title={isKeyVisible ? 'Ẩn API key' : 'Hiện API key'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-[#5C615E] hover:text-[#1A1C1B] dark:text-[#A4A9A5] dark:hover:text-[#F2F1EC]"
                        >
                          {isKeyVisible ? (
                            <EyeOff className="w-3.5 h-3.5" />
                          ) : (
                            <Eye className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleSaveManualKey(prov.id)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>Lưu</span>
                      </button>

                      <button
                        type="button"
                        disabled={!canTestProvider}
                        onClick={() => void handleTestAiConnection(prov.id)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isTestingThis ? 'animate-spin' : ''}`}
                        />
                        <span>{isTestingThis ? 'Đang kiểm tra...' : 'Kiểm tra kết nối'}</span>
                      </button>

                      {localSummary.hasLocalKey && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingKeyMode((prev) => ({ ...prev, [prov.id]: false }));
                              setDraftKeys((prev) => ({ ...prev, [prov.id]: '' }));
                              setShowKeyInput((prev) => ({ ...prev, [prov.id]: false }));
                            }}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-medium text-[#5C615E] dark:text-[#A4A9A5]"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteManualKey(prov.id)}
                            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-red-50 dark:hover:bg-red-950/30"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Xóa key</span>
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={!canTestProvider}
                        onClick={() => void handleTestAiConnection(prov.id)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${isTestingThis ? 'animate-spin' : ''}`}
                        />
                        <span>{isTestingThis ? 'Đang kiểm tra...' : 'Kiểm tra kết nối'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEditingKeyMode((prev) => ({ ...prev, [prov.id]: true }));
                          setDraftKeys((prev) => ({ ...prev, [prov.id]: '' }));
                          setShowKeyInput((prev) => ({ ...prev, [prov.id]: false }));
                          setProviderFeedback((prev) => ({ ...prev, [prov.id]: null }));
                        }}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium inline-flex items-center gap-1.5"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        <span>Thay thế key</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleDeleteManualKey(prov.id)}
                        className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-red-50 dark:hover:bg-red-950/30"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa key</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Model Selector + Live Discovery + Custom Model ID */}
                <div className="pt-2 border-t border-[#ECEAE3] dark:border-[#242826] space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                    <label
                      htmlFor={`ai-model-${prov.id}`}
                      className="text-[11px] font-medium text-[#5C615E] dark:text-[#A4A9A5] shrink-0"
                    >
                      Model sử dụng:
                    </label>
                    <select
                      id={`ai-model-${prov.id}`}
                      value={isCustomModelActive ? '__custom__' : currentModel}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') {
                          setCustomModelMode((prev) => ({ ...prev, [prov.id]: true }));
                        } else {
                          setCustomModelMode((prev) => ({ ...prev, [prov.id]: false }));
                          handleSaveProviderModel(prov.id, val);
                        }
                      }}
                      className="w-full sm:flex-1 max-w-full min-w-0 min-h-[38px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] text-[#1A1C1B] dark:text-[#F2F1EC] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-mono"
                    >
                      {presets.map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                      <option value="__custom__">Nhập mã model tùy chỉnh...</option>
                    </select>

                    <button
                      type="button"
                      disabled={
                        isOffline ||
                        isLoadingModels ||
                        isTestingThis ||
                        (prov.id !== 'openrouter' &&
                          !draftKey.trim() &&
                          !localSummary.hasLocalKey &&
                          !prov.configured)
                      }
                      onClick={() => void handleDiscoverProviderModels(prov.id)}
                      className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#E6E4DD] dark:border-[#2A2F2C] bg-white dark:bg-[#1A1D1B] text-xs font-medium inline-flex items-center justify-center gap-1.5 shrink-0 disabled:opacity-50"
                      title="Truy vấn danh sách model khả dụng thực tế (không tốn token sinh nội dung)"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isLoadingModels ? 'animate-spin' : ''}`}
                      />
                      <span>
                        {isLoadingModels ? 'Đang tải...' : 'Tải model khả dụng'}
                      </span>
                    </button>
                  </div>

                  {isCustomModelActive && (
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-1.5">
                      <input
                        type="text"
                        value={draftModels[prov.id] ?? currentModel}
                        onChange={(e) =>
                          setDraftModels((prev) => ({ ...prev, [prov.id]: e.target.value }))
                        }
                        placeholder={
                          prov.id === 'openrouter' ? 'vd: vendor/model:free' : 'Nhập ID model'
                        }
                        aria-label={`Mã model tùy chỉnh cho ${prov.name}`}
                        className="w-full sm:flex-1 min-w-0 min-h-[38px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-[#1A1D1B] text-[#1A1C1B] dark:text-[#F2F1EC] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs font-mono"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          handleSaveProviderModel(prov.id, draftModels[prov.id] ?? currentModel)
                        }
                        className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#2F5D50] dark:bg-[#4E9A84] text-white dark:text-[#121413] text-xs font-medium shrink-0"
                      >
                        Đặt model
                      </button>
                    </div>
                  )}
                </div>

                {/* Per-Provider Kết quả kiểm tra kết nối / Lỗi gần nhất */}
                {(feedback || localSummary.lastError || prov.lastError) && (
                  <div
                    className={`p-2.5 rounded-lg border text-[11px] leading-snug space-y-0.5 ${
                      feedback?.type === 'success'
                        ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50 text-emerald-900 dark:text-emerald-200'
                        : feedback?.type === 'info'
                          ? 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900/50 text-sky-900 dark:text-sky-200'
                          : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50 text-amber-900 dark:text-amber-200'
                    }`}
                  >
                    {!feedback && (localSummary.lastError || prov.lastError) && (
                      <p className="font-semibold">Lỗi gần nhất:</p>
                    )}
                    <p className="break-words">{feedback?.message || localSummary.lastError || prov.lastError}</p>
                  </div>
                )}
              </div>
              );
            });
          })()}
        </div>

        {aiTestMessage && (
          <div
            className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
              aiConnectionState === 'connected'
                ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-900/50 text-emerald-900 dark:text-emerald-200'
                : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900/50 text-amber-900 dark:text-amber-200'
            }`}
          >
            {aiConnectionState === 'connected' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{aiTestMessage}</span>
          </div>
        )}

        <div className="p-3.5 rounded-xl bg-[#FAFAF8] dark:bg-[#121413] border border-[#E6E4DD] dark:border-[#2A2F2C] text-xs text-[#5C615E] dark:text-[#A4A9A5] leading-relaxed space-y-1">
          <p className="font-medium text-[#1A1C1B] dark:text-[#F2F1EC]">
            Bảo mật &amp; lưu trữ khóa API:
          </p>
          <p>
            API key cá nhân bạn nhập được lưu riêng trong localStorage trên trình duyệt của thiết bị này, không đồng bộ đám mây và không bao giờ đưa vào tệp sao lưu ZIP, URL hay log. Vì chạy phía trình duyệt, key trên localStorage không được cô lập tuyệt đối như biến môi trường (Secrets) phía máy chủ — không dùng chung thiết bị công cộng với key quan trọng. Khi dùng kèm máy chủ backend và để trống key cá nhân, ứng dụng ưu tiên dùng Secrets máy chủ.
          </p>
        </div>
      </section>

      {/* Thông tin ứng dụng */}
      <section className="bg-white dark:bg-[#1A1D1B] border border-[#E6E4DD] dark:border-[#2A2F2C] rounded-2xl p-5 space-y-3 text-xs text-[#5C615E] dark:text-[#A4A9A5]">
        <div className="flex items-center gap-2 text-[#1A1C1B] dark:text-[#F2F1EC]">
          <Database className="w-4 h-4 text-[#2F5D50] dark:text-[#7AC4AE]" />
          <h2 className="text-base font-semibold">Thông tin ứng dụng</h2>
        </div>
        <p className="tabular-nums">
          Sổ Công Thức · Phiên bản {APP_VERSION} · Schema v{SCHEMA_VERSION} · Trạng thái mạng:{' '}
          {isOffline ? 'Ngoại tuyến (Offline)' : 'Đang trực tuyến'}
        </p>
        <p>
          Hoàn thiện đầy đủ lưu trữ cục bộ IndexedDB, bảo vệ toàn vẹn dữ liệu &amp; Provenance, điều chỉnh khẩu phần &amp; quy đổi đơn vị, trợ lý Gemini AI bảo mật trên máy chủ, nhập công thức từ URL/Văn bản, danh sách mua sắm đa công thức, sao lưu/khôi phục ZIP SHA-256 và ứng dụng web ngoại tuyến PWA.
        </p>
      </section>

      <BackupRestoreModal
        open={restoreModalOpen}
        fileName={restoreFileName}
        validation={restoreValidation}
        isValidating={isValidatingZip}
        progress={restoreProgress}
        restoreResult={restoreResult}
        restoreError={restoreError}
        isRestoring={isRestoring}
        onClose={() => {
          setRestoreModalOpen(false);
          setRestoreValidation(null);
          setRestoreResult(null);
          setRestoreError(null);
        }}
        onConfirmRestore={handleConfirmRestore}
      />

      <ConfirmDialog
        open={confirmClearOpen}
        title="Xóa toàn bộ dữ liệu cục bộ?"
        description="Hành động này sẽ xóa toàn bộ công thức, ảnh, bản nháp và danh sách mua sắm khỏi IndexedDB trên trình duyệt này và không thể hoàn tác."
        confirmLabel="Xóa toàn bộ"
        destructive
        onConfirm={() => {
          setConfirmClearOpen(false);
          void onClearAllData();
        }}
        onCancel={() => setConfirmClearOpen(false)}
      />

      <ConfirmDialog
        open={confirmDeleteOrphansOpen}
        title="Xóa ảnh mồ côi không còn sử dụng?"
        description={`Xác nhận xóa ${integrityReport?.orphanedImageIds.length ?? 0} ảnh không còn được bất kỳ công thức hoặc bản nháp nào tham chiếu. Dữ liệu công thức sẽ không bị ảnh hưởng.`}
        confirmLabel="Xác nhận xóa ảnh mồ côi"
        destructive
        onConfirm={() => {
          setConfirmDeleteOrphansOpen(false);
          void handleDeleteOrphansConfirmed();
        }}
        onCancel={() => setConfirmDeleteOrphansOpen(false)}
      />
    </div>
  );
}
