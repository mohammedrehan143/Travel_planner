import React from 'react';
import { X, History, RotateCcw, Clock } from 'lucide-react';
import { ItineraryVersionRecord } from '../../types';
import { formatCurrency } from '../../lib/currency';

interface ItineraryHistoryModalProps {
  isOpen: boolean;
  dayNumber: number;
  versions: ItineraryVersionRecord[];
  currency: string;
  restoringId: string | null;
  onClose: () => void;
  onRestore: (version: ItineraryVersionRecord) => void;
}

export const ItineraryHistoryModal: React.FC<ItineraryHistoryModalProps> = ({
  isOpen,
  dayNumber,
  versions,
  currency,
  restoringId,
  onClose,
  onRestore,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-2xl max-h-[85vh] bg-white rounded-3xl border border-[#E5E7EB] shadow-2xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 bg-[#171717] text-white flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black flex items-center gap-2">
              <History className="w-5 h-5 text-[#1E60FF]" />
              Day {dayNumber} Version History
            </h3>
            <p className="text-xs text-neutral-300 mt-0.5">
              Every rewrite saves a snapshot first. Restoring backs up your current plan too, so undo is always reversible.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors"
            aria-label="Close history"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {versions.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-[#525252]">
              <History className="w-8 h-8 mx-auto text-neutral-300" />
              <p className="text-sm font-bold text-[#171717]">No saved snapshots yet for Day {dayNumber}</p>
              <p className="text-xs">
                When you approve a regenerated plan, TripPilot automatically archives your previous schedule here.
              </p>
            </div>
          ) : (
            versions.map((ver) => {
              const acts = ver.snapshot?.activities || [];
              const totalCost = acts.reduce((sum, a) => sum + (a.estimated_cost || 0), 0);
              return (
                <div
                  key={ver.id}
                  className="p-4 rounded-2xl border border-[#E5E7EB] bg-white hover:border-[#1E60FF]/40 transition-colors space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-blue-50 text-[#1E60FF] border border-blue-200 text-[10px] font-black">
                          v{ver.versionNumber}
                        </span>
                        <span className="text-xs font-bold text-[#171717]">{ver.reason}</span>
                      </div>
                      <p className="text-[11px] text-[#525252] flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(ver.createdAt).toLocaleString()} • {acts.length} stop(s) •{' '}
                        {totalCost === 0 ? 'Free' : formatCurrency(totalCost, currency)}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => onRestore(ver)}
                      disabled={restoringId !== null}
                      className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white text-xs font-bold shadow-xs disabled:opacity-50"
                    >
                      <RotateCcw className={`w-3.5 h-3.5 ${restoringId === ver.id ? 'animate-spin' : ''}`} />
                      <span>{restoringId === ver.id ? 'Restoring...' : 'Restore'}</span>
                    </button>
                  </div>

                  {acts.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {acts.slice(0, 6).map((a, idx) => (
                        <span
                          key={a.id || idx}
                          className="text-[10px] px-2 py-0.5 rounded-lg bg-[#F3F4F6] border border-[#E5E7EB] text-[#171717]"
                        >
                          {a.start_time} {a.title}
                        </span>
                      ))}
                      {acts.length > 6 && (
                        <span className="text-[10px] px-2 py-0.5 text-[#525252]">
                          +{acts.length - 6} more
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
