import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateFullscreenState } from '../fullscreenMonitor.ts';

test('evaluateFullscreenState detects Document Fullscreen API cleanly', () => {
  const res = evaluateFullscreenState({
    fullscreenElement: { nodeName: 'HTML' },
    innerWidth: 1920,
    innerHeight: 1080,
    outerWidth: 1920,
    outerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    displayModeFullscreen: false,
  });

  assert.deepEqual(res, { isFullscreen: true, mode: 'DOCUMENT_FULLSCREEN' });
});

test('evaluateFullscreenState detects F11 browser fullscreen via display-mode media query', () => {
  const res = evaluateFullscreenState({
    fullscreenElement: null,
    innerWidth: 1920,
    innerHeight: 1080,
    outerWidth: 1920,
    outerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    displayModeFullscreen: true,
  });

  assert.deepEqual(res, { isFullscreen: true, mode: 'BROWSER_F11_FULLSCREEN' });
});

test('evaluateFullscreenState rejects maximized or windowed modes as WINDOWED (prevents -20px heuristic false green)', () => {
  // Normal maximized desktop browser with toolbar/taskbar chrome
  const maximized = evaluateFullscreenState({
    fullscreenElement: null,
    innerWidth: 1920,
    innerHeight: 1070,
    outerWidth: 1920,
    outerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    displayModeFullscreen: false,
  });
  assert.deepEqual(maximized, { isFullscreen: false, mode: 'WINDOWED' });

  // Headless browser non-fullscreen viewport matching screen resolution with displayModeFullscreen=false
  const headlessWindowed = evaluateFullscreenState({
    fullscreenElement: null,
    innerWidth: 1280,
    innerHeight: 720,
    outerWidth: 1280,
    outerHeight: 720,
    screenWidth: 1280,
    screenHeight: 720,
    displayModeFullscreen: false,
  });
  assert.deepEqual(headlessWindowed, { isFullscreen: false, mode: 'WINDOWED' });
});

test('evaluateFullscreenState allows strict geometry F11 fallback only when matchMedia is unavailable', () => {
  const res = evaluateFullscreenState({
    fullscreenElement: null,
    innerWidth: 1920,
    innerHeight: 1080,
    outerWidth: 1920,
    outerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    displayModeFullscreen: undefined,
  });
  assert.deepEqual(res, { isFullscreen: true, mode: 'BROWSER_F11_FULLSCREEN' });

  const withToolbar = evaluateFullscreenState({
    fullscreenElement: null,
    innerWidth: 1920,
    innerHeight: 980,
    outerWidth: 1920,
    outerHeight: 1080,
    screenWidth: 1920,
    screenHeight: 1080,
    displayModeFullscreen: undefined,
  });
  assert.deepEqual(withToolbar, { isFullscreen: false, mode: 'WINDOWED' });
});
