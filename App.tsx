import React, { useState, useEffect } from 'react';
import Visualizer from './components/Visualizer';
import ControlPanel from './components/ControlPanel';
import FileUpload from './components/FileUpload';
import SettingsModal from './components/SettingsModal';
import { audioService } from './services/audioService';
import { cacheService } from './services/cacheService';
import { TuningMode, AudioSettings } from './types';
import { Sparkles, Info, Github, Clock, Activity, Settings2, ShieldCheck, Waves, Music2, RefreshCw, Zap, ArrowRight, Settings } from 'lucide-react';

type ProcessState = 'idle' | 'decoding' | 'analyzing' | 'ready' | 'retuning';

const App: React.FC = () => {
  const [file, setFile] = useState<File | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [processState, setProcessState] = useState<ProcessState>('idle');
  const [isDownloading, setIsDownloading] = useState(false);
  const [tuningMode, setTuningMode] = useState<TuningMode>(TuningMode.STANDARD_440);
  const [duration, setDuration] = useState<number>(0);
  
  // New State for Spectral Analysis
  const [hasHiResContent, setHasHiResContent] = useState<boolean>(false);
  const [detectedPitch, setDetectedPitch] = useState<number>(440);
  const [detectedBass, setDetectedBass] = useState<number>(0); // New State for Bass
  const [isCachedResult, setIsCachedResult] = useState<boolean>(false);
  const [isBufferCached, setIsBufferCached] = useState<boolean>(false);
  
  // Pitch Detection Sensitivity
  const [sensitivity, setSensitivity] = useState<number>(50);
  const [bassSensitivity, setBassSensitivity] = useState<number>(50);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const [isReanalyzing, setIsReanalyzing] = useState<boolean>(false);

  // Global Audio Settings
  const [showGlobalSettings, setShowGlobalSettings] = useState(false);
  const [audioSettings, setAudioSettings] = useState<AudioSettings>({
    fftSize: 8192,
    smoothingTimeConstant: 0.8,
    saturationType: 'tube',
    bypassBody: false,
    bypassResonance: false,
    bypassAir: false
  });

  /**
   * Updates global audio settings and applies them to the audio service.
   */
  const handleSettingsUpdate = (newSettings: AudioSettings) => {
    setAudioSettings(newSettings);
    // Apply changes immediately to Audio Service
    audioService.updateVisualizerSettings(newSettings.fftSize, newSettings.smoothingTimeConstant);
    if (newSettings.saturationType !== audioSettings.saturationType) {
        audioService.setSaturationType(newSettings.saturationType);
    }
    // Update EQ Bypass
    audioService.setEQBypass({
      body: newSettings.bypassBody,
      resonance: newSettings.bypassResonance,
      air: newSettings.bypassAir
    });
  };

  /**
   * Handles file selection, loading, and initial analysis.
   * Checks cache for existing analysis data to speed up the process.
   */
  const handleFileSelect = async (selectedFile: File) => {
    try {
      setProcessState('decoding');
      // Stop previous playback
      audioService.stop();
      setIsPlaying(false);
      setSensitivity(50); // Reset sensitivity to default for new file
      setBassSensitivity(50);
      setIsCachedResult(false);
      setIsBufferCached(false);
      setDetectedBass(0); // Reset bass
      
      // 1. Try to load Decoded Audio Buffer from Cache
      const cachedBufferData = await cacheService.loadBuffer(selectedFile);
      
      if (cachedBufferData) {
         console.log("Audio Buffer loaded from IndexedDB cache");
         const buffer = audioService.createBufferFromData(cachedBufferData);
         audioService.setAudioBuffer(buffer);
         setIsBufferCached(true);
      } else {
         // Fallback: Decode Audio (Required for Playback)
         await audioService.loadFile(selectedFile);
         
         // Save to Cache for next time
         const buffer = audioService.getAudioBuffer();
         if (buffer) {
             const channels: Float32Array[] = [];
             for(let i=0; i<buffer.numberOfChannels; i++) {
                 channels.push(buffer.getChannelData(i));
             }
             // Fire and forget save to avoid blocking UI
             cacheService.saveBuffer(selectedFile, {
                 sampleRate: buffer.sampleRate,
                 channels
             }).catch(err => console.warn("Background cache save failed", err));
         }
      }
      
      setFile(selectedFile);
      setDuration(audioService.getDuration());

      // Apply current settings to new file context if needed
      audioService.updateVisualizerSettings(audioSettings.fftSize, audioSettings.smoothingTimeConstant);
      audioService.setSaturationType(audioSettings.saturationType);
      audioService.setEQBypass({
        body: audioSettings.bypassBody,
        resonance: audioSettings.bypassResonance,
        air: audioSettings.bypassAir
      });

      // 2. Check Cache for Analysis Data
      const cachedAnalysis = await cacheService.loadAnalysis(selectedFile, 50);

      if (cachedAnalysis) {
        // --- CACHE HIT ---
        console.log("Analysis loaded from cache");
        setHasHiResContent(cachedAnalysis.isHiRes);
        setDetectedPitch(cachedAnalysis.pitch);
        // Important: Update the AudioService so it knows the source pitch for retuning calculations
        audioService.setSourceReferencePitch(cachedAnalysis.pitch);
        
        if (cachedAnalysis.bassPitch) setDetectedBass(cachedAnalysis.bassPitch);
        
        // Restore bass sensitivity from cache if available
        if (cachedAnalysis.bassSensitivity !== undefined) {
          setBassSensitivity(cachedAnalysis.bassSensitivity);
        }

        setIsCachedResult(true);
        setTuningMode(TuningMode.STANDARD_440);
        setProcessState('ready');
      } else {
        // --- CACHE MISS ---
        // Proceed with full analysis
        setProcessState('analyzing');
        
        // Artificial delay for "Scanning" effect (only on first analysis)
        // We keep this to make the app feel "Pro" / "doing work"
        await new Promise(resolve => setTimeout(resolve, 1200));

        // Perform the Spectral Analysis
        const isHiRes = await audioService.detectHighFrequencies();
        setHasHiResContent(isHiRes);

        // Perform Pitch Detection with default sensitivity
        const detected = await audioService.detectInherentTuning(50);
        // Set the precise source pitch for conversion
        audioService.setSourceReferencePitch(detected);
        setDetectedPitch(detected);

        // Perform Bass Root Detection
        const bassFreq = await audioService.detectBassRoot(50);
        setDetectedBass(bassFreq);

        // Save to Cache
        await cacheService.saveAnalysis(selectedFile, {
          pitch: detected,
          bassPitch: bassFreq,
          isHiRes: isHiRes,
          sensitivity: 50,
          bassSensitivity: 50
        });

        setTuningMode(TuningMode.STANDARD_440); 
        setProcessState('ready');
      }
      
    } catch (error) {
      console.error("Error loading file:", error);
      alert("Could not load audio file.");
      setProcessState('idle');
    }
  };

  /**
   * Re-runs the analysis with updated sensitivity settings.
   */
  const handleReanalyze = async () => {
    if (!audioService.getDuration() || !file) return;
    
    // Check cache for this specific sensitivity combo is hard because we only key by 'sensitivity'. 
    // We will just re-run for now to ensure we respect both sliders.
    // Ideally cache key would be compound or we just overwrite.
    
    setIsReanalyzing(true);
    // Short delay for visual feedback of the "working" state
    await new Promise(resolve => setTimeout(resolve, 600));
    
    const detected = await audioService.detectInherentTuning(sensitivity);
    // Update logic for conversion
    audioService.setSourceReferencePitch(detected);
    
    const isHiRes = hasHiResContent; 
    
    // Use new Bass Sensitivity
    const bassFreq = await audioService.detectBassRoot(bassSensitivity);
    
    setDetectedPitch(detected);
    setDetectedBass(bassFreq);
    setIsCachedResult(false);
    
    // Cache this new sensitivity result
    await cacheService.saveAnalysis(file, {
        pitch: detected,
        bassPitch: bassFreq,
        isHiRes: isHiRes,
        sensitivity: sensitivity,
        bassSensitivity: bassSensitivity
    });
    
    setIsReanalyzing(false);
  };

  const togglePlay = () => {
    if (isPlaying) {
      audioService.pause();
      setIsPlaying(false);
    } else {
      audioService.play(() => setIsPlaying(false));
      setIsPlaying(true);
    }
  };

  // Seamless A/B Switching
  const handleTuningChange = (mode: TuningMode) => {
    if (mode === tuningMode) return;
    
    // No pause, no delay. Direct Audio Engine update.
    // The AudioService handles the smooth ramping (150ms).
    setTuningMode(mode);
    audioService.setTuningMode(mode);
  };

  /**
   * Handles the export/download of the processed audio file.
   */
  const handleDownload = async () => {
    if (!file) return;
    
    try {
      setIsDownloading(true);
      await new Promise(resolve => setTimeout(resolve, 50));

      const blob = await audioService.exportAudio(tuningMode);
      
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      
      const originalName = file.name.replace(/\.[^/.]+$/, "");
      const suffix = tuningMode === TuningMode.NATURAL_432 ? "_432Hz_Mastered" : "_440Hz";
      a.download = `${originalName}${suffix}.wav`;
      
      document.body.appendChild(a);
      a.click();
      
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (error) {
      console.error("Export failed:", error);
      alert("Failed to export audio.");
    } finally {
      setIsDownloading(false);
    }
  };

  // Calculate time added for 432Hz
  const getAddedTime = () => {
    if (!duration) return "0.00s";
    // We use the exact detected pitch for ratio calculation now
    const ratio = 432 / (detectedPitch || 440);
    const newDuration = duration / ratio;
    const diff = newDuration - duration;
    return diff.toFixed(2) + "s";
  };
  
  const getShiftPercentage = () => {
      const ratio = 432 / (detectedPitch || 440);
      const percent = (1 - ratio) * 100;
      return percent.toFixed(2) + "%";
  };

  const isAlreadyNatureTuned = detectedPitch < 435;
  
  // Calculate the displayed fundamental frequency based on active tuning
  // We apply the exact ratio to the detected pitch to show where it lands
  const displayedPitch = tuningMode === TuningMode.NATURAL_432 
    ? detectedPitch * (432 / detectedPitch) // Should always be 432!
    : detectedPitch;
    
  const displayedBass = tuningMode === TuningMode.NATURAL_432
    ? detectedBass * (432 / detectedPitch)
    : detectedBass;

  return (
    <div className="min-h-screen bg-[#0f172a] text-white selection:bg-indigo-500 selection:text-white">
      {/* Background Gradient Orbs */}
      <div className="fixed top-[-20%] left-[-10%] w-[500px] h-[500px] bg-purple-600/20 blur-[120px] rounded-full pointer-events-none" />
      <div className="fixed bottom-[-20%] right-[-10%] w-[500px] h-[500px] bg-indigo-600/20 blur-[120px] rounded-full pointer-events-none" />

      {/* Settings Modal */}
      <SettingsModal 
        isOpen={showGlobalSettings} 
        onClose={() => setShowGlobalSettings(false)}
        settings={audioSettings}
        onUpdate={handleSettingsUpdate}
      />

      <main className="container mx-auto px-4 py-8 relative z-10 max-w-4xl">
        
        {/* Header */}
        <header className="flex justify-between items-center mb-12">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-xl flex items-center justify-center shadow-lg shadow-indigo-500/20">
              <Sparkles className="text-white" size={20} />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">
                Zen<span className="text-indigo-400">Tuner</span>
              </h1>
              <p className="text-xs text-slate-400 font-mono tracking-widest">
                AUDIOPHILE HARMONIZER
              </p>
            </div>
          </div>
          <div className="flex gap-4 items-center">
            <button 
                onClick={() => setShowGlobalSettings(true)}
                className="text-slate-400 hover:text-white transition-colors p-2 rounded-lg hover:bg-slate-800"
                title="Global Audio Settings"
            >
              <Settings size={20} />
            </button>
            <div className="w-px h-6 bg-slate-700" />
            <button className="text-slate-400 hover:text-white transition-colors">
              <Github size={20} />
            </button>
            <button className="text-slate-400 hover:text-white transition-colors">
              <Info size={20} />
            </button>
          </div>
        </header>

        {/* Main Content Area */}
        <div className="space-y-8">
          
          {/* Visualizer Section with Analysis Overlays */}
          <div className="relative">
             {processState === 'idle' && !file && (
               <div className="absolute inset-0 z-20 flex items-center justify-center bg-slate-900/80 backdrop-blur-sm rounded-xl border border-slate-700">
                 <p className="text-slate-500 font-mono text-sm">VISUALIZATION STANDBY</p>
               </div>
             )}

             {/* Analysis State Overlay */}
             {processState === 'analyzing' && (
                <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-slate-900/90 backdrop-blur-md rounded-xl border border-indigo-500/30">
                  <Activity className="text-indigo-400 animate-pulse mb-4" size={48} />
                  <h3 className="text-xl font-semibold text-white mb-2">Scanning Harmonic Content</h3>
                  <div className="w-64 h-1 bg-slate-700 rounded-full overflow-hidden">
                    <div className="h-full bg-indigo-500 animate-[progress_1.5s_ease-in-out_infinite]"></div>
                  </div>
                  <p className="text-indigo-300 font-mono text-xs mt-3">ANALYZING PITCH REFERENCE...</p>
                </div>
             )}

            <Visualizer 
              isPlaying={isPlaying || processState === 'analyzing'} 
              fundamentalHz={displayedPitch} 
              bassHz={displayedBass}
            />
          </div>

          {/* Controls or Upload */}
          {!file ? (
            <FileUpload onFileSelect={handleFileSelect} isLoading={processState === 'decoding'} />
          ) : (
            <div className={`animate-in fade-in slide-in-from-bottom-4 duration-500 ${processState !== 'ready' ? 'pointer-events-none opacity-50' : ''}`}>
              <ControlPanel 
                isPlaying={isPlaying}
                tuningMode={tuningMode}
                onPlayPause={togglePlay}
                onTuningChange={handleTuningChange}
                onDownload={handleDownload}
                isDownloading={isDownloading}
                fileName={file.name}
              />

              {/* Info Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
                
                {/* 440 Hz / Input Card */}
                <div className={`
                  bg-slate-800/30 p-4 rounded-xl border transition-all duration-300 flex flex-col
                  ${tuningMode === TuningMode.STANDARD_440 ? 'border-indigo-500/50 shadow-lg shadow-indigo-500/10' : 'border-slate-700'}
                `}>
                  <div className="flex justify-between items-start mb-1">
                    <h4 className="text-indigo-400 font-medium text-sm flex items-center gap-2">
                      Original Source (Standard)
                      {tuningMode === TuningMode.STANDARD_440 && <span className="text-[10px] bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full">ACTIVE</span>}
                    </h4>
                    <button 
                      onClick={() => setShowSettings(!showSettings)}
                      className={`p-1 rounded-md transition-colors ${showSettings ? 'bg-indigo-500/20 text-indigo-300' : 'text-slate-500 hover:text-slate-300'}`}
                      title="Adjust Detection Sensitivity"
                    >
                      <Settings2 size={14} />
                    </button>
                  </div>

                  <div className="flex flex-col gap-2 mb-3">
                    <div className="flex justify-between items-center p-2 bg-slate-900/40 rounded-lg border border-slate-700/50">
                      <span className="text-slate-400 text-xs">Reference Pitch</span>
                      <span className="text-slate-200 font-bold text-sm font-mono">{detectedPitch.toFixed(1)} Hz</span>
                    </div>
                    
                    {detectedBass > 0 && (
                      <div className="flex justify-between items-center p-2 bg-lime-900/10 rounded-lg border border-lime-500/20">
                         <span className="text-slate-400 text-xs">Bass Root</span>
                         <span className="text-lime-400 font-bold text-sm font-mono flex gap-2">
                           {detectedBass.toFixed(1)} Hz
                           <span className="opacity-50">|</span>
                           {audioService.getNoteName(detectedBass)}
                         </span>
                      </div>
                    )}

                    {isAlreadyNatureTuned && (
                       <div className="mt-1 p-2 bg-emerald-900/10 rounded-lg border border-emerald-500/20 text-center">
                          <span className="text-[10px] text-emerald-400 font-medium">
                            Low pitch detected. Track might already be tuned.
                          </span>
                       </div>
                    )}
                  </div>
                  
                  {/* Settings Panel */}
                  {showSettings && (
                    <div className="mt-2 mb-3 pt-3 border-t border-slate-700/50 animate-in slide-in-from-top-2 fade-in space-y-3">
                        {/* Pitch Detection Sensitivity */}
                        <div>
                            <div className="flex items-center justify-between mb-1">
                                <label className="text-[10px] text-slate-400 font-mono uppercase">Pitch Sensitivity</label>
                                <span className="text-[10px] text-indigo-400">{sensitivity}%</span>
                            </div>
                            <div className="flex items-center gap-3">
                                <input 
                                    type="range" 
                                    min="0" 
                                    max="100" 
                                    value={sensitivity} 
                                    onChange={(e) => setSensitivity(Number(e.target.value))}
                                    className="flex-1 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-indigo-500 [&::-webkit-slider-thumb]:rounded-full hover:[&::-webkit-slider-thumb]:bg-indigo-400"
                                />
                            </div>
                        </div>

                        {/* Bass Detection Sensitivity */}
                        <div>
                            <div className="flex items-center justify-between mb-1">
                                <label className="text-[10px] text-slate-400 font-mono uppercase">Bass Sensitivity</label>
                                <span className="text-[10px] text-lime-400">{bassSensitivity}%</span>
                            </div>
                            <div className="flex items-center gap-3">
                                <input 
                                    type="range" 
                                    min="0" 
                                    max="100" 
                                    value={bassSensitivity} 
                                    onChange={(e) => setBassSensitivity(Number(e.target.value))}
                                    className="flex-1 h-1 bg-slate-700 rounded-lg appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:bg-lime-500 [&::-webkit-slider-thumb]:rounded-full hover:[&::-webkit-slider-thumb]:bg-lime-400"
                                />
                                <button 
                                    onClick={handleReanalyze}
                                    disabled={isReanalyzing}
                                    className="bg-indigo-600 hover:bg-indigo-500 text-white p-1.5 rounded-md disabled:opacity-50 transition-colors"
                                    title="Re-scan with new parameters"
                                >
                                    <RefreshCw size={12} className={isReanalyzing ? "animate-spin" : ""} />
                                </button>
                            </div>
                            <div className="flex justify-between text-[8px] text-slate-600 font-mono mt-1 px-0.5">
                                <span>TIGHT (30-80Hz)</span>
                                <span>WIDE (20-180Hz)</span>
                            </div>
                        </div>
                    </div>
                  )}
                  
                  <div className="flex flex-wrap gap-2 mt-2 mb-auto">
                     <span className="text-[10px] border border-slate-600 rounded px-1 text-slate-500">
                        {audioService.getFormatInfo()?.sampleRate}Hz
                     </span>
                     
                     {/* Spectral Quality Badge */}
                     {hasHiResContent ? (
                       <span className="text-[10px] flex items-center gap-1 bg-indigo-900/40 text-indigo-300 px-1.5 py-0.5 rounded border border-indigo-500/30">
                          <Waves size={10} /> {'>'} 20kHz
                       </span>
                     ) : (
                       <span className="text-[10px] flex items-center gap-1 bg-amber-900/30 text-amber-500 px-1.5 py-0.5 rounded border border-amber-500/30">
                          <Waves size={10} /> {'<'} 20kHz
                       </span>
                     )}
                     
                     {/* BASS Badge */}
                     {detectedBass > 0 && (
                        <span className="text-[10px] flex items-center gap-1 bg-lime-900/30 text-lime-400 px-1.5 py-0.5 rounded border border-lime-500/30 font-mono">
                            SUB: {audioService.getNoteName(detectedBass)}
                        </span>
                     )}

                     {/* Pitch Warning */}
                     {Math.abs(440 - detectedPitch) > 5 && !isAlreadyNatureTuned && (
                       <span className="text-[10px] flex items-center gap-1 bg-purple-900/30 text-purple-400 px-1.5 py-0.5 rounded border border-purple-500/30">
                          <Music2 size={10} /> NON-STANDARD
                       </span>
                     )}

                     {/* Cache Indicator */}
                     {(isCachedResult || isBufferCached) && (
                       <span className="text-[10px] flex items-center gap-1 bg-slate-700 text-slate-300 px-1.5 py-0.5 rounded border border-slate-600 animate-in fade-in">
                          <Zap size={10} className="fill-current" /> FAST LOAD
                       </span>
                     )}
                  </div>

                  {/* Explicit CTA for 440Hz -> 432Hz Conversion */}
                  {tuningMode === TuningMode.STANDARD_440 && !isAlreadyNatureTuned && (
                    <div className="mt-4 pt-4 border-t border-slate-700/50 animate-in fade-in slide-in-from-top-2">
                       <button 
                         onClick={() => handleTuningChange(TuningMode.NATURAL_432)}
                         className="w-full group relative overflow-hidden bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold py-2.5 px-4 rounded-lg shadow-lg shadow-emerald-500/20 transition-all transform hover:scale-[1.01] flex items-center justify-center gap-2"
                       >
                          <span className="absolute inset-0 w-full h-full bg-gradient-to-r from-transparent via-white/20 to-transparent -translate-x-full group-hover:animate-[shimmer_1.5s_infinite]"></span>
                          <Sparkles size={14} className="text-emerald-100" />
                          <span>HARMONIZE TO 432HZ</span>
                          <ArrowRight size={14} className="text-emerald-200 group-hover:translate-x-1 transition-transform" />
                       </button>
                       <p className="text-[10px] text-center text-slate-500 mt-2">
                         Standard 440Hz detected. Apply geometric correction?
                       </p>
                    </div>
                  )}
                </div>

                {/* 432 Hz Card */}
                <div className={`
                   bg-slate-800/30 p-4 rounded-xl border transition-all duration-300 flex flex-col justify-between
                   ${tuningMode === TuningMode.NATURAL_432 ? 'border-emerald-500/50 shadow-lg shadow-emerald-500/10' : 'border-slate-700'}
                `}>
                  <div>
                    <h4 className="text-emerald-400 font-medium mb-1 text-sm flex justify-between items-center">
                      Zen Output (432Hz)
                      {tuningMode === TuningMode.NATURAL_432 && <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full">ACTIVE</span>}
                    </h4>
                    <p className="text-slate-400 text-xs leading-relaxed mb-3">
                      {isAlreadyNatureTuned ? (
                        "Apply saturation/EQ only (Pitch is already low)."
                      ) : (
                        `Shifted -${getShiftPercentage()}. Phase-coherent resampling with mastering-grade warmth.`
                      )}
                    </p>
                    
                    <div className="flex gap-2 mb-3">
                      <span className="text-[10px] flex items-center gap-1 text-emerald-400/80 bg-emerald-900/20 px-1.5 py-0.5 rounded border border-emerald-500/20">
                          <ShieldCheck size={10} /> DITHERED EXPORT
                      </span>
                    </div>
                  </div>

                  {/* Time Dilation Badge */}
                  <div className="flex items-center gap-2 text-xs font-mono text-emerald-300 bg-emerald-900/30 p-2 rounded-lg border border-emerald-500/20">
                    <Clock size={12} />
                    <span>TIME DILATION: +{getAddedTime()}</span>
                  </div>
                </div>
              </div>

              <div className="mt-6 flex justify-center">
                 <button 
                  onClick={() => {
                    setFile(null);
                    setProcessState('idle');
                    setSensitivity(50);
                  }}
                  className="text-xs text-slate-500 hover:text-slate-300 underline"
                 >
                   Upload different track
                 </button>
              </div>
            </div>
          )}

        </div>
      </main>
    </div>
  );
};

export default App;