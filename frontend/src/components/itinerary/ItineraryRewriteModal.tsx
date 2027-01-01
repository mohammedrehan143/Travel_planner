import React from 'react';
import {
  X,
  Check,
  RefreshCw,
  Lock,
  Plus,
  Minus,
  ShieldCheck,
  AlertTriangle,
  History
} from 'lucide-react';
import { DayRewritePreview } from '../../types';
import { formatCurrency } from '../../lib/currency';

interface ItineraryRewriteModalProps {
  isOpen: boolean;
  preview: DayRewritePreview | null;
  currency: string;
  isApplying: boolean;
  isRerolling: boolean;
  onCancel: () => void;
  onReroll: () => void;
  onConfirmApply: () => void;
}

export const ItineraryRewriteModal: React.FC<ItineraryRewriteModalProps> = ({
  isOpen,
  preview,
  currency,
  isApplying,
  isRerolling,
  onCancel,
  onReroll,
  onConfirmApply,
}) => {
  if (!isOpen || !preview) return null;

  const isValid = preview.validation?.isValid !== false;
  const warnings = preview.validation?.warningCount || 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-4xl max-h-[90vh] bg-white rounded-3xl border border-[#E5E7EB] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-[#171717] text-white flex items-center justify-between gap-3">
          <div>
            <h3 className="text-lg font-black flex items-center gap-2">
              <History className="w-5 h-5 text-[#1E60FF]" />
              Review Proposed Changes for Day {preview.dayNumber}
            </h3>
            <p className="text-xs text-neutral-300 mt-0.5">
              Nothing has been changed yet. Approving automatically saves your current schedule to Version History so you can restore it anytime.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-2 rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Summary Badges */}
        <div className="px-6 py-3 bg-[#F3F4F6] border-b border-[#E5E7EB] flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold">
              <Lock className="w-3 h-3" />
              {preview.keptCount} Kept (Pinned)
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-red-50 text-red-700 border border-red-200 font-bold">
              <Minus className="w-3 h-3" />
              {preview.removedCount} Replaced
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold">
              <Plus className="w-3 h-3" />
              {preview.addedCount} New
            </span>
          </div>

          <div className="flex items-center gap-1.5 font-semibold">
            {isValid ? (
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <ShieldCheck className="w-4 h-4" />
                Valid schedule{warnings > 0 ? ` (${warnings} warning${warnings > 1 ? 's' : ''})` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <AlertTriangle className="w-4 h-4" />
                {preview.validation?.errorCount || 0} conflict(s) detected
              </span>
            )}
          </div>
        </div>

        {/* Side-by-side comparison */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Current Plan */}
          <div className="space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-[#525252]">
              Current Day {preview.dayNumber} ({preview.previousActivities.length} stops)
            </h4>
            <div className="space-y-2.5">
              {preview.previousActivities.map((act, idx) => {
                const kept = preview.proposedActivities.some(
                  (p) => p.locked && ((p.id && act.id && p.id === act.id) || (p.title === act.title && p.start_time === act.start_time))
                );
                return (
                  <div
                    key={act.id || idx}
                    className={`p-3 rounded-2xl border text-xs space-y-1 ${
                      kept
                        ? 'bg-amber-50/60 border-amber-200'
                        : 'bg-red-50/40 border-red-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-[#171717] line-clamp-1">{act.title}</span>
                      <span
                        className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                          kept
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-700'
                        }`}
                      >
                        {kept ? 'Pinned • Kept' : 'Replacing'}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#525252]">
                      {act.start_time} – {act.end_time} • {act.estimated_cost === 0 ? 'Free' : formatCurrency(act.estimated_cost, act.currency || currency)}
                    </p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Proposed Plan */}
          <div className="space-y-3">
            <h4 className="text-xs font-black uppercase tracking-wider text-[#1E60FF]">
              Proposed Day {preview.dayNumber} ({preview.proposedActivities.length} stops)
            </h4>
            <div className="space-y-2.5">
              {preview.proposedActivities.map((act, idx) => (
                <div
                  key={act.id || idx}
                  className={`p-3 rounded-2xl border text-xs space-y-1 ${
                    act.locked
                      ? 'bg-amber-50/60 border-amber-200'
                      : 'bg-emerald-50/50 border-emerald-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#171717] line-clamp-1">{act.title}</span>
                    <span
                      className={`shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                        act.locked
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-emerald-100 text-emerald-800'
                      }`}
                    >
                      {act.locked ? 'Pinned • Kept' : 'New'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#525252]">
                    {act.start_time} – {act.end_time} • {act.estimated_cost === 0 ? 'Free' : formatCurrency(act.estimated_cost, act.currency || currency)}
                  </p>
                  {act.location_address && (
                    <p className="text-[10px] text-[#525252] line-clamp-1">{act.location_address}</p>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-6 py-4 bg-[#F3F4F6] border-t border-[#E5E7EB] flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={onReroll}
            disabled={isRerolling || isApplying}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-neutral-50 text-xs font-bold text-[#171717] disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-[#1E60FF] ${isRerolling ? 'animate-spin' : ''}`} />
            <span>{isRerolling ? 'Generating...' : 'Try Another Draft'}</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCancel}
              disabled={isApplying}
              className="px-4 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-neutral-50 text-xs font-bold text-[#525252] disabled:opacity-50"
            >
              Keep Current Plan
            </button>
            <button
              type="button"
              onClick={onConfirmApply}
              disabled={isApplying || isRerolling}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white text-xs font-bold shadow-sm disabled:opacity-50"
            >
              <Check className="w-4 h-4" />
              <span>{isApplying ? 'Saving & Applying...' : 'Save Backup & Apply Plan'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
