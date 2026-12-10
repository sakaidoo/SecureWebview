import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  FileUp,
  FolderPlus,
  Lock,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { FileCategory, ProtectedFileItem, SecurityViolation } from './types/files';
import {
  ACCEPTED_FILE_EXTENSIONS,
  createSampleProjectFiles,
  formatBytes,
  ingestUploadedFiles,
} from './utils/fileIngestion';
import {
  installProtectionEngine,
  wipeProtectedDomSynchronously,
} from './security/protectionEngine';
import { FileGridCard } from './components/FileGridCard';
import { ProtectedViewerPage } from './components/ProtectedViewerPage';
import { AccessRevokedPage } from './components/AccessRevokedPage';
import { loadSharedFile } from './utils/shareLinks';

const REVOCATION_STORAGE_KEY = 'swv_revoked_violation';

type FilterTab = 'all' | FileCategory;

function readStoredViolation(): SecurityViolation | null {
  try {
    const raw = sessionStorage.getItem(REVOCATION_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SecurityViolation;
  } catch {
    return null;
  }
}

function getSharedFileToken(): string | null {
  const match = window.location.hash.match(/^#\/share\/([a-f0-9]{64})$/);
  return match?.[1] ?? null;
}

function getViewerFileId(): string | null {
  const match = window.location.hash.match(/^#\/viewer\/(.+)$/);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function isCrashHash(hash: string): boolean {
  return hash === '#/viewer-crashed' || hash === '#/access-revoked';
}

function wipeFileMemory(items: ProtectedFileItem[]): void {
  for (const item of items) {
    if (item.buffer) {
      try {
        new Uint8Array(item.buffer).fill(0);
      } catch {
        // ignore detached buffer errors
      }
    }
    item.buffer = undefined;
    item.textContent = undefined;
  }
}

export function App() {
  const [sessionStamp] = useState(() =>
    Math.random().toString(36).slice(2, 8).toUpperCase()
  );
  const [revokedViolation, setRevokedViolation] = useState<SecurityViolation | null>(() => {
    const stored = readStoredViolation();
    if (stored) return stored;
    if (isCrashHash(window.location.hash)) {
      return {
        code: 'PROTECTION_BYPASS',
        reason: 'Session access was restricted due to a security policy redirect.',
        timestamp: Date.now(),
      };
    }
    return null;
  });

  const [files, setFiles] = useState<ProtectedFileItem[]>([]);
  const [viewerFileId, setViewerFileId] = useState<string | null>(() => getViewerFileId());
  const [sharedFile, setSharedFile] = useState<ProtectedFileItem | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [blockedNotice, setBlockedNotice] = useState<string | null>(null);
  const [printScreenCurtain, setPrintScreenCurtain] = useState(false);
  const [loadingSamples, setLoadingSamples] = useState(false);
  const [loadingSharedFile, setLoadingSharedFile] = useState(false);
  const [sharedFileError, setSharedFileError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const blockedTimerRef = useRef<number | null>(null);
  const printScreenTimerRef = useRef<number | null>(null);
  const filesRef = useRef<ProtectedFileItem[]>(files);
  const sharedFileRef = useRef<ProtectedFileItem | null>(sharedFile);

  filesRef.current = files;
  sharedFileRef.current = sharedFile;

  const showBlockedNotice = useCallback((msg: string) => {
    setBlockedNotice(msg);
    if (blockedTimerRef.current) {
      window.clearTimeout(blockedTimerRef.current);
    }
    blockedTimerRef.current = window.setTimeout(() => {
      setBlockedNotice(null);
    }, 3000);
  }, []);

  const handleSecurityViolation = useCallback((violation: SecurityViolation) => {
    wipeProtectedDomSynchronously();
    wipeFileMemory(filesRef.current);
    if (sharedFileRef.current) {
      wipeFileMemory([sharedFileRef.current]);
    }
    setFiles([]);
    setSharedFile(null);
    setViewerFileId(null);
    setPrintScreenCurtain(false);
    try {
      sessionStorage.setItem(REVOCATION_STORAGE_KEY, JSON.stringify(violation));
    } catch {
      // ignore storage errors
    }
    setRevokedViolation(violation);
    window.location.hash = '#/viewer-crashed';
  }, []);

  useEffect(() => {
    const syncRoute = () => {
      if (revokedViolation) {
        if (!isCrashHash(window.location.hash)) {
          window.location.hash = '#/viewer-crashed';
        }
        return;
      }
      if (isCrashHash(window.location.hash)) {
        wipeFileMemory(filesRef.current);
        setFiles([]);
        setSharedFile(null);
        setViewerFileId(null);
        setRevokedViolation(
          readStoredViolation() || {
            code: 'PROTECTION_BYPASS',
            reason: 'Session redirected to access-restricted view.',
            timestamp: Date.now(),
          }
        );
        return;
      }
      setViewerFileId(getViewerFileId());
    };

    window.addEventListener('hashchange', syncRoute);
    return () => window.removeEventListener('hashchange', syncRoute);
  }, [revokedViolation]);

  useEffect(() => {
    if (revokedViolation) return;
    let cancelled = false;

    const loadSharedRoute = async () => {
      const token = getSharedFileToken();
      if (!token) {
        setLoadingSharedFile(false);
        setSharedFileError(null);
        setSharedFile(null);
        return;
      }

      setLoadingSharedFile(true);
      setSharedFileError(null);
      try {
        const loaded = await loadSharedFile(token);
        if (!cancelled) setSharedFile(loaded);
      } catch (error) {
        if (!cancelled) {
          setSharedFile(null);
          setSharedFileError(
            error instanceof Error ? error.message : 'This share link is unavailable.'
          );
        }
      } finally {
        if (!cancelled) setLoadingSharedFile(false);
      }
    };

    window.addEventListener('hashchange', loadSharedRoute);
    void loadSharedRoute();
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', loadSharedRoute);
    };
  }, [revokedViolation]);

  const activeViewerFile = useMemo(() => {
    if (sharedFile) return sharedFile;
    if (!viewerFileId) return null;
    return files.find((item) => item.id === viewerFileId) ?? null;
  }, [files, viewerFileId, sharedFile]);

  const isViewerPageOpen = activeViewerFile !== null;

  useEffect(() => {
    if (revokedViolation) return;
    const cleanup = installProtectionEngine({
      strictViewerMode: isViewerPageOpen,
      onViolation: handleSecurityViolation,
      onBlockedAction: showBlockedNotice,
      onWindowBlurChange: () => {
        // Viewer page crashes immediately via strictViewerMode on blur/visibilitychange.
      },
      onPrintScreenCurtain: () => {
        setPrintScreenCurtain(true);
        if (printScreenTimerRef.current) {
          window.clearTimeout(printScreenTimerRef.current);
        }
        printScreenTimerRef.current = window.setTimeout(() => {
          setPrintScreenCurtain(false);
        }, 1800);
      },
    });
    return cleanup;
  }, [revokedViolation, isViewerPageOpen, handleSecurityViolation, showBlockedNotice]);

  const handleResetSession = useCallback(() => {
    try {
      sessionStorage.removeItem(REVOCATION_STORAGE_KEY);
    } catch {
      // ignore
    }
    setFiles([]);
    setSharedFile(null);
    setViewerFileId(null);
    setRevokedViolation(null);
    window.location.hash = '#/';
  }, []);

  const handleFilesAdded = useCallback(async (fileList: FileList | File[]) => {
    const { accepted, rejected } = await ingestUploadedFiles(fileList);
    if (accepted.length > 0) {
      setFiles((prev) => [...accepted, ...prev]);
      setUploadNotice(
        `Added ${accepted.length} protected ${accepted.length === 1 ? 'file' : 'files'}.`
      );
    }
    if (rejected.length > 0) {
      setUploadNotice(
        `Unsupported format skipped: ${rejected.join(', ')}. Allowed: PDF, images, .txt, .cs, .cpp.`
      );
    }
  }, []);

  const handleLoadSamples = useCallback(async () => {
    setLoadingSamples(true);
    try {
      const samples = await createSampleProjectFiles();
      setFiles((prev) => {
        const existingNames = new Set(prev.map((f) => f.name));
        const fresh = samples.filter((s) => !existingNames.has(s.name));
        return [...fresh, ...prev];
      });
      setUploadNotice('Loaded sample PDF, schematic image, .cs, .cpp, and .txt files.');
    } finally {
      setLoadingSamples(false);
    }
  }, []);

  const handleOpenViewer = useCallback((file: ProtectedFileItem) => {
    setViewerFileId(file.id);
    window.location.hash = `#/viewer/${encodeURIComponent(file.id)}`;
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleBackToVault = useCallback(() => {
    setViewerFileId(null);
    setSharedFile(null);
    window.location.hash = '#/';
  }, []);

  const handleRemoveFile = useCallback(
    (id: string) => {
      setFiles((prev) => {
        const removed = prev.filter((item) => item.id === id);
        wipeFileMemory(removed);
        return prev.filter((item) => item.id !== id);
      });
      if (viewerFileId === id) {
        setViewerFileId(null);
        window.location.hash = '#/';
      }
    },
    [viewerFileId]
  );

  const handleUpdatePageCount = useCallback((id: string, pageCount: number) => {
    setFiles((prev) =>
      prev.map((item) => (item.id === id ? { ...item, pageCount } : item))
    );
  }, []);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((item) => {
      if (filter !== 'all' && item.category !== filter) return false;
      if (q && !item.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [files, filter, searchQuery]);

  const totalSize = useMemo(
    () => files.reduce((acc, item) => acc + item.sizeBytes, 0),
    [files]
  );

  const counts = useMemo(
    () => ({
      all: files.length,
      pdf: files.filter((f) => f.category === 'pdf').length,
      image: files.filter((f) => f.category === 'image').length,
      code: files.filter((f) => f.category === 'code').length,
    }),
    [files]
  );

  if (revokedViolation) {
    return (
      <AccessRevokedPage
        violation={revokedViolation}
        onResetSession={handleResetSession}
      />
    );
  }

  // Dedicated full-page Viewer route (replaces the Vault page instead of opening a popup)
  if (activeViewerFile) {
    return (
      <ProtectedViewerPage
        file={activeViewerFile}
        sessionStamp={sessionStamp}
        onBack={handleBackToVault}
      />
    );
  }

  // Missing in-memory file for a direct/refreshed #/viewer/:id URL
  if (viewerFileId) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-6 py-12 protected-surface">
        <section className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-8 text-center">
          <AlertTriangle className="w-9 h-9 text-amber-400 mx-auto" />
          <h1 className="mt-4 text-lg font-semibold text-white">
            Viewer Session Expired
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-300">
            Protected files are kept strictly in active tab memory and are not persisted across
            full page reloads. Return to the vault to re-open or upload the file.
          </p>
          <button
            type="button"
            onClick={handleBackToVault}
            className="mt-6 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-medium text-white cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Return to Vault
          </button>
        </section>
      </main>
    );
  }

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 protected-surface">
      <div
        data-root-security-guard="true"
        className="fixed inset-0 pointer-events-none z-0"
        aria-hidden="true"
      />
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between gap-8">
          <a
            href="#/"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            SecureWebview
          </a>

          <nav
            aria-label="Primary navigation"
            className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600"
          >
            <a
              href="#vault-grid"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Vault Grid
            </a>
            <a
              href="#protection-policy"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Protection Policy
            </a>
            <a
              href="#supported-formats"
              className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              Supported Formats
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 hover:bg-blue-800 px-4 py-2 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              Upload Files
            </button>
          </div>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_FILE_EXTENSIONS}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            handleFilesAdded(e.target.files);
            e.target.value = '';
          }
        }}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-6 py-8 space-y-10">
        {loadingSharedFile && (
          <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
            Loading shared file...
          </div>
        )}
        {sharedFileError && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {sharedFileError}
          </div>
        )}
        {/* Upload & Workspace Intro */}
        <section aria-labelledby="workspace-heading" className="space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
            <div className="max-w-2xl">
              <h1
                id="workspace-heading"
                className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance"
              >
                Protected Document &amp; Project File Viewer
              </h1>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Upload PDF documents, images, and project source files (.txt, .cs, .cpp) to
                inspect them on a dedicated protected viewer page. Any copy, selection,
                capture, or tampering activity immediately crashes the viewer.
              </p>
            </div>

            <div className="flex items-center gap-2 text-xs text-slate-600 font-mono tabular-nums shrink-0">
              <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
              <span>Protection Active</span>
              <span aria-hidden="true">·</span>
              <span>Session {sessionStamp}</span>
            </div>
          </div>

          {/* Drag & Drop Upload Surface */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              setIsDragging(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                handleFilesAdded(e.dataTransfer.files);
              }
            }}
            className={`rounded-xl border-2 border-dashed p-6 sm:p-8 transition-colors ${
              isDragging
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-300 bg-white hover:border-slate-400'
            }`}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-start gap-4">
                <div className="w-11 h-11 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0">
                  <FolderPlus className="w-5 h-5 text-slate-700" />
                </div>
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Drop files here or browse from your computer
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    Supports .pdf, .png, .jpg, .webp, .gif, .svg, .txt, .cs, .cpp, .h, .hpp, .md,
                    and .json
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={handleLoadSamples}
                  disabled={loadingSamples}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
                >
                  {loadingSamples ? 'Loading Samples...' : 'Load Sample Files'}
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Select Files
                </button>
              </div>
            </div>

            {uploadNotice && (
              <div className="mt-4 pt-3 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
                <span>{uploadNotice}</span>
                <button
                  type="button"
                  onClick={() => setUploadNotice(null)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Dismiss upload notice"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </section>

        {/* Organized Protected File Grid */}
        <section id="vault-grid" aria-labelledby="grid-heading" className="space-y-5">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200">
            <div className="flex flex-wrap items-center gap-4">
              <h2 id="grid-heading" className="text-lg font-semibold text-slate-900">
                Protected File Grid
              </h2>
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {files.length} {files.length === 1 ? 'file' : 'files'} · {formatBytes(totalSize)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {/* Interactive Filter Tabs */}
              <div
                role="tablist"
                aria-label="Filter files by type"
                className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200"
              >
                {(
                  [
                    { key: 'all', label: `All (${counts.all})` },
                    { key: 'pdf', label: `PDF (${counts.pdf})` },
                    { key: 'image', label: `Images (${counts.image})` },
                    { key: 'code', label: `Code & Text (${counts.code})` },
                  ] as { key: FilterTab; label: string }[]
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={filter === tab.key}
                    onClick={() => setFilter(tab.key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === tab.key
                        ? 'bg-white text-slate-900 border border-slate-200'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Search Input */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter by filename..."
                  aria-label="Filter uploaded files by filename"
                  className="pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-2 focus:outline-blue-600 w-48"
                />
              </div>

              {files.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    wipeFileMemory(files);
                    setFiles([]);
                    setViewerFileId(null);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-600 border border-slate-200 bg-white rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Clear All
                </button>
              )}
            </div>
          </div>

          {files.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-14 text-center">
              <Lock className="w-8 h-8 text-slate-400 mx-auto" />
              <h3 className="mt-3 text-base font-semibold text-slate-900">
                No files uploaded yet
              </h3>
              <p className="mt-1.5 max-w-md mx-auto text-sm text-slate-500">
                Upload a PDF, image, or project source file (.txt, .cs, .cpp) to preview it in
                the protected canvas grid, or load the built-in sample bundle.
              </p>
              <div className="mt-5 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors cursor-pointer"
                >
                  Upload Files
                </button>
                <button
                  type="button"
                  onClick={handleLoadSamples}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  Load Sample Files
                </button>
              </div>
            </div>
          ) : filteredFiles.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white px-6 py-10 text-center text-sm text-slate-500">
              No files match the current filter criteria.
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredFiles.map((file) => (
                <FileGridCard
                  key={file.id}
                  file={file}
                  sessionStamp={sessionStamp}
                  onOpen={handleOpenViewer}
                  onRemove={handleRemoveFile}
                  onUpdatePageCount={handleUpdatePageCount}
                />
              ))}
            </div>
          )}
        </section>

        {/* Protection Policy & Supported Formats */}
        <section
          id="protection-policy"
          className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-4 border-t border-slate-200"
        >
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
            <h2 className="text-base font-semibold text-slate-900">
              Active View Protection Rules
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Local uploads stay in session memory and open inside a dedicated viewer page
              rasterized onto watermarked HTML5 canvases. No raw download links, browser PDF
              toolbars, or selectable DOM text nodes are exposed.
            </p>
            <ul className="pt-2 space-y-2 text-xs text-slate-600">
              <li>
                01. Clipboard copy, cut, drag-and-drop, text selection, and context menus are
                blocked and immediately crash the viewer page.
              </li>
              <li>
                02. Print dialogs, screenshot shortcuts, screen capture APIs, and focus loss
                synchronously wipe canvases and crash the viewer page.
              </li>
              <li>
                03. Userscript managers, runtime script injection, canvas extraction calls, and
                DevTools inspection immediately purge memory and terminate the viewer.
              </li>
            </ul>
          </div>

          <div
            id="supported-formats"
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-3"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Supported Project Formats
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Files are classified locally on upload and rendered using format-specific protected
              pipelines.
            </p>
            <dl className="pt-2 space-y-2.5 text-xs">
              <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-slate-100">
                <dt className="font-medium text-slate-900">PDF Documents</dt>
                <dd className="font-mono text-slate-600">.pdf</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-slate-100">
                <dt className="font-medium text-slate-900">Images &amp; Diagrams</dt>
                <dd className="font-mono text-slate-600">.png, .jpg, .jpeg, .webp, .gif, .svg</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-1.5">
                <dt className="font-medium text-slate-900">Source &amp; Project Text</dt>
                <dd className="font-mono text-slate-600">.txt, .cs, .cpp, .c, .h, .hpp, .md, .json</dd>
              </div>
            </dl>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-7xl mx-auto px-6 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>SecureWebview · Protected Local Session</span>
          <span>Local uploads in memory · Dedicated lockdown viewer page</span>
        </div>
      </footer>

      {/* Global Privacy Curtain on PrintScreen on Vault page */}
      {printScreenCurtain && (
        <div
          data-security-guard="true"
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-slate-950/95 px-6 text-center text-white"
        >
          <Lock className="w-8 h-8 text-amber-400 mb-3" />
          <p className="text-base font-semibold">Protected Workspace Obscured</p>
          <p className="mt-1 text-xs text-slate-300">
            Screenshot keystroke detected. Screen capture is disabled in this session.
          </p>
        </div>
      )}

      {/* Blocked Shortcut Toast */}
      {blockedNotice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2.5 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-100"
        >
          <Lock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          <span>{blockedNotice}</span>
        </div>
      )}
    </div>
  );
}

export default App;
