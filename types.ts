export interface AudioFile {
  name: string;
  url: string;
  buffer: AudioBuffer;
}

export enum TuningMode {
  STANDARD_440 = 'STANDARD_440',
  NATURAL_432 = 'NATURAL_432'
}

export interface AnalysisResult {
  estimatedFrequency: number;
  isStandardTuning: boolean;
}

export type SaturationType = 'tube' | 'tape' | 'clean';

export interface AudioSettings {
  fftSize: number;
  smoothingTimeConstant: number;
  saturationType: SaturationType;
  bypassBody: boolean;
  bypassResonance: boolean;
  bypassAir: boolean;
}