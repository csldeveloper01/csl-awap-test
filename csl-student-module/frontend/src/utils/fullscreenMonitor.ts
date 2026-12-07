export type FullscreenMode = 'DOCUMENT_FULLSCREEN' | 'BROWSER_F11_FULLSCREEN' | 'WINDOWED';

export interface FullscreenMetrics {
  fullscreenElement: unknown;
  webkitFullscreenElement?: unknown;
  mozFullScreenElement?: unknown;
  msFullscreenElement?: unknown;
  innerWidth: number;
  innerHeight: number;
  outerWidth?: number;
  outerHeight?: number;
  screenWidth: number;
  screenHeight: number;
  displayModeFullscreen?: boolean;
}

export interface FullscreenStateEvaluation {
  isFullscreen: boolean;
  mode: FullscreenMode;
}

const F11_GEOMETRY_TOLERANCE_PX = 4;

/**
 * Evaluates whether the assessment window is genuinely in either
 * Fullscreen API mode (`requestFullscreen`) or browser F11 fullscreen mode.
 *
 * Intentionally avoids permissive maximized-window heuristics (`innerHeight >= screen.height - 20`)
 * that can misclassify normal maximized windows as fullscreen.
 */
export function evaluateFullscreenState(metrics: FullscreenMetrics): FullscreenStateEvaluation {
  const hasApiFullscreen = Boolean(
    metrics.fullscreenElement ||
      metrics.webkitFullscreenElement ||
      metrics.mozFullScreenElement ||
      metrics.msFullscreenElement
  );

  if (hasApiFullscreen) {
    return {
      isFullscreen: true,
      mode: 'DOCUMENT_FULLSCREEN',
    };
  }

  // Standard Chromium / Firefox / Edge signal for browser F11 fullscreen mode
  if (metrics.displayModeFullscreen === true) {
    return {
      isFullscreen: true,
      mode: 'BROWSER_F11_FULLSCREEN',
    };
  }

  // Strict chrome-free screen geometry fallback ONLY when display-mode media query is unavailable
  if (
    metrics.displayModeFullscreen === undefined &&
    metrics.screenWidth > 0 &&
    metrics.screenHeight > 0
  ) {
    const matchesScreenDimensions =
      Math.abs(metrics.innerWidth - metrics.screenWidth) <= F11_GEOMETRY_TOLERANCE_PX &&
      Math.abs(metrics.innerHeight - metrics.screenHeight) <= F11_GEOMETRY_TOLERANCE_PX;

    const noBrowserChrome =
      metrics.outerHeight === undefined ||
      metrics.outerHeight <= 0 ||
      (Math.abs(metrics.outerHeight - metrics.innerHeight) <= F11_GEOMETRY_TOLERANCE_PX &&
        Math.abs((metrics.outerWidth ?? metrics.innerWidth) - metrics.innerWidth) <=
          F11_GEOMETRY_TOLERANCE_PX);

    if (matchesScreenDimensions && noBrowserChrome) {
      return {
        isFullscreen: true,
        mode: 'BROWSER_F11_FULLSCREEN',
      };
    }
  }

  return {
    isFullscreen: false,
    mode: 'WINDOWED',
  };
}

/**
 * Reads live DOM/window fullscreen metrics safely in a browser context.
 */
export function readWindowFullscreenMetrics(): FullscreenMetrics {
  const doc = document as Document & {
    webkitFullscreenElement?: Element | null;
    mozFullScreenElement?: Element | null;
    msFullscreenElement?: Element | null;
  };

  let displayModeFullscreen: boolean | undefined;
  try {
    if (typeof window.matchMedia === 'function') {
      displayModeFullscreen = window.matchMedia('(display-mode: fullscreen)').matches;
    }
  } catch {
    displayModeFullscreen = undefined;
  }

  return {
    fullscreenElement: doc.fullscreenElement ?? null,
    webkitFullscreenElement: doc.webkitFullscreenElement ?? null,
    mozFullScreenElement: doc.mozFullScreenElement ?? null,
    msFullscreenElement: doc.msFullscreenElement ?? null,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    screenWidth: window.screen?.width ?? 0,
    screenHeight: window.screen?.height ?? 0,
    displayModeFullscreen,
  };
}
