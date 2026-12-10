import { SecurityViolation } from '../types/files';

const USERSCRIPT_GLOBALS = [
  'GM_info',
  'GM_xmlhttpRequest',
  'GM_getValue',
  'GM_setValue',
  'GM_addStyle',
  'GM_registerMenuCommand',
  'unsafeWindow',
  'GM',
  'Tampermonkey',
  'Violentmonkey',
];

/**
 * Private WeakSet inaccessible to userscripts or DOM inspection.
 * Allows pdfjs-dist / internal renderers to rasterize without tripping the extraction trap.
 */
const activeInternalRenders = new WeakSet<HTMLCanvasElement>();

let internalClipboardWipeInProgress = false;

export async function withInternalCanvasRender<T>(
  canvas: HTMLCanvasElement,
  fn: () => Promise<T> | T
): Promise<T> {
  activeInternalRenders.add(canvas);
  try {
    return await fn();
  } finally {
    activeInternalRenders.delete(canvas);
  }
}

export interface ProtectionCallbacks {
  strictViewerMode: boolean;
  onViolation: (violation: SecurityViolation) => void;
  onBlockedAction: (message: string) => void;
  onWindowBlurChange: (blurred: boolean) => void;
  onPrintScreenCurtain: () => void;
}

/**
 * Synchronously clears all protected canvases and hides viewer containers in 0ms
 * before React schedules an asynchronous re-render.
 */
export function wipeProtectedDomSynchronously(): void {
  const viewerSurfaces = document.querySelectorAll<HTMLElement>('[data-viewer-surface="true"]');
  viewerSurfaces.forEach((surface) => {
    surface.style.visibility = 'hidden';
    surface.style.opacity = '0';
  });

  const canvases = document.querySelectorAll<HTMLCanvasElement>('canvas[data-protected-canvas="true"]');
  canvases.forEach((canvas) => {
    try {
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }
      canvas.width = 0;
      canvas.height = 0;
      canvas.style.display = 'none';
    } catch {
      // ignore canvas errors during emergency wipe
    }
  });
}

function clearClipboardBestEffort(): void {
  if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
    return;
  }
  internalClipboardWipeInProgress = true;
  navigator.clipboard
    .writeText('')
    .catch(() => {})
    .finally(() => {
      internalClipboardWipeInProgress = false;
    });
}

export function scanForUserscripts(): SecurityViolation | null {
  const win = window as unknown as Record<string, unknown>;
  for (const key of USERSCRIPT_GLOBALS) {
    if (typeof win[key] !== 'undefined') {
      return {
        code: 'USERSCRIPT_DETECTED',
        reason: `Userscript runtime global "${key}" detected in browser environment.`,
        timestamp: Date.now(),
      };
    }
  }

  const suspiciousScripts = document.querySelectorAll(
    'script[data-userscript], script[src^="chrome-extension://"], script[src^="moz-extension://"], script[src^="safari-extension://"]'
  );
  if (suspiciousScripts.length > 0) {
    return {
      code: 'USERSCRIPT_DETECTED',
      reason: 'Unauthorized browser extension or userscript node detected in DOM.',
      timestamp: Date.now(),
    };
  }

  return null;
}

function isProtectedCanvasSource(source: unknown): boolean {
  return (
    typeof HTMLCanvasElement !== 'undefined' &&
    source instanceof HTMLCanvasElement &&
    source.dataset.protectedCanvas === 'true' &&
    !activeInternalRenders.has(source)
  );
}

function hasScreenCaptureConstraint(constraints: MediaStreamConstraints | undefined): boolean {
  if (!constraints || typeof constraints.video !== 'object' || constraints.video === null) {
    return false;
  }
  const serialized = JSON.stringify(constraints.video).toLowerCase();
  return (
    serialized.includes('chromemediasource') ||
    serialized.includes('mediasource') ||
    serialized.includes('displaysurface') ||
    serialized.includes('logicalsurface')
  );
}

export function installProtectionEngine(callbacks: ProtectionCallbacks): () => void {
  let disposed = false;
  const { strictViewerMode } = callbacks;

  const triggerViolation = (violation: SecurityViolation) => {
    if (disposed) return;
    disposed = true;
    wipeProtectedDomSynchronously();
    callbacks.onViolation(violation);
  };

  // 1. Initial userscript scan
  const initialHit = scanForUserscripts();
  if (initialHit) {
    triggerViolation(initialHit);
    return () => {
      disposed = true;
    };
  }

  // 2. Wrap Canvas & Bitmap extraction APIs on protected canvases
  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  const origToBlob = HTMLCanvasElement.prototype.toBlob;
  const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  const origDrawImage = CanvasRenderingContext2D.prototype.drawImage;
  const origCreateImageBitmap =
    typeof window.createImageBitmap === 'function' ? window.createImageBitmap.bind(window) : null;

  const canvasProto = HTMLCanvasElement.prototype as HTMLCanvasElement & {
    captureStream?: (frameRequestRate?: number) => MediaStream;
    mozCaptureStream?: (frameRequestRate?: number) => MediaStream;
    transferControlToOffscreen?: () => OffscreenCanvas;
  };
  const origCaptureStream =
    typeof canvasProto.captureStream === 'function' ? canvasProto.captureStream : null;
  const origMozCaptureStream =
    typeof canvasProto.mozCaptureStream === 'function' ? canvasProto.mozCaptureStream : null;
  const origTransferOffscreen =
    typeof canvasProto.transferControlToOffscreen === 'function'
      ? canvasProto.transferControlToOffscreen
      : null;

  HTMLCanvasElement.prototype.toDataURL = function (
    this: HTMLCanvasElement,
    ...args: Parameters<HTMLCanvasElement['toDataURL']>
  ) {
    if (this.dataset.protectedCanvas === 'true' && !activeInternalRenders.has(this)) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted to export pixels from a protected canvas via toDataURL().',
        timestamp: Date.now(),
      });
      return 'data:,';
    }
    return origToDataURL.apply(this, args);
  };

  HTMLCanvasElement.prototype.toBlob = function (
    this: HTMLCanvasElement,
    callback: BlobCallback,
    ...rest: [type?: string, quality?: number]
  ) {
    if (this.dataset.protectedCanvas === 'true' && !activeInternalRenders.has(this)) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted to extract a protected canvas via toBlob().',
        timestamp: Date.now(),
      });
      callback(null);
      return;
    }
    return origToBlob.apply(this, [callback, ...rest]);
  };

  CanvasRenderingContext2D.prototype.getImageData = function (
    this: CanvasRenderingContext2D,
    ...args: Parameters<CanvasRenderingContext2D['getImageData']>
  ) {
    if (
      this.canvas &&
      this.canvas.dataset.protectedCanvas === 'true' &&
      !activeInternalRenders.has(this.canvas)
    ) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted raw pixel read via getImageData() on a protected canvas.',
        timestamp: Date.now(),
      });
      return new ImageData(1, 1);
    }
    return origGetImageData.apply(this, args);
  };

  CanvasRenderingContext2D.prototype.drawImage = (function (
    this: CanvasRenderingContext2D,
    ...args: unknown[]
  ) {
    if (isProtectedCanvasSource(args[0])) {
      triggerViolation({
        code: 'CANVAS_EXTRACTION',
        reason: 'Attempted to clone a protected canvas onto another canvas via drawImage().',
        timestamp: Date.now(),
      });
      return;
    }
    return (origDrawImage as (...a: unknown[]) => void).apply(this, args);
  }) as CanvasRenderingContext2D['drawImage'];

  if (origCreateImageBitmap) {
    window.createImageBitmap = (async (
      image: ImageBitmapSource,
      ...rest: unknown[]
    ): Promise<ImageBitmap> => {
      if (isProtectedCanvasSource(image)) {
        triggerViolation({
          code: 'CANVAS_EXTRACTION',
          reason: 'Attempted to copy a protected canvas via createImageBitmap().',
          timestamp: Date.now(),
        });
        throw new DOMException('Protected canvas extraction is disabled.', 'SecurityError');
      }
      return (origCreateImageBitmap as (...a: unknown[]) => Promise<ImageBitmap>)(image, ...rest);
    }) as typeof window.createImageBitmap;
  }

  if (origTransferOffscreen) {
    canvasProto.transferControlToOffscreen = function (this: HTMLCanvasElement) {
      if (this.dataset.protectedCanvas === 'true') {
        triggerViolation({
          code: 'CANVAS_EXTRACTION',
          reason: 'Attempted offscreen control transfer on a protected canvas.',
          timestamp: Date.now(),
        });
        throw new DOMException('Protected canvas transfer is disabled.', 'SecurityError');
      }
      return origTransferOffscreen.apply(this);
    };
  }

  // 3. Intercept Screen Capture, Stream Capture & Recording APIs
  if (origCaptureStream) {
    canvasProto.captureStream = function (this: HTMLCanvasElement, ...args: [number?]) {
      if (this.dataset.protectedCanvas === 'true' || strictViewerMode) {
        triggerViolation({
          code: 'SCREEN_CAPTURE_API',
          reason: 'Attempted live video stream capture via canvas.captureStream().',
          timestamp: Date.now(),
        });
        throw new DOMException('Canvas stream recording is disabled.', 'NotAllowedError');
      }
      return origCaptureStream.apply(this, args);
    };
  }

  if (origMozCaptureStream) {
    canvasProto.mozCaptureStream = function (this: HTMLCanvasElement, ...args: [number?]) {
      if (this.dataset.protectedCanvas === 'true' || strictViewerMode) {
        triggerViolation({
          code: 'SCREEN_CAPTURE_API',
          reason: 'Attempted live video stream capture via mozCaptureStream().',
          timestamp: Date.now(),
        });
        throw new DOMException('Canvas stream recording is disabled.', 'NotAllowedError');
      }
      return origMozCaptureStream.apply(this, args);
    };
  }

  let origGetDisplayMedia: MediaDevices['getDisplayMedia'] | null = null;
  let origGetUserMedia: MediaDevices['getUserMedia'] | null = null;
  if (navigator.mediaDevices) {
    if (typeof navigator.mediaDevices.getDisplayMedia === 'function') {
      origGetDisplayMedia = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      try {
        navigator.mediaDevices.getDisplayMedia = async () => {
          triggerViolation({
            code: 'SCREEN_CAPTURE_API',
            reason: 'Screen recording / getDisplayMedia() capture attempt detected.',
            timestamp: Date.now(),
          });
          throw new DOMException('Screen capture is disabled in SecureWebview.', 'NotAllowedError');
        };
      } catch {
        // Ignore if property is read-only
      }
    }

    if (typeof navigator.mediaDevices.getUserMedia === 'function') {
      origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      try {
        navigator.mediaDevices.getUserMedia = async (constraints) => {
          if (strictViewerMode || hasScreenCaptureConstraint(constraints)) {
            triggerViolation({
              code: 'SCREEN_CAPTURE_API',
              reason: 'Media / screen capture stream request blocked in Protected Viewer.',
              timestamp: Date.now(),
            });
            throw new DOMException('Media capture is disabled in Protected Viewer.', 'NotAllowedError');
          }
          return origGetUserMedia!(constraints);
        };
      } catch {
        // Ignore if property is read-only
      }
    }
  }

  const OrigMediaRecorder = typeof window.MediaRecorder !== 'undefined' ? window.MediaRecorder : null;
  if (OrigMediaRecorder && strictViewerMode) {
    try {
      const GuardedMediaRecorder = new Proxy(OrigMediaRecorder, {
        construct() {
          triggerViolation({
            code: 'SCREEN_CAPTURE_API',
            reason: 'MediaRecorder instantiation detected while viewing protected content.',
            timestamp: Date.now(),
          });
          throw new DOMException('Media recording is disabled in Protected Viewer.', 'NotAllowedError');
        },
      });
      window.MediaRecorder = GuardedMediaRecorder;
    } catch {
      // Ignore if MediaRecorder is non-configurable
    }
  }

  // Wrap Clipboard API & window.print & Selection APIs in strict viewer mode
  const origClipboardWriteText =
    typeof Clipboard !== 'undefined' && Clipboard.prototype.writeText
      ? Clipboard.prototype.writeText
      : null;
  const origClipboardWrite =
    typeof Clipboard !== 'undefined' && Clipboard.prototype.write
      ? Clipboard.prototype.write
      : null;
  const origClipboardReadText =
    typeof Clipboard !== 'undefined' && Clipboard.prototype.readText
      ? Clipboard.prototype.readText
      : null;
  const origClipboardRead =
    typeof Clipboard !== 'undefined' && Clipboard.prototype.read
      ? Clipboard.prototype.read
      : null;
  const origWindowPrint = typeof window.print === 'function' ? window.print.bind(window) : null;
  const origSelectionAddRange =
    typeof Selection !== 'undefined' && Selection.prototype.addRange
      ? Selection.prototype.addRange
      : null;
  const origSelectionSelectAll =
    typeof Selection !== 'undefined' && Selection.prototype.selectAllChildren
      ? Selection.prototype.selectAllChildren
      : null;
  const origExecCommand =
    typeof document.execCommand === 'function' ? document.execCommand.bind(document) : null;

  if (strictViewerMode) {
    if (origClipboardWriteText) {
      Clipboard.prototype.writeText = function (this: Clipboard, text: string) {
        if (!internalClipboardWipeInProgress) {
          triggerViolation({
            code: 'COPY_ATTEMPT',
            reason: 'Programmatic clipboard writeText() blocked in Protected Viewer.',
            timestamp: Date.now(),
          });
          return Promise.reject(new DOMException('Clipboard access denied.', 'NotAllowedError'));
        }
        return origClipboardWriteText.call(this, text);
      };
    }
    if (origClipboardWrite) {
      Clipboard.prototype.write = function (this: Clipboard) {
        triggerViolation({
          code: 'COPY_ATTEMPT',
          reason: 'Programmatic clipboard write() blocked in Protected Viewer.',
          timestamp: Date.now(),
        });
        return Promise.reject(new DOMException('Clipboard access denied.', 'NotAllowedError'));
      };
    }
    if (origClipboardReadText) {
      Clipboard.prototype.readText = function (this: Clipboard) {
        triggerViolation({
          code: 'COPY_ATTEMPT',
          reason: 'Programmatic clipboard readText() blocked in Protected Viewer.',
          timestamp: Date.now(),
        });
        return Promise.reject(new DOMException('Clipboard access denied.', 'NotAllowedError'));
      };
    }
    if (origClipboardRead) {
      Clipboard.prototype.read = function (this: Clipboard) {
        triggerViolation({
          code: 'COPY_ATTEMPT',
          reason: 'Programmatic clipboard read() blocked in Protected Viewer.',
          timestamp: Date.now(),
        });
        return Promise.reject(new DOMException('Clipboard access denied.', 'NotAllowedError'));
      };
    }

    if (origWindowPrint) {
      window.print = () => {
        triggerViolation({
          code: 'PRINT_ATTEMPT',
          reason: 'Print invocation detected in Protected Viewer.',
          timestamp: Date.now(),
        });
      };
    }

    if (origSelectionAddRange) {
      Selection.prototype.addRange = function (this: Selection, range: Range) {
        triggerViolation({
          code: 'TEXT_SELECTION_ATTEMPT',
          reason: 'Programmatic selection addRange() blocked in Protected Viewer.',
          timestamp: Date.now(),
        });
        return origSelectionAddRange.call(this, range);
      };
    }

    if (origSelectionSelectAll) {
      Selection.prototype.selectAllChildren = function (this: Selection, node: Node) {
        triggerViolation({
          code: 'TEXT_SELECTION_ATTEMPT',
          reason: 'Programmatic selectAllChildren() blocked in Protected Viewer.',
          timestamp: Date.now(),
        });
        return origSelectionSelectAll.call(this, node);
      };
    }

    if (origExecCommand) {
      document.execCommand = (commandId: string, showUI?: boolean, value?: string) => {
        const lower = commandId.toLowerCase();
        if (['copy', 'cut', 'selectall', 'print', 'saveas'].includes(lower)) {
          triggerViolation({
            code: 'COPY_ATTEMPT',
            reason: `Blocked document.execCommand("${commandId}") in Protected Viewer.`,
            timestamp: Date.now(),
          });
          return false;
        }
        return origExecCommand(commandId, showUI, value);
      };
    }
  }

  // 4. DOM Mutation & Tamper Observer
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLScriptElement) {
            const src = node.getAttribute('src') || '';
            const isLocalModule =
              src.startsWith('/src/') ||
              src.startsWith('/assets/') ||
              src.startsWith('/@') ||
              src.startsWith('/node_modules/') ||
              src.startsWith('/SecureWebview/assets/');
            if (!isLocalModule) {
              triggerViolation({
                code: 'USERSCRIPT_DETECTED',
                reason: `Runtime script injection blocked (${src || 'inline script'}).`,
                timestamp: Date.now(),
              });
            }
          } else if (node instanceof HTMLStyleElement) {
            const css = node.textContent || '';
            if (/user-select\s*:\s*(text|all|auto)/i.test(css)) {
              triggerViolation({
                code: 'DOM_TAMPERING',
                reason: 'Injected stylesheet attempting to re-enable text selection.',
                timestamp: Date.now(),
              });
            }
          } else if (strictViewerMode && node instanceof HTMLIFrameElement) {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Unauthorized iframe injection detected in Protected Viewer.',
              timestamp: Date.now(),
            });
          }
        });

        mutation.removedNodes.forEach((node) => {
          if (
            node instanceof HTMLElement &&
            (node.dataset.rootSecurityGuard === 'true' || node.dataset.securityGuard === 'true') &&
            !disposed
          ) {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Security guard element was removed from the DOM.',
              timestamp: Date.now(),
            });
          }
        });
      }

      if (mutation.type === 'attributes' && mutation.target instanceof HTMLElement) {
        const el = mutation.target;
        if (el.dataset.securityGuard === 'true' || el.dataset.rootSecurityGuard === 'true') {
          const computed = window.getComputedStyle(el);
          if (
            computed.display === 'none' ||
            computed.visibility === 'hidden' ||
            parseFloat(computed.opacity) < 0.05
          ) {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Security overlay attributes were altered to hide protection.',
              timestamp: Date.now(),
            });
          }
        }
        if (el.classList.contains('protected-surface')) {
          const us = window.getComputedStyle(el).userSelect;
          if (us === 'text' || us === 'all') {
            triggerViolation({
              code: 'DOM_TAMPERING',
              reason: 'Text selection protection style was overridden on protected surface.',
              timestamp: Date.now(),
            });
          }
        }
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'hidden', 'data-security-guard', 'data-root-security-guard'],
  });

  // 5. DevTools Debugger timing probe (strict viewer mode) + periodic userscript scan
  const checkDevToolsDebugger = () => {
    if (!strictViewerMode || disposed) return;
    const t0 = performance.now();
    // eslint-disable-next-line no-debugger
    debugger;
    if (performance.now() - t0 > 80) {
      triggerViolation({
        code: 'DEVTOOLS_ATTEMPT',
        reason: 'Developer Tools debugger pause detected on Protected Viewer.',
        timestamp: Date.now(),
      });
    }
  };

  let devToolsInitTimer: number | null = null;
  if (strictViewerMode) {
    devToolsInitTimer = window.setTimeout(() => {
      checkDevToolsDebugger();
    }, 60);
  }

  const intervalId = window.setInterval(() => {
    const hit = scanForUserscripts();
    if (hit) {
      triggerViolation(hit);
    }
  }, 1000);

  // 6. Block Copy, Cut, Context Menu, Selection, Drag, Print
  const handleContextMenu = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    if (strictViewerMode) {
      triggerViolation({
        code: 'COPY_ATTEMPT',
        reason: 'Context menu / right-click inspection attempt detected on Viewer page.',
        timestamp: Date.now(),
      });
      return;
    }
    callbacks.onBlockedAction('Right-click context menu is disabled in Protected View.');
  };

  const handleCopy = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    clearClipboardBestEffort();
    if (strictViewerMode) {
      triggerViolation({
        code: 'COPY_ATTEMPT',
        reason: 'Copy attempt detected on Protected Viewer page.',
        timestamp: Date.now(),
      });
      return;
    }
    callbacks.onBlockedAction('Copying content is disabled.');
  };

  const handleCut = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    clearClipboardBestEffort();
    if (strictViewerMode) {
      triggerViolation({
        code: 'COPY_ATTEMPT',
        reason: 'Cut attempt detected on Protected Viewer page.',
        timestamp: Date.now(),
      });
      return;
    }
    callbacks.onBlockedAction('Cutting content is disabled.');
  };

  const handleDragStart = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    if (strictViewerMode) {
      triggerViolation({
        code: 'COPY_ATTEMPT',
        reason: 'Asset drag attempt detected on Protected Viewer page.',
        timestamp: Date.now(),
      });
      return;
    }
    callbacks.onBlockedAction('Dragging protected assets is disabled.');
  };

  const handleSelectStart = (e: Event) => {
    const target = e.target as HTMLElement | null;
    if (!strictViewerMode && target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  const handleSelectionChange = () => {
    if (!strictViewerMode) return;
    const sel = window.getSelection();
    if (sel && (!sel.isCollapsed || sel.toString().trim().length > 0)) {
      sel.removeAllRanges();
      triggerViolation({
        code: 'TEXT_SELECTION_ATTEMPT',
        reason: 'Text selection activity detected on Protected Viewer page.',
        timestamp: Date.now(),
      });
    }
  };

  const handleBeforePrint = (e: Event) => {
    e.preventDefault();
    if (strictViewerMode) {
      triggerViolation({
        code: 'PRINT_ATTEMPT',
        reason: 'Print / Print-to-PDF attempt detected on Protected Viewer page.',
        timestamp: Date.now(),
      });
      return;
    }
    callbacks.onBlockedAction('Printing and Print-to-PDF are disabled.');
  };

  const printMediaQuery = window.matchMedia ? window.matchMedia('print') : null;
  const handlePrintMediaChange = (e: MediaQueryListEvent) => {
    if (e.matches && strictViewerMode) {
      triggerViolation({
        code: 'PRINT_ATTEMPT',
        reason: 'Print media query activated on Protected Viewer page.',
        timestamp: Date.now(),
      });
    }
  };
  if (printMediaQuery && typeof printMediaQuery.addEventListener === 'function') {
    printMediaQuery.addEventListener('change', handlePrintMediaChange);
  }

  // 7. Keyboard shortcut & screenshot / recording / DevTools detection
  const handleKeyDown = (e: KeyboardEvent) => {
    const key = e.key.toLowerCase();
    const ctrlOrMeta = e.ctrlKey || e.metaKey;

    // DevTools shortcuts -> immediate crash
    if (
      e.key === 'F12' ||
      (ctrlOrMeta && e.shiftKey && ['i', 'j', 'c', 'k', 'm', 'e'].includes(key)) ||
      (e.metaKey && e.altKey && ['i', 'j', 'c', 'k'].includes(key))
    ) {
      e.preventDefault();
      e.stopPropagation();
      triggerViolation({
        code: 'DEVTOOLS_ATTEMPT',
        reason: 'Developer inspector shortcut detected while viewing protected content.',
        timestamp: Date.now(),
      });
      return;
    }

    // PrintScreen or OS screenshot / recording combos
    const isScreenshotKey =
      e.key === 'PrintScreen' ||
      e.code === 'PrintScreen' ||
      e.keyCode === 44 ||
      (e.metaKey && e.shiftKey && ['3', '4', '5', '6', 's'].includes(key)) ||
      (e.ctrlKey && e.shiftKey && key === 's') ||
      (e.ctrlKey && e.altKey && key === 's');

    const isScreenRecordKey =
      (e.metaKey && e.altKey && key === 'r') ||
      (e.metaKey && key === 'g');

    if (isScreenshotKey || isScreenRecordKey) {
      e.preventDefault();
      e.stopPropagation();
      clearClipboardBestEffort();
      if (strictViewerMode) {
        triggerViolation({
          code: isScreenRecordKey ? 'SCREEN_CAPTURE_API' : 'SCREENSHOT_ATTEMPT',
          reason: isScreenRecordKey
            ? 'Screen recording shortcut detected on Protected Viewer page.'
            : 'Screenshot capture shortcut detected on Protected Viewer page.',
          timestamp: Date.now(),
        });
        return;
      }
      callbacks.onPrintScreenCurtain();
      callbacks.onBlockedAction('Screenshot capture attempt blocked. Viewport obscured.');
      return;
    }

    // Save / Print / View Source / Copy / Cut
    if (ctrlOrMeta && ['s', 'p', 'u', 'c', 'x'].includes(key)) {
      e.preventDefault();
      e.stopPropagation();
      if (strictViewerMode) {
        clearClipboardBestEffort();
        const reasons: Record<string, string> = {
          s: 'File save shortcut (Ctrl/Cmd+S) detected on Protected Viewer page.',
          p: 'Print shortcut (Ctrl/Cmd+P) detected on Protected Viewer page.',
          u: 'View source shortcut (Ctrl/Cmd+U) detected on Protected Viewer page.',
          c: 'Copy shortcut (Ctrl/Cmd+C) detected on Protected Viewer page.',
          x: 'Cut shortcut (Ctrl/Cmd+X) detected on Protected Viewer page.',
        };
        triggerViolation({
          code: key === 'p' ? 'PRINT_ATTEMPT' : 'COPY_ATTEMPT',
          reason: reasons[key] || 'Restricted shortcut detected on Protected Viewer page.',
          timestamp: Date.now(),
        });
        return;
      }
      const messages: Record<string, string> = {
        s: 'Saving files is disabled in Protected View.',
        p: 'Printing is disabled in Protected View.',
        u: 'Source inspection is disabled in Protected View.',
        c: 'Copying content is disabled in Protected View.',
        x: 'Cutting content is disabled in Protected View.',
      };
      callbacks.onBlockedAction(messages[key] || 'Action disabled in Protected View.');
      return;
    }

    if (ctrlOrMeta && key === 'a') {
      const target = e.target as HTMLElement | null;
      if (strictViewerMode || !target || (target.tagName !== 'INPUT' && target.tagName !== 'TEXTAREA')) {
        e.preventDefault();
        e.stopPropagation();
        if (strictViewerMode) {
          triggerViolation({
            code: 'TEXT_SELECTION_ATTEMPT',
            reason: 'Select All shortcut (Ctrl/Cmd+A) detected on Protected Viewer page.',
            timestamp: Date.now(),
          });
          return;
        }
        callbacks.onBlockedAction('Text selection is disabled in Protected View.');
      }
    }
  };

  const handleKeyUp = (e: KeyboardEvent) => {
    if (e.key === 'PrintScreen' || e.code === 'PrintScreen' || e.keyCode === 44) {
      clearClipboardBestEffort();
      if (strictViewerMode) {
        triggerViolation({
          code: 'SCREENSHOT_ATTEMPT',
          reason: 'PrintScreen key release detected on Protected Viewer page.',
          timestamp: Date.now(),
        });
        return;
      }
      callbacks.onPrintScreenCurtain();
      callbacks.onBlockedAction('Screenshot key intercepted. Viewport temporarily obscured.');
    }
  };

  // 8. Focus & Visibility Monitoring
  let focusArmed = false;
  let armTimer: number | null = null;
  if (strictViewerMode && document.hasFocus() && !document.hidden) {
    armTimer = window.setTimeout(() => {
      focusArmed = true;
    }, 80);
  }

  const handleVisibility = () => {
    if (strictViewerMode) {
      if (document.hidden && focusArmed) {
        triggerViolation({
          code: 'FOCUS_LOST',
          reason: 'Tab switch or page visibility loss detected while viewing protected content.',
          timestamp: Date.now(),
        });
      }
      return;
    }
    callbacks.onWindowBlurChange(document.hidden);
  };

  const handleBlur = () => {
    if (strictViewerMode) {
      if (focusArmed) {
        triggerViolation({
          code: 'FOCUS_LOST',
          reason:
            'Window focus lost (possible screenshot overlay, screen recorder, or external app switch).',
          timestamp: Date.now(),
        });
      }
      return;
    }
    callbacks.onWindowBlurChange(true);
  };

  const handleFocus = () => {
    if (strictViewerMode) {
      if (!focusArmed && !document.hidden) {
        if (armTimer) window.clearTimeout(armTimer);
        armTimer = window.setTimeout(() => {
          focusArmed = true;
        }, 80);
      }
      callbacks.onWindowBlurChange(false);
      return;
    }
    if (!document.hidden) {
      callbacks.onWindowBlurChange(false);
    }
  };

  const handleResize = () => {
    if (strictViewerMode) {
      checkDevToolsDebugger();
    }
  };

  document.addEventListener('contextmenu', handleContextMenu, true);
  document.addEventListener('copy', handleCopy, true);
  document.addEventListener('cut', handleCut, true);
  document.addEventListener('dragstart', handleDragStart, true);
  document.addEventListener('selectstart', handleSelectStart, true);
  document.addEventListener('selectionchange', handleSelectionChange, true);
  window.addEventListener('beforeprint', handleBeforePrint, true);
  window.addEventListener('keydown', handleKeyDown, true);
  window.addEventListener('keyup', handleKeyUp, true);
  document.addEventListener('visibilitychange', handleVisibility);
  window.addEventListener('blur', handleBlur);
  window.addEventListener('focus', handleFocus);
  window.addEventListener('resize', handleResize);

  return () => {
    disposed = true;
    if (armTimer) window.clearTimeout(armTimer);
    if (devToolsInitTimer) window.clearTimeout(devToolsInitTimer);
    observer.disconnect();
    window.clearInterval(intervalId);

    HTMLCanvasElement.prototype.toDataURL = origToDataURL;
    HTMLCanvasElement.prototype.toBlob = origToBlob;
    CanvasRenderingContext2D.prototype.getImageData = origGetImageData;
    CanvasRenderingContext2D.prototype.drawImage = origDrawImage;
    if (origCreateImageBitmap) {
      window.createImageBitmap = origCreateImageBitmap;
    }
    if (origTransferOffscreen) {
      canvasProto.transferControlToOffscreen = origTransferOffscreen;
    }
    if (origCaptureStream) {
      canvasProto.captureStream = origCaptureStream;
    }
    if (origMozCaptureStream) {
      canvasProto.mozCaptureStream = origMozCaptureStream;
    }

    if (navigator.mediaDevices) {
      if (origGetDisplayMedia) {
        try {
          navigator.mediaDevices.getDisplayMedia = origGetDisplayMedia;
        } catch {
          // ignore
        }
      }
      if (origGetUserMedia) {
        try {
          navigator.mediaDevices.getUserMedia = origGetUserMedia;
        } catch {
          // ignore
        }
      }
    }

    if (OrigMediaRecorder && strictViewerMode) {
      try {
        window.MediaRecorder = OrigMediaRecorder;
      } catch {
        // ignore
      }
    }

    if (strictViewerMode) {
      if (origClipboardWriteText) Clipboard.prototype.writeText = origClipboardWriteText;
      if (origClipboardWrite) Clipboard.prototype.write = origClipboardWrite;
      if (origClipboardReadText) Clipboard.prototype.readText = origClipboardReadText;
      if (origClipboardRead) Clipboard.prototype.read = origClipboardRead;
      if (origWindowPrint) window.print = origWindowPrint;
      if (origSelectionAddRange) Selection.prototype.addRange = origSelectionAddRange;
      if (origSelectionSelectAll) Selection.prototype.selectAllChildren = origSelectionSelectAll;
      if (origExecCommand) document.execCommand = origExecCommand;
    }

    if (printMediaQuery && typeof printMediaQuery.removeEventListener === 'function') {
      printMediaQuery.removeEventListener('change', handlePrintMediaChange);
    }

    document.removeEventListener('contextmenu', handleContextMenu, true);
    document.removeEventListener('copy', handleCopy, true);
    document.removeEventListener('cut', handleCut, true);
    document.removeEventListener('dragstart', handleDragStart, true);
    document.removeEventListener('selectstart', handleSelectStart, true);
    document.removeEventListener('selectionchange', handleSelectionChange, true);
    window.removeEventListener('beforeprint', handleBeforePrint, true);
    window.removeEventListener('keydown', handleKeyDown, true);
    window.removeEventListener('keyup', handleKeyUp, true);
    document.removeEventListener('visibilitychange', handleVisibility);
    window.removeEventListener('blur', handleBlur);
    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('resize', handleResize);
  };
}
