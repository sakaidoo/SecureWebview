import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Lock,
  ShieldAlert,
  ShieldCheck,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { ProtectedFileItem } from '../types/files';
import { formatBytes, getFormatLabel } from '../utils/fileIngestion';
import {
  renderPdfDocumentToCanvases,
  renderCodeSliceToCanvas,
  getPdfPageCount,
  renderImageBufferToCanvas,
} from '../utils/canvasRenderers';

interface ProtectedViewerPageProps {
  file: ProtectedFileItem;
  sessionStamp: string;
  onBack: () => void;
}

const LINES_PER_CHUNK = 60;

interface CodeChunkCanvasProps {
  lines: string[];
  startIndex: number;
  extension: string;
  width: number;
  fontSize: number;
  sessionStamp: string;
}

const CodeChunkCanvas: React.FC<CodeChunkCanvasProps> = ({
  lines,
  startIndex,
  extension,
  width,
  fontSize,
  sessionStamp,
}) => {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    renderCodeSliceToCanvas(lines, startIndex, extension, canvas, width, sessionStamp, {
      fontSize,
      lineHeight: Math.round(fontSize * 1.62),
      padding: 20,
      showLineNumbers: true,
      isThumbnail: false,
    });
  }, [lines, startIndex, extension, width, fontSize, sessionStamp]);

  return (
    <canvas
      ref={ref}
      data-protected-canvas="true"
      className="block mx-auto pointer-events-none select-none"
    />
  );
};

export const ProtectedViewerPage: React.FC<ProtectedViewerPageProps> = ({
  file,
  sessionStamp,
  onBack,
}) => {
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfCanvasRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const [zoom, setZoom] = useState(1);
  const [totalPages, setTotalPages] = useState(
    file.category === 'pdf' ? file.pageCount || 0 : 0
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasFocus, setHasFocus] = useState(() =>
    typeof document !== 'undefined' ? document.hasFocus() && !document.hidden : true
  );

  useEffect(() => {
    const onFocus = () => {
      if (!document.hidden) {
        setHasFocus(true);
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const codeChunks = useMemo(() => {
    if (file.category !== 'code' || typeof file.textContent !== 'string') return [];
    const allLines = file.textContent.split(/\r\n|\r|\n/);
    const chunks: { lines: string[]; startIndex: number }[] = [];
    for (let i = 0; i < allLines.length; i += LINES_PER_CHUNK) {
      chunks.push({
        lines: allLines.slice(i, i + LINES_PER_CHUNK),
        startIndex: i,
      });
    }
    return chunks;
  }, [file]);

  useEffect(() => {
    setZoom(1);
    setTotalPages(file.category === 'pdf' ? file.pageCount || 0 : 0);
  }, [file.id, file.category, file.pageCount]);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onBack();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [onBack]);

  useEffect(() => {
    const buffer = file.buffer;
    if (!hasFocus || file.category !== 'pdf' || !buffer || totalPages > 0) return;
    let cancelled = false;

    const loadPageCount = async () => {
      setLoading(true);
      setError(null);
      try {
        const pageCount = await getPdfPageCount(buffer);
        if (!cancelled) setTotalPages(pageCount);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to read PDF pages.');
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void loadPageCount();
    return () => {
      cancelled = true;
    };
  }, [file, totalPages, hasFocus]);

  useEffect(() => {
    if (!hasFocus || file.category !== 'pdf' || !file.buffer || totalPages === 0) return;
    const canvasRefs = pdfCanvasRefs.current.slice(0, totalPages);
    if (canvasRefs.length !== totalPages || canvasRefs.some((canvas) => canvas === null)) {
      return;
    }
    const canvases = canvasRefs.filter(
      (canvas): canvas is HTMLCanvasElement => canvas !== null
    );

    const controller = new AbortController();
    setLoading(true);
    setError(null);

    void renderPdfDocumentToCanvases(
      file.buffer,
      canvases,
      Math.round(780 * zoom),
      sessionStamp,
      controller.signal
    )
      .then((pageCount) => {
        if (!controller.signal.aborted) setTotalPages(pageCount);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to render protected PDF.');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [file, totalPages, zoom, sessionStamp, hasFocus]);

  useEffect(() => {
    if (!hasFocus || file.category === 'pdf' || file.category === 'code') return;
    let cancelled = false;
    const canvas = mainCanvasRef.current;
    if (!canvas) return;

    const draw = async () => {
      setLoading(true);
      setError(null);
      try {
        if (file.category === 'image' && file.buffer) {
          await renderImageBufferToCanvas(
            file.buffer,
            file.mimeType,
            canvas,
            Math.round(920 * zoom),
            Math.round(680 * zoom),
            sessionStamp,
            false
          );
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to render protected asset.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void draw();
    return () => {
      cancelled = true;
    };
  }, [file, zoom, sessionStamp, hasFocus]);

  const codeCanvasWidth = Math.round(860 * zoom);
  const codeFontSize = Math.round(13 * zoom);

  return (
    <div
      data-viewer-surface="true"
      className="min-h-screen flex flex-col bg-slate-950 text-slate-100 protected-surface"
    >
      <div
        data-root-security-guard="true"
        className="fixed inset-0 pointer-events-none z-0"
        aria-hidden="true"
      />

      {/* Dedicated Viewer Page Top Bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-4 px-5 py-3.5 bg-slate-900 border-b border-slate-800 text-slate-100 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 px-3 py-2 text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Vault
          </button>

          <Lock className="w-4 h-4 text-emerald-400 shrink-0" />
          <div className="min-w-0">
            <h1 className="text-sm font-semibold text-white truncate">{file.name}</h1>
            <p className="text-xs text-slate-400 font-mono tabular-nums flex items-center gap-1.5 truncate">
              <span>{getFormatLabel(file.extension, file.category)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(file.sizeBytes)}</span>
              <span aria-hidden="true">·</span>
              <span>Strict Anti-Capture · Crash on Suspicious Activity</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden lg:inline-flex items-center gap-1.5 rounded-full border border-emerald-800/70 bg-emerald-950/60 px-2.5 py-1 text-[11px] font-mono text-emerald-300">
            <ShieldCheck className="w-3.5 h-3.5" />
            Lockdown Active · {sessionStamp}
          </span>

          {file.category === 'pdf' && totalPages > 0 && (
            <span className="hidden sm:inline text-xs text-slate-300 whitespace-nowrap">
              {totalPages} {totalPages === 1 ? 'page' : 'pages'}
            </span>
          )}

          <div className="flex items-center gap-1 bg-slate-800 rounded-lg px-2 py-1 border border-slate-700">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))}
              className="p-1.5 rounded text-slate-200 hover:bg-slate-700 cursor-pointer"
              aria-label="Zoom out"
            >
              <ZoomOut className="w-4 h-4" />
            </button>
            <span className="px-2 text-xs font-mono tabular-nums text-slate-200 whitespace-nowrap">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
              className="p-1.5 rounded text-slate-200 hover:bg-slate-700 cursor-pointer"
              aria-label="Zoom in"
            >
              <ZoomIn className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Protected Canvas Page Body */}
      <main className="relative flex-1 min-h-0 overflow-auto p-6 sm:p-8">
        {!hasFocus ? (
          <div className="mx-auto max-w-md my-16 rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center">
            <ShieldAlert className="w-10 h-10 text-amber-400 mx-auto mb-3" />
            <h2 className="text-base font-semibold text-white">Focus Required to View</h2>
            <p className="mt-2 text-xs text-slate-300 leading-relaxed">
              Protected content is withheld while this tab or window does not have active focus.
              Click below to activate the viewer.
            </p>
            <button
              type="button"
              onClick={() => setHasFocus(true)}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
            >
              Activate Protected Viewer
            </button>
          </div>
        ) : (
          <div className="mx-auto flex w-max min-w-full flex-col items-center gap-5">
            {file.category === 'pdf' ? (
              <div className="flex flex-col items-center gap-5">
                {Array.from({ length: totalPages }, (_, index) => (
                  <div
                    key={`${file.id}-page-${index + 1}`}
                    className="relative overflow-hidden border border-slate-700 bg-white shadow-lg"
                  >
                    <canvas
                      ref={(canvas) => {
                        pdfCanvasRefs.current[index] = canvas;
                      }}
                      data-protected-canvas="true"
                      className="block pointer-events-none select-none"
                    />
                    <div
                      data-security-guard="true"
                      className="absolute inset-0 z-10 bg-transparent"
                      aria-hidden="true"
                    />
                  </div>
                ))}
              </div>
            ) : file.category === 'code' ? (
              <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-slate-900 shadow-none">
                {codeChunks.map((chunk) => (
                  <CodeChunkCanvas
                    key={`${file.id}-${chunk.startIndex}`}
                    lines={chunk.lines}
                    startIndex={chunk.startIndex}
                    extension={file.extension}
                    width={codeCanvasWidth}
                    fontSize={codeFontSize}
                    sessionStamp={sessionStamp}
                  />
                ))}
                <div
                  data-security-guard="true"
                  className="absolute inset-0 z-10 bg-transparent"
                  aria-hidden="true"
                />
              </div>
            ) : (
              <div className="relative rounded-lg overflow-hidden border border-slate-800 bg-slate-900">
                <canvas
                  ref={mainCanvasRef}
                  data-protected-canvas="true"
                  className="block pointer-events-none select-none"
                />
                <div
                  data-security-guard="true"
                  className="absolute inset-0 z-10 bg-transparent"
                  aria-hidden="true"
                />
              </div>
            )}
          </div>
        )}

        {loading && (
          <div className="mt-4 text-center text-xs text-slate-300 font-mono">
            Rasterizing protected canvas...
          </div>
        )}

        {error && (
          <div className="mt-4 mx-auto max-w-xl rounded-lg border border-red-800 bg-red-950/60 px-4 py-3 text-xs text-red-200">
            {error}
          </div>
        )}
      </main>
    </div>
  );
};
