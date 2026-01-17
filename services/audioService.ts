import { TuningMode, SaturationType } from '../types';

export interface AudioFormatInfo {
  sampleRate: number;
  duration: number;
  numberOfChannels: number;
  bitRateEstimate?: string; 
}

class AudioService {
  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  
  // --- High-End Mastering Chain ---
  // 0. Pre-Gain (Headroom Management)
  private preGainNode: GainNode | null = null;

  // 1. Body EQ (Low Shelf - Refined for Sub-Bass)
  private bodyFilter: BiquadFilterNode | null = null;
  // 2. Presence EQ (Peaking at 432Hz)
  private resonanceFilter: BiquadFilterNode | null = null;
  // 3. Air EQ (High Shelf - Refined for Sheen)
  private airFilter: BiquadFilterNode | null = null;
  
  // 4. Harmonic Exciter Stage
  private driveNode: GainNode | null = null;
  private saturator: WaveShaperNode | null = null;

  // 5. Mastering Compressor
  private compressor: DynamicsCompressorNode | null = null;

  private audioBuffer: AudioBuffer | null = null;
  
  // Precise Time Tracking
  private isPlaying: boolean = false;
  private accumulatedBufferTime: number = 0;
  private lastTimestamp: number = 0; 
  private currentMode: TuningMode = TuningMode.STANDARD_440;
  
  // Dynamic Tuning State
  private sourceReferencePitch: number = 440; // Detected pitch of the source file

  // Settings State
  private currentSaturationType: SaturationType = 'tube';
  private eqBypass = {
    body: false,
    resonance: false,
    air: false
  };

  constructor() {
    const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext;
    this.context = new AudioContextClass({ latencyHint: 'playback' }); 
    
    // --- DSP INIT ---

    // 0. Pre-Gain: Attenuate input by -3dB to prevent clipping during EQ/Saturation
    // Mastered tracks are often 0dBFS. Boosting EQ on 0dB signal = Distortion.
    this.preGainNode = this.context.createGain();
    this.preGainNode.gain.value = 0.707; // -3dB Headroom

    // 1. Body Filter: 60Hz (Sub warmth)
    this.bodyFilter = this.context.createBiquadFilter();
    this.bodyFilter.type = 'lowshelf';
    this.bodyFilter.frequency.value = 60; 
    this.bodyFilter.gain.value = 0; 

    // 2. Resonance Filter: The Heart of 432Hz
    this.resonanceFilter = this.context.createBiquadFilter();
    this.resonanceFilter.type = 'peaking';
    this.resonanceFilter.frequency.value = 432; 
    this.resonanceFilter.Q.value = 0.8; // Slightly tighter to clean up midbass
    this.resonanceFilter.gain.value = 0;

    // 3. Air Filter: 16kHz (Sheen & Air Recovery)
    this.airFilter = this.context.createBiquadFilter();
    this.airFilter.type = 'highshelf';
    this.airFilter.frequency.value = 16000;
    this.airFilter.gain.value = 0;

    // 4. Harmonic Exciter (Analog Saturation)
    this.driveNode = this.context.createGain();
    this.driveNode.gain.value = 1.0; 

    this.saturator = this.context.createWaveShaper();
    this.saturator.curve = this.makeSaturationCurve('tube', 8192);
    this.saturator.oversample = '4x'; 

    // 5. Transparent Mastering Compressor
    // Gentle glue to catch peaks from saturation
    this.compressor = this.context.createDynamicsCompressor();
    this.compressor.threshold.value = -12; // Higher threshold due to pre-gain
    this.compressor.knee.value = 30;       
    this.compressor.ratio.value = 1.5;     
    this.compressor.attack.value = 0.03;   
    this.compressor.release.value = 0.25;   

    // 6. Output Gain (Makeup)
    this.gainNode = this.context.createGain();
    // Compensate for Pre-Gain (-3dB) + Saturation compression
    // We set this dynamically based on tuning mode if needed, but 1.4 (~+3dB) is a good baseline
    this.gainNode.gain.value = 1.4; 

    // 7. Analyser (Ultra High Res)
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 8192; 
    this.analyser.smoothingTimeConstant = 0.8;

    // Chain: 
    // Source -> PreGain -> Body -> Resonance -> Air -> Drive -> Saturator -> Compressor -> Gain -> Analyser -> Dest
    this.preGainNode.connect(this.bodyFilter);
    this.bodyFilter.connect(this.resonanceFilter);
    this.resonanceFilter.connect(this.airFilter);
    this.airFilter.connect(this.driveNode);
    this.driveNode.connect(this.saturator);
    this.saturator.connect(this.compressor);
    this.compressor.connect(this.gainNode);
    this.gainNode.connect(this.analyser);
    this.analyser.connect(this.context.destination);
  }

  // --- Dynamic Settings Updates ---

  /**
   * Sets the reference pitch of the source audio.
   * @param hz - The frequency in Hertz (usually around 440Hz).
   */
  public setSourceReferencePitch(hz: number): void {
    // Valid range check (e.g., 420Hz - 460Hz)
    if (hz > 400 && hz < 480) {
        this.sourceReferencePitch = hz;
    } else {
        this.sourceReferencePitch = 440;
    }
    
    // If currently playing in 432 mode, we need to update the playback rate immediately
    if (this.isPlaying && this.currentMode === TuningMode.NATURAL_432) {
        this.applyTuning(this.currentMode, false);
    }
  }

  /**
   * Returns the current source reference pitch.
   */
  public getSourceReferencePitch(): number {
    return this.sourceReferencePitch;
  }

  /**
   * Updates the visualizer's FFT size and smoothing constant.
   * @param fftSize - The size of the FFT window.
   * @param smoothing - The smoothing time constant (0-1).
   */
  public updateVisualizerSettings(fftSize: number, smoothing: number): void {
    if (!this.analyser) return;
    try {
      this.analyser.fftSize = fftSize;
      this.analyser.smoothingTimeConstant = smoothing;
    } catch (e) {
      console.warn("Invalid analyser settings", e);
    }
  }

  /**
   * Sets the saturation type for the harmonic exciter.
   * @param type - The type of saturation ('tube', 'tape', 'clean').
   */
  public setSaturationType(type: SaturationType): void {
    if (!this.saturator) return;
    this.currentSaturationType = type;
    this.saturator.curve = this.makeSaturationCurve(type, 8192);
  }

  /**
   * Updates the EQ bypass settings.
   * @param bypass - Object containing boolean flags for each EQ band.
   */
  public setEQBypass(bypass: { body: boolean, resonance: boolean, air: boolean }): void {
    this.eqBypass = bypass;
    this.applyTuning(this.currentMode, false);
  }

  // --- Helpers ---
  
  /**
   * Converts a frequency to a musical note name (e.g., "A4 +5ct").
   * @param frequency - The frequency in Hertz.
   */
  public getNoteName(frequency: number): string {
    if (frequency <= 0) return "--";
    const noteStrings = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
    
    // MIDI Note calculation
    // A4 = 440Hz is MIDI note 69
    const n = 12 * Math.log2(frequency / 440) + 69;
    const noteIndex = Math.round(n);
    const octave = Math.floor(noteIndex / 12) - 1;
    
    // Handle JS negative modulo behavior
    const noteNameIndex = ((noteIndex % 12) + 12) % 12;
    const note = noteStrings[noteNameIndex];
    
    const cents = Math.round((n - noteIndex) * 100);
    const sign = cents >= 0 ? "+" : "";
    
    return `${note}${octave} ${sign}${cents}ct`;
  }

  // --- Saturation Generators ---

  private makeSaturationCurve(type: SaturationType, samples: number): Float32Array {
    const curve = new Float32Array(samples);
    
    if (type === 'clean') {
      // Linear (Bypass)
      for (let i = 0; i < samples; ++i) {
        const x = (i * 2) / samples - 1;
        curve[i] = x;
      }
      return curve;
    }

    if (type === 'tape') {
      // Symmetrical Soft Clipping (Odd Harmonics only) - "Punchy"
      for (let i = 0; i < samples; ++i) {
        const x = (i * 2) / samples - 1;
        // Gentler tape curve
        curve[i] = Math.tanh(x * 1.2) / Math.tanh(1.2);
      }
      return curve;
    }

    // Default 'tube'
    // Asymmetric "Analog Tube" (Even + Odd Harmonics) - "Warm"
    // Refined to be less muddy in low-mids
    for (let i = 0; i < samples; ++i) {
      const x = (i * 2) / samples - 1;
      
      if (x < -1) curve[i] = -1;
      else if (x > 1) curve[i] = 1;
      else {
        // Reduced asymmetry coefficients for cleaner low-end
        const even = 0.1 * x * x; 
        const odd = 0.08 * x * x * x;
        const val = x + even - odd;
        
        curve[i] = Math.tanh(val); 
      }
      
      // Normalize
      // At x=1, val approx 1.02. tanh(1.02) approx 0.77
      curve[i] /= 0.77;
    }
    return curve;
  }

  public getContextSampleRate(): number {
    return this.context?.sampleRate || 44100;
  }

  /**
   * Loads and decodes an audio file.
   * @param file - The audio file to load.
   */
  public async loadFile(file: File): Promise<AudioBuffer> {
    if (!this.context) throw new Error("AudioContext not initialized");
    
    this.stop();
    this.accumulatedBufferTime = 0;
    // Reset reference pitch on new file load
    this.sourceReferencePitch = 440;
    
    const arrayBuffer = await file.arrayBuffer();
    const decodedBuffer = await this.context.decodeAudioData(arrayBuffer);
    this.audioBuffer = decodedBuffer;
    return decodedBuffer;
  }
  
  public getAudioBuffer(): AudioBuffer | null {
    return this.audioBuffer;
  }

  public setAudioBuffer(buffer: AudioBuffer): void {
    if (!this.context) throw new Error("Context not initialized");
    this.stop();
    this.accumulatedBufferTime = 0;
    this.sourceReferencePitch = 440;
    this.audioBuffer = buffer;
  }

  public createBufferFromData(data: { sampleRate: number, channels: Float32Array[] }): AudioBuffer {
    if (!this.context) throw new Error("Context not initialized");
    const channels = data.channels.length;
    const length = data.channels[0].length;
    const buffer = this.context.createBuffer(channels, length, data.sampleRate);
    
    for(let i=0; i<channels; i++) {
        buffer.copyToChannel(data.channels[i], i);
    }
    return buffer;
  }

  public getFormatInfo(): AudioFormatInfo | null {
    if (!this.audioBuffer) return null;
    return {
      sampleRate: this.audioBuffer.sampleRate,
      duration: this.audioBuffer.duration,
      numberOfChannels: this.audioBuffer.numberOfChannels
    };
  }

  /**
   * Detects if the audio buffer contains significant high-frequency content (>20kHz).
   * Useful to determine if the file is "Hi-Res" capable.
   */
  public async detectHighFrequencies(): Promise<boolean> {
    if (!this.audioBuffer) return false;
    if (this.audioBuffer.sampleRate < 40000) return false; 

    try {
      const startFrame = Math.floor(this.audioBuffer.length * 0.3);
      const length = Math.min(this.audioBuffer.sampleRate, this.audioBuffer.length - startFrame); 
      
      const OfflineContextClass = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
      const offlineCtx = new OfflineContextClass(1, length, this.audioBuffer.sampleRate);
      
      const source = offlineCtx.createBufferSource();
      const fragmentBuffer = offlineCtx.createBuffer(1, length, this.audioBuffer.sampleRate);
      fragmentBuffer.copyToChannel(this.audioBuffer.getChannelData(0).subarray(startFrame, startFrame + length), 0);
      source.buffer = fragmentBuffer;
      
      const filter = offlineCtx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 20000;
      filter.Q.value = 1; 
      
      source.connect(filter);
      filter.connect(offlineCtx.destination);
      
      source.start();
      const renderedBuffer = await offlineCtx.startRendering();
      
      const data = renderedBuffer.getChannelData(0);
      let sumSquares = 0;
      for (let i = 0; i < data.length; i++) {
        sumSquares += data[i] * data[i];
      }
      const rms = Math.sqrt(sumSquares / data.length);
      
      return rms > 0.0001;
      
    } catch (e) {
      console.warn("HF Detection failed", e);
      return false; 
    }
  }

  /**
   * Analyzes low frequency content to find the fundamental kick/sub note.
   * Uses energy scanning + FFT with zero-padding for precision.
   * @param sensitivity 0-100. Adjusts frequency range. 50 = 20-120Hz.
   */
  public async detectBassRoot(sensitivity: number = 50): Promise<number> {
    if (!this.audioBuffer) return 0;

    try {
        // Use 8000Hz as safer minimum for OfflineAudioContext (spec requires 8kHz-96kHz support)
        const LOW_SAMPLE_RATE = 8000;
        const scanDuration = 6; // Analyze 6 seconds
        const startOffset = Math.min(this.audioBuffer.duration * 0.2, 10); // Start early-mid

        if (this.audioBuffer.duration < 1) return 0;

        const OfflineContextClass = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
        const offlineCtx = new OfflineContextClass(1, LOW_SAMPLE_RATE * scanDuration, LOW_SAMPLE_RATE);
        
        const source = offlineCtx.createBufferSource();
        source.buffer = this.audioBuffer;
        source.connect(offlineCtx.destination);
        
        source.start(0, startOffset, scanDuration);
        
        const rendered = await offlineCtx.startRendering();
        const pcmData = rendered.getChannelData(0);

        // Find the loudest window (approx 0.5s = 4096 samples at 8k) to ensure we analyze a beat
        const windowSize = 4096;
        let bestOffset = 0;
        let maxEnergy = 0;
        
        // Hop size 1024
        for (let i = 0; i < pcmData.length - windowSize; i += 1024) {
            let energy = 0;
            // Approximate Energy
            for (let j = 0; j < windowSize; j += 16) {
                energy += Math.abs(pcmData[i+j]);
            }
            if (energy > maxEnergy) {
                maxEnergy = energy;
                bestOffset = i;
            }
        }
        
        if (maxEnergy < 1.0) return 0; // Check for silence

        const bestChunk = pcmData.subarray(bestOffset, bestOffset + windowSize);
        
        // Dynamic Range based on Sensitivity
        // 50 (Default) -> 20Hz - 120Hz
        // 0  (Tight)   -> 30Hz - 80Hz
        // 100 (Wide)   -> 20Hz - 180Hz
        
        let minFreq = 20;
        let maxFreq = 120;
        
        if (sensitivity < 50) {
            // Tighter range for sub-bass focus
            minFreq = 20 + (50 - sensitivity) * 0.2; // up to 30Hz
            maxFreq = 120 - (50 - sensitivity) * 0.8; // down to 80Hz
        } else {
            // Wider range to catch higher bass notes
            minFreq = 20;
            maxFreq = 120 + (sensitivity - 50) * 1.2; // up to 180Hz
        }
        
        return this.findDominantFrequency(bestChunk, LOW_SAMPLE_RATE, minFreq, maxFreq);

    } catch(e) {
        console.warn("Bass detection failed", e);
        return 0;
    }
  }

  // Uses FFT with Zero Padding and Quadratic Interpolation for high precision bass detection.
  private findDominantFrequency(signal: Float32Array, sampleRate: number, minFreq: number, maxFreq: number): number {
    // 1. Pad to next power of 2 (at least 16384 for ~0.5Hz resolution at 8000Hz)
    // 8000 / 16384 = 0.488 Hz per bin.
    const targetSize = 16384; 
    const padded = new Float32Array(targetSize);
    
    // Apply Window (Hann) and copy
    const len = Math.min(signal.length, targetSize);
    for(let i=0; i<len; i++) {
        const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (len - 1)));
        padded[i] = signal[i] * window;
    }
    
    // 2. Compute FFT
    const magnitudes = this.computeFFT(padded);
    
    // 3. Scan bins
    let maxMag = 0;
    let peakBin = 0;
    
    const binWidth = sampleRate / targetSize;
    const minBin = Math.floor(minFreq / binWidth);
    const maxBin = Math.ceil(maxFreq / binWidth);
    
    for(let i = minBin; i <= maxBin && i < magnitudes.length; i++) {
        if (magnitudes[i] > maxMag) {
            maxMag = magnitudes[i];
            peakBin = i;
        }
    }
    
    // 4. Quadratic Interpolation for Peak Estimation
    // Refines the peak location between bins for higher precision
    if (peakBin > 0 && peakBin < magnitudes.length - 1) {
        const alpha = magnitudes[peakBin - 1];
        const beta = magnitudes[peakBin];
        const gamma = magnitudes[peakBin + 1];
        
        // Parabolic interpolation formula
        const p = 0.5 * (alpha - gamma) / (alpha - 2 * beta + gamma);
        return (peakBin + p) * binWidth;
    }
    
    return peakBin * binWidth;
  }
  
  /**
   * Custom Cooley-Tukey FFT implementation.
   * @param inputReal - The real part of the input signal.
   * @returns Array of magnitudes.
   */
  private computeFFT(inputReal: Float32Array): Float32Array {
    const n = inputReal.length;
    const m = Math.log2(n);
    if (Math.floor(m) !== m) throw new Error("FFT size must be power of 2");

    const real = new Float32Array(inputReal);
    const imag = new Float32Array(n); // Zero init

    // Bit-reverse
    let j = 0;
    for (let i = 0; i < n - 1; i++) {
      if (i < j) {
        const tempReal = real[j]; real[j] = real[i]; real[i] = tempReal;
        const tempImag = imag[j]; imag[j] = imag[i]; imag[i] = tempImag;
      }
      let k = n >> 1;
      while (k <= j) {
        j -= k;
        k >>= 1;
      }
      j += k;
    }

    // FFT Main Loop
    for (let s = 1; s <= m; s++) {
      const len = 1 << s;
      const halfLen = len >> 1;
      const angleStep = -Math.PI / halfLen;
      
      const wR_step = Math.cos(angleStep);
      const wI_step = Math.sin(angleStep);

      for (let k = 0; k < n; k += len) {
        let wR = 1.0;
        let wI = 0.0;
        for (let j = 0; j < halfLen; j++) {
          // Butterfly operations
          const tR = wR * real[k + j + halfLen] - wI * imag[k + j + halfLen];
          const tI = wR * imag[k + j + halfLen] + wI * real[k + j + halfLen];
          
          const uR = real[k + j];
          const uI = imag[k + j];

          real[k + j] = uR + tR;
          imag[k + j] = uI + tI;
          real[k + j + halfLen] = uR - tR;
          imag[k + j + halfLen] = uI - tI;

          const nextWR = wR * wR_step - wI * wI_step;
          const nextWI = wR * wI_step + wI * wR_step;
          wR = nextWR;
          wI = nextWI;
        }
      }
    }

    // Compute Magnitude
    const magnitudes = new Float32Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      magnitudes[i] = Math.sqrt(real[i] * real[i] + imag[i] * imag[i]);
    }

    return magnitudes;
  }

  /**
   * Analyzes the audio buffer to estimate the inherent reference frequency (tuning).
   * @param sensitivity - Sensitivity of detection (0-100).
   */
  public async detectInherentTuning(sensitivity: number = 50): Promise<number> {
    if (!this.audioBuffer) return 440;

    try {
      const sampleRate = this.audioBuffer.sampleRate;
      const startFrame = Math.floor(this.audioBuffer.length / 2);
      const length = Math.min(sampleRate * 4, this.audioBuffer.length - startFrame);
      
      const OfflineContextClass = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
      const offlineCtx = new OfflineContextClass(1, length, sampleRate);
      
      const source = offlineCtx.createBufferSource();
      const fragmentBuffer = offlineCtx.createBuffer(1, length, sampleRate);
      
      // Mix down to mono
      const inputData = this.audioBuffer.getChannelData(0).subarray(startFrame, startFrame + length);
      fragmentBuffer.copyToChannel(inputData, 0);
      source.buffer = fragmentBuffer;

      const analyser = offlineCtx.createAnalyser();
      analyser.fftSize = 4096;
      analyser.smoothingTimeConstant = 0;

      source.connect(analyser);
      analyser.connect(offlineCtx.destination);
      
      const floatData = inputData;
      const fftSize = 4096;
      const binWidth = sampleRate / fftSize;
      
      let totalWeightedDeviation = 0;
      let totalWeight = 0;

      const segments = 5;
      const segmentStep = Math.floor(floatData.length / segments);

      let threshold = 1.0;
      if (sensitivity < 50) {
          threshold = 5.0 - (sensitivity / 50) * 4.0; 
      } else {
          threshold = 1.0 - ((sensitivity - 50) / 50) * 0.9;
      }

      for(let s=0; s<segments; s++) {
        const offset = s * segmentStep;
        if(offset + fftSize > floatData.length) break;

        const chunk = floatData.subarray(offset, offset + fftSize);
        // Apply Hann Window
        const windowed = new Float32Array(fftSize);
        for(let i=0; i<fftSize; i++) {
           windowed[i] = chunk[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1)));
        }

        // FFT Range 200Hz - 1000Hz
        for (let bin = Math.floor(200 / binWidth); bin < Math.ceil(1000 / binWidth); bin++) {
           let real = 0;
           let imag = 0;
           const freq = bin * binWidth;
           
           // Correlation DFT
           for(let n=0; n<fftSize; n++) {
              const angle = (2 * Math.PI * bin * n) / fftSize;
              real += windowed[n] * Math.cos(angle);
              imag += windowed[n] * -Math.sin(angle);
           }
           
           const magnitude = Math.sqrt(real*real + imag*imag);
           
           if (magnitude > threshold) { 
             const n = 12 * Math.log2(freq / 440);
             const roundedN = Math.round(n);
             const deviation = n - roundedN; 
             
             if (Math.abs(deviation) < 0.4) { 
               totalWeightedDeviation += deviation * magnitude;
               totalWeight += magnitude;
             }
           }
        }
      }

      if (totalWeight === 0) return 440; 

      const avgDeviation = totalWeightedDeviation / totalWeight;
      const inferredA4 = 440 * Math.pow(2, avgDeviation / 12);
      
      return Math.max(420, Math.min(450, inferredA4));

    } catch (e) {
      console.warn("Tuning detection failed", e);
      return 440;
    }
  }

  public play(onEnded?: () => void): void {
    if (!this.context || !this.audioBuffer) return;

    if (this.context.state === 'suspended') {
      this.context.resume();
    }

    this.source = this.context.createBufferSource();
    this.source.buffer = this.audioBuffer;
    
    // Connect to Pre-Gain first
    if (this.preGainNode) {
      this.source.connect(this.preGainNode);
    }

    const startOffset = this.accumulatedBufferTime % this.audioBuffer.duration;

    this.applyTuning(this.currentMode, true);

    this.source.start(0, startOffset);
    
    this.lastTimestamp = this.context.currentTime;
    this.isPlaying = true;

    this.source.onended = () => {
      if (this.isPlaying) {
        this.isPlaying = false;
        this.accumulatedBufferTime = 0; 
        if (onEnded) onEnded();
      }
    };
  }

  public pause(): void {
    if (!this.source || !this.context) return;
    
    this.updateBufferPosition(); 
    this.source.stop();
    this.source.disconnect();
    this.source = null;
    this.isPlaying = false;
  }

  public stop(): void {
    if (this.source) {
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
    this.accumulatedBufferTime = 0;
    this.isPlaying = false;
  }

  public setVolume(value: number): void {
    if (this.gainNode) {
      // NOTE: Volume control should modulate the final output, 
      // but we are using gainNode as Makeup Gain.
      // Ideally, we'd have a separate Volume node, but adjusting Makeup Gain is acceptable for this scope.
      // We will assume 'value' is a multiplier on top of the makeup gain of 1.4
      this.gainNode.gain.setValueAtTime(1.4 * value, this.context!.currentTime);
    }
  }

  public setTuningMode(mode: TuningMode): void {
    if (this.isPlaying) {
      this.updateBufferPosition();
    }
    
    this.currentMode = mode;
    this.applyTuning(mode);
  }

  private updateBufferPosition(): void {
    if (!this.context || !this.isPlaying) return;
    
    const now = this.context.currentTime;
    const dt = now - this.lastTimestamp;
    
    // We must track time using the effective playback rate
    const ratio = this.currentMode === TuningMode.NATURAL_432 ? 432 / (this.sourceReferencePitch || 440) : 1;
    
    this.accumulatedBufferTime += dt * ratio;
    this.lastTimestamp = now;
  }

  private applyTuning(mode: TuningMode, instant = false): void {
    if (!this.source || !this.context || !this.bodyFilter || !this.resonanceFilter || !this.airFilter || !this.driveNode) return;
    
    const now = this.context.currentTime;
    // CRITICAL: Calculate ratio based on detected inherent pitch.
    // If input is 444Hz, we need to shift by 432/444 (~0.972), not 432/440 (~0.981).
    const srcPitch = this.sourceReferencePitch || 440;
    const ratio = mode === TuningMode.NATURAL_432 ? 432 / srcPitch : 1;
    
    // --- Audiophile Gain Staging ---
    // Pre-Gain is fixed at 0.707 (-3dB) to allow headroom.
    
    // EQ: Subtle coloring only. Reduced from 1.5dB to avoid midbass muddiness.
    // If Bypassed, gain is 0.
    const bodyGain = (mode === TuningMode.NATURAL_432 && !this.eqBypass.body) ? 0.6 : 0;       
    const resonanceGain = (mode === TuningMode.NATURAL_432 && !this.eqBypass.resonance) ? 0.3 : 0;  
    const airGain = (mode === TuningMode.NATURAL_432 && !this.eqBypass.air) ? 0.5 : 0;       
    
    // Drive: 
    // Standard 440: 1.0 (Clean pass-through of attenuated signal)
    // 432Hz: 0.95 (Slight attenuation before hitting saturation curve to prevent clipping on EQ boosts)
    const driveGain = mode === TuningMode.NATURAL_432 ? 0.95 : 1.0; 

    this.source.playbackRate.cancelScheduledValues(now);
    this.bodyFilter.gain.cancelScheduledValues(now);
    this.resonanceFilter.gain.cancelScheduledValues(now);
    this.airFilter.gain.cancelScheduledValues(now);
    this.driveNode.gain.cancelScheduledValues(now);

    if (instant) {
      this.source.playbackRate.value = ratio;
      this.bodyFilter.gain.value = bodyGain;
      this.resonanceFilter.gain.value = resonanceGain;
      this.airFilter.gain.value = airGain;
      this.driveNode.gain.value = driveGain;
    } else {
      const rampTime = 0.15; 
      this.source.playbackRate.setValueAtTime(this.source.playbackRate.value, now);
      this.source.playbackRate.linearRampToValueAtTime(ratio, now + rampTime);
      this.bodyFilter.gain.setValueAtTime(this.bodyFilter.gain.value, now);
      this.bodyFilter.gain.linearRampToValueAtTime(bodyGain, now + rampTime);
      this.resonanceFilter.gain.setValueAtTime(this.resonanceFilter.gain.value, now);
      this.resonanceFilter.gain.linearRampToValueAtTime(resonanceGain, now + rampTime);
      this.airFilter.gain.setValueAtTime(this.airFilter.gain.value, now);
      this.airFilter.gain.linearRampToValueAtTime(airGain, now + rampTime);
      this.driveNode.gain.setValueAtTime(this.driveNode.gain.value, now);
      this.driveNode.gain.linearRampToValueAtTime(driveGain, now + rampTime);
    }
  }

  public getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  public getIsPlaying(): boolean {
    return this.isPlaying;
  }
  
  public getDuration(): number {
    return this.audioBuffer ? this.audioBuffer.duration : 0;
  }

  // --- Audiophile Offline Export ---
  /**
   * Exports the audio with the current tuning and processing applied.
   * @param mode - The tuning mode to export.
   * @returns A Blob containing the WAV file.
   */
  public async exportAudio(mode: TuningMode): Promise<Blob> {
    if (!this.audioBuffer) throw new Error("No audio loaded");

    const srcPitch = this.sourceReferencePitch || 440;
    const ratio = mode === TuningMode.NATURAL_432 ? 432 / srcPitch : 1;
    const outputDuration = this.audioBuffer.duration / ratio;
    const sampleRate = this.audioBuffer.sampleRate;

    const OfflineContextClass = window.OfflineAudioContext || (window as any).webkitOfflineAudioContext;
    
    const offlineCtx = new OfflineContextClass(
      this.audioBuffer.numberOfChannels,
      Math.ceil(outputDuration * sampleRate),
      sampleRate
    );

    const source = offlineCtx.createBufferSource();
    source.buffer = this.audioBuffer;
    source.playbackRate.value = ratio;

    // --- Recreate High-End Chain for Export ---
    
    // 0. Pre-Gain (Match Playback)
    const preGain = offlineCtx.createGain();
    preGain.gain.value = 0.707;

    const bodyFilter = offlineCtx.createBiquadFilter();
    bodyFilter.type = 'lowshelf';
    bodyFilter.frequency.value = 60;
    // Check bypass state
    bodyFilter.gain.value = (mode === TuningMode.NATURAL_432 && !this.eqBypass.body) ? 0.6 : 0;

    const resonanceFilter = offlineCtx.createBiquadFilter();
    resonanceFilter.type = 'peaking';
    resonanceFilter.frequency.value = 432;
    resonanceFilter.Q.value = 0.8;
    resonanceFilter.gain.value = (mode === TuningMode.NATURAL_432 && !this.eqBypass.resonance) ? 0.3 : 0;

    const airFilter = offlineCtx.createBiquadFilter();
    airFilter.type = 'highshelf';
    airFilter.frequency.value = 16000;
    airFilter.gain.value = (mode === TuningMode.NATURAL_432 && !this.eqBypass.air) ? 0.5 : 0;

    const driveNode = offlineCtx.createGain();
    driveNode.gain.value = mode === TuningMode.NATURAL_432 ? 0.95 : 1.0;

    const saturator = offlineCtx.createWaveShaper();
    saturator.curve = this.makeSaturationCurve(this.currentSaturationType, 8192);
    saturator.oversample = '4x';

    const compressor = offlineCtx.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 30;
    compressor.ratio.value = 1.5;
    compressor.attack.value = 0.03;
    compressor.release.value = 0.25;
    
    // Output Makeup Gain
    const makeupGain = offlineCtx.createGain();
    makeupGain.gain.value = 1.4;

    // Connect Export Chain
    source.connect(preGain);
    preGain.connect(bodyFilter);
    bodyFilter.connect(resonanceFilter);
    resonanceFilter.connect(airFilter);
    airFilter.connect(driveNode);
    driveNode.connect(saturator);
    saturator.connect(compressor);
    compressor.connect(makeupGain);
    makeupGain.connect(offlineCtx.destination);

    source.start(0);

    const renderedBuffer = await offlineCtx.startRendering();
    return this.bufferToWav(renderedBuffer);
  }

  private bufferToWav(buffer: AudioBuffer): Blob {
    const numOfChan = buffer.numberOfChannels;
    const length = buffer.length * numOfChan * 2 + 44;
    const bufferArr = new ArrayBuffer(length);
    const view = new DataView(bufferArr);
    const channels = [];
    let i, sample, offset = 0, pos = 0;

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + buffer.length * numOfChan * 2, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); 
    view.setUint16(22, numOfChan, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * 2 * numOfChan, true);
    view.setUint16(32, numOfChan * 2, true);
    view.setUint16(34, 16, true); 
    writeString(view, 36, 'data');
    view.setUint32(40, buffer.length * numOfChan * 2, true);

    for (i = 0; i < buffer.numberOfChannels; i++)
      channels.push(buffer.getChannelData(i));

    offset = 44;
    while (pos < buffer.length) {
      for (i = 0; i < numOfChan; i++) {
        const input = channels[i][pos];
        const dither = (Math.random() - Math.random()) * (0.5 / 32768); 
        
        let sampleWithDither = Math.max(-1, Math.min(1, input + dither));
        
        sampleWithDither = (0.5 + sampleWithDither < 0 ? sampleWithDither * 32768 : sampleWithDither * 32767) | 0;
        
        view.setInt16(offset, sampleWithDither, true);
        offset += 2;
      }
      pos++;
    }

    function writeString(view: DataView, offset: number, string: string) {
      for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
      }
    }

    return new Blob([bufferArr], { type: 'audio/wav' });
  }
}

export const audioService = new AudioService();