export function buildGoogleImagesSearchUrl(rawQuery: string): string | null {
  const cleaned = rawQuery.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(cleaned)}`;
}

export function isLikelyIosDevice(
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
  platform = typeof navigator !== 'undefined' ? navigator.platform : '',
  maxTouchPoints = typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0
): boolean {
  if (/iPhone|iPad|iPod/i.test(userAgent)) {
    return true;
  }
  // iPadOS Safari reports MacIntel platform with touch points
  if (platform === 'MacIntel' && maxTouchPoints > 1) {
    return true;
  }
  return false;
}

export interface OpenPhotosAttemptResult {
  attempted: boolean;
  needsManualGuide: boolean;
  cancel: () => void;
}

/**
 * Attempts to open the iPhone Photos app via iOS URL scheme (`photos-redirect://`)
 * without using window.open or leaving the current page.
 * Always falls back cleanly to manual instructions when blocked or unsupported.
 */
export function tryOpenPhotosApp(options?: {
  onNeedManualGuide?: () => void;
  onBackgroundTransition?: () => void;
  timeoutMs?: number;
}): OpenPhotosAttemptResult {
  const timeoutMs = options?.timeoutMs ?? 1200;

  if (typeof document === 'undefined' || !isLikelyIosDevice()) {
    options?.onNeedManualGuide?.();
    return {
      attempted: false,
      needsManualGuide: true,
      cancel: () => {},
    };
  }

  let finished = false;
  let transitioned = false;

  const cleanup = () => {
    finished = true;
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('pagehide', handleTransition);
    window.clearTimeout(timer);
  };

  const handleTransition = () => {
    if (finished) return;
    transitioned = true;
    options?.onBackgroundTransition?.();
    cleanup();
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'hidden') {
      handleTransition();
    }
  };

  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('pagehide', handleTransition);

  const timer = window.setTimeout(() => {
    if (!finished && !transitioned && document.visibilityState !== 'hidden') {
      cleanup();
      options?.onNeedManualGuide?.();
    } else {
      cleanup();
    }
  }, timeoutMs);

  try {
    const link = document.createElement('a');
    link.href = 'photos-redirect://';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch {
    cleanup();
    options?.onNeedManualGuide?.();
    return {
      attempted: false,
      needsManualGuide: true,
      cancel: () => {},
    };
  }

  return {
    attempted: true,
    needsManualGuide: false,
    cancel: cleanup,
  };
}
