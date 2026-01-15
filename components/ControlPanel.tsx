import React from 'react';
import { Play, Pause, RefreshCw, Music, CheckCircle2, Download, Loader2, ArrowRightLeft } from 'lucide-react';
import { TuningMode } from '../types';

interface ControlPanelProps {
  isPlaying: boolean;
  tuningMode: TuningMode;
  onPlayPause: () => void;
  onTuningChange: (mode: TuningMode) => void;
  onDownload: () => void;
  isDownloading: boolean;
  fileName: string | null;
}

const ControlPanel: React.FC<ControlPanelProps> = ({ 
  isPlaying, 
  tuningMode, 
  onPlayPause, 
  onTuningChange,
  onDownload,
  isDownloading,
  fileName
}) => {
  return (
    <div className="mt-8 bg-slate-800/50 backdrop-blur-md p-6 rounded-2xl border border-slate-700 shadow-xl">
      
      <div className="flex flex-col md:flex-row items-center justify-between gap-6">
        
        {/* File Info */}
        <div className="flex items-center gap-3 w-full md:w-auto overflow-hidden">
          <div className="w-12 h-12 flex-shrink-0 rounded-full bg-slate-700 flex items-center justify-center text-indigo-400">
            <Music size={24} />
          </div>
          <div className="overflow-hidden min-w-0">
            <h3 className="text-slate-200 font-semibold truncate max-w-[150px] md:max-w-[200px]">
              {fileName || "No Audio Loaded"}
            </h3>
            <p className="text-slate-400 text-xs uppercase tracking-wider">
              {fileName ? "Ready to Zen" : "Waiting for Upload"}
            </p>
          </div>
        </div>

        {/* Playback Control */}
        <div className="flex items-center gap-6">
          <button
            onClick={onPlayPause}
            disabled={!fileName}
            className={`
              flex items-center justify-center w-16 h-16 rounded-full 
              bg-gradient-to-r from-indigo-500 to-purple-600 
              hover:from-indigo-400 hover:to-purple-500
              transition-all shadow-lg hover:shadow-indigo-500/30 active:scale-95
              disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none
            `}
          >
            {isPlaying ? (
              <Pause fill="white" className="text-white" size={32} />
            ) : (
              <Play fill="white" className="ml-1 text-white" size={32} />
            )}
          </button>
        </div>

        {/* Right Actions - A/B Switch */}
        <div className="flex flex-col sm:flex-row items-center gap-4 w-full md:w-auto">
          
          <div className="flex flex-col items-center gap-1">
            <span className="text-[10px] text-slate-500 font-mono tracking-widest uppercase">A/B COMPARE</span>
            <div className="flex bg-slate-900/80 p-1.5 rounded-xl border border-slate-700 shadow-inner w-full sm:w-auto relative">
              
              {/* Animated Background Pill */}
              <div 
                className={`absolute top-1.5 bottom-1.5 rounded-lg bg-slate-700 transition-all duration-200 ease-out z-0`}
                style={{
                   left: tuningMode === TuningMode.STANDARD_440 ? '6px' : '50%',
                   width: 'calc(50% - 9px)',
                   opacity: tuningMode === TuningMode.STANDARD_440 ? 0 : 0 // We use direct styling on buttons, but this could be a slider
                }}
              />

              <button
                onClick={() => onTuningChange(TuningMode.STANDARD_440)}
                className={`
                  relative z-10 flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center justify-center gap-2 min-w-[100px]
                  ${tuningMode === TuningMode.STANDARD_440 
                    ? 'bg-slate-700 text-white shadow-sm ring-1 ring-slate-600' 
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'}
                `}
              >
                <span>440 Hz</span>
              </button>
              
              <button
                onClick={() => onTuningChange(TuningMode.NATURAL_432)}
                className={`
                  relative z-10 flex-1 sm:flex-none px-4 py-2 rounded-lg text-sm font-medium transition-all duration-200 flex items-center justify-center gap-2 min-w-[100px]
                  ${tuningMode === TuningMode.NATURAL_432 
                    ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-900/20 ring-1 ring-emerald-500' 
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/50'}
                `}
              >
                <span>432 Hz</span>
              </button>
            </div>
          </div>

          {/* Download Button */}
          <button
            onClick={onDownload}
            disabled={isDownloading || !fileName}
            title="Download processed High-Quality WAV"
            className={`
              mt-auto w-full sm:w-auto h-[42px] px-4 rounded-xl border border-slate-600 
              flex items-center justify-center gap-2 text-slate-300 hover:text-white hover:bg-slate-700
              transition-all disabled:opacity-50 disabled:cursor-not-allowed
            `}
          >
            {isDownloading ? (
              <Loader2 size={18} className="animate-spin text-indigo-400" />
            ) : (
              <Download size={18} />
            )}
            <span className="text-sm font-medium hidden lg:inline">Export</span>
          </button>
        </div>

      </div>
    </div>
  );
};

export default ControlPanel;