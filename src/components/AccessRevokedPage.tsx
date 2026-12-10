import React from 'react';
import { RotateCcw, ShieldOff } from 'lucide-react';
import { SecurityViolation } from '../types/files';

interface AccessRevokedPageProps {
  violation: SecurityViolation | null;
  onResetSession: () => void;
}

export const AccessRevokedPage: React.FC<AccessRevokedPageProps> = ({
  violation,
  onResetSession,
}) => {
  const formattedTime = violation
    ? new Date(violation.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Just now';

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-6 py-12 protected-surface">
      <section className="w-full max-w-xl rounded-2xl border border-red-900/70 bg-slate-900 p-8 shadow-2xl">
        <div className="flex items-center gap-3 text-red-400">
          <ShieldOff className="w-7 h-7 shrink-0" />
          <div>
            <p className="text-[11px] font-mono uppercase tracking-wider text-red-400/90">
              ERR_VIEWER_TERMINATED
            </p>
            <h1 className="text-xl font-bold text-white">
              Viewer Crashed — Suspicious Activity Detected
            </h1>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-300">
          SecureWebview immediately crashed the protected viewer because a copy, screenshot,
          screen recording, text-selection, focus-loss, inspection, or tampering activity was
          detected. All canvas framebuffers were synchronously cleared and in-memory file
          buffers have been zeroed and purged.
        </p>

        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-2 text-xs font-mono tabular-nums">
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-400">Event Code</span>
            <span className="text-red-400 font-semibold">
              {violation?.code || 'PROTECTION_BYPASS'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-4">
            <span className="text-slate-400">Terminated At</span>
            <span className="text-slate-200">{formattedTime}</span>
          </div>
          <div className="pt-2 border-t border-slate-800 text-slate-300 font-sans">
            {violation?.reason ||
              'Security integrity check failed. Uploaded files are no longer accessible in this session.'}
          </div>
        </div>

        <div className="mt-6 flex items-center justify-between gap-4 pt-4 border-t border-slate-800">
          <span className="text-xs text-slate-400">
            Close any capture tools, extensions, or inspector panels before starting a clean
            session.
          </span>
          <button
            type="button"
            onClick={onResetSession}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2.5 text-xs font-medium text-white whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Start Clean Session
          </button>
        </div>
      </section>
    </main>
  );
};
