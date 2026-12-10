import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Eye, FileCode2, FileImage, FileText, Link2, Trash2 } from 'lucide-react';
import { ProtectedFileItem } from '../types/files';
import { formatBytes, getFormatLabel } from '../utils/fileIngestion';
import { createShareLink } from '../utils/shareLinks';
import {
  renderCodeSliceToCanvas,
  renderImageBufferToCanvas,
  renderPdfPageToCanvas,
} from '../utils/canvasRenderers';

interface FileGridCardProps {
  file: ProtectedFileItem;
  sessionStamp: string;
  onOpen: (file: ProtectedFileItem) => void;
  onRemove: (id: string) => void;
  onUpdatePageCount: (id: string, pageCount: number) => void;
}

export const FileGridCard: React.FC<FileGridCardProps> = ({
  file,
  sessionStamp,
  onOpen,
  onRemove,
  onUpdatePageCount,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [isRendering, setIsRendering] = useState(true);
  const [isGeneratingLink, setIsGeneratingLink] = useState(false);
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [shareError, setShareError] = useState<string | null>(null);
  const [linkCopied, setLinkCopied] = useState(false);

  const handleGenerateLink = async () => {
    setIsGeneratingLink(true);
    setShareError(null);
    setShareUrl(null);
    setLinkCopied(false);
    try {
      setShareUrl(await createShareLink(file));
    } catch (error) {
      setShareError(error instanceof Error ? error.message : 'Unable to generate a share link.');
    } finally {
      setIsGeneratingLink(false);
    }
  };

  const handleCopyLink = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setLinkCopied(true);
    } catch {
      setShareError('Could not access the clipboard. Copy the link from the field.');
    }
  };

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const renderPreview = async () => {
      setIsRendering(true);
      setPreviewError(null);
      try {
        if (file.category === 'pdf' && file.buffer) {
          const result = await renderPdfPageToCanvas(
            file.buffer,
            canvas,
            1,
            340,
            sessionStamp,
            true
          );
          if (!cancelled && result.totalPages !== file.pageCount) {
            onUpdatePageCount(file.id, result.totalPages);
          }
        } else if (file.category === 'image' && file.buffer) {
          await renderImageBufferToCanvas(
            file.buffer,
            file.mimeType,
            canvas,
            340,
            210,
            sessionStamp,
            true
          );
        } else if (file.category === 'code' && typeof file.textContent === 'string') {
          const lines = file.textContent.split(/\r\n|\r|\n/).slice(0, 11);
          renderCodeSliceToCanvas(lines, 0, file.extension, canvas, 340, sessionStamp, {
            fontSize: 11,
            lineHeight: 17,
            padding: 12,
            showLineNumbers: true,
            isThumbnail: true,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewError(err instanceof Error ? err.message : 'Preview unavailable');
        }
      } finally {
        if (!cancelled) {
          setIsRendering(false);
        }
      }
    };

    renderPreview();
    return () => {
      cancelled = true;
    };
  }, [file, sessionStamp, onUpdatePageCount]);

  const CategoryIcon =
    file.category === 'pdf'
      ? FileText
      : file.category === 'image'
        ? FileImage
        : FileCode2;

  const detailStat =
    file.category === 'pdf' && file.pageCount
      ? `${file.pageCount} ${file.pageCount === 1 ? 'page' : 'pages'}`
      : file.category === 'code' && file.lineCount
        ? `${file.lineCount} lines`
        : `.${file.extension}`;

  return (
    <article className="group flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden transition-colors hover:border-slate-300">
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpen(file)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpen(file);
          }
        }}
        className="relative h-48 bg-slate-900 flex items-center justify-center overflow-hidden cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-blue-600"
        aria-label={`Open ${file.name} in protected view`}
      >
        <canvas
          ref={canvasRef}
          data-protected-canvas="true"
          className="max-w-full max-h-full object-contain pointer-events-none select-none"
        />

        {isRendering && (
          <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80 text-xs text-slate-300">
            Rendering protected preview...
          </div>
        )}

        {previewError && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-900 px-4 text-center text-xs text-slate-300">
            <CategoryIcon className="w-6 h-6 text-slate-400" />
            <span>{previewError}</span>
          </div>
        )}

        {/* Transparent security guard layer over thumbnail */}
        <div
          data-security-guard="true"
          className="absolute inset-0 z-10 bg-transparent"
          aria-hidden="true"
        />

        <div className="absolute bottom-2.5 right-2.5 z-20 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-slate-950/90 px-2.5 py-1.5 text-xs font-medium text-white border border-slate-700">
            <Eye className="w-3.5 h-3.5" />
            Protected View
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-slate-900 truncate" title={file.name}>
              {file.name}
            </h3>
            <p className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 font-mono tabular-nums truncate">
              <span>{getFormatLabel(file.extension, file.category)}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(file.sizeBytes)}</span>
              <span aria-hidden="true">·</span>
              <span>{detailStat}</span>
            </p>
          </div>
          <CategoryIcon className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
        </div>

        <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onOpen(file)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap shrink-0 cursor-pointer py-1"
            >
              <Eye className="w-3.5 h-3.5" />
              Open Viewer
            </button>
            {/* <button
              type="button"
              onClick={handleGenerateLink}
              disabled={isGeneratingLink}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 hover:text-indigo-800 whitespace-nowrap shrink-0 cursor-pointer py-1 disabled:opacity-60 disabled:cursor-wait"
            >
              <Link2 className="w-3.5 h-3.5" />
              {isGeneratingLink ? 'Generating...' : 'Generate Link'}
            </button> */}
          </div>
          <button
            type="button"
            onClick={() => onRemove(file.id)}
            className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-red-600 whitespace-nowrap shrink-0 cursor-pointer py-1"
            aria-label={`Remove ${file.name}`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            Remove
          </button>
        </div>

        {shareUrl && (
          <div className="flex items-center gap-2">
            <input
              type="url"
              readOnly
              value={shareUrl}
              aria-label={`Generated share link for ${file.name}`}
              className="min-w-0 flex-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] text-slate-600"
            />
            <button
              type="button"
              onClick={handleCopyLink}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
            >
              {linkCopied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {linkCopied ? 'Copied' : 'Copy'}
            </button>
          </div>
        )}
        {shareError && (
          <p role="alert" className="text-xs text-red-600">
            {shareError}
          </p>
        )}
      </div>
    </article>
  );
};
