export interface BassHistoryEntry {
  sensitivity: number;
  frequency: number;
  timestamp: number;
}

export interface AnalysisData {
  pitch: number;
  bassPitch?: number; // Optional to support backward compatibility with old cache
  isHiRes: boolean;
  sensitivity: number;
  bassSensitivity?: number; // New field for bass detection sensitivity
  bassHistory?: BassHistoryEntry[];
}

export interface CachedAudioBuffer {
  sampleRate: number;
  channels: Float32Array[];
}

// Internal storage structure for unified file analysis
interface StoredFileAnalysis {
  results: Record<number, AnalysisData>;
  history: BassHistoryEntry[];
}

const DB_NAME = 'ZenTunerDB';
const DB_VERSION = 1;
const STORE_ANALYSIS = 'analysis';
const STORE_BUFFERS = 'audio_buffers';

class CacheService {
  private dbPromise: Promise<IDBDatabase>;

  constructor() {
    // Initialize IndexedDB
    this.dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      
      request.onerror = () => {
        console.error('IndexedDB error:', request.error);
        reject(request.error);
      };

      request.onsuccess = () => {
        resolve(request.result);
      };

      request.onupgradeneeded = (e) => {
        const db = (e.target as IDBOpenDBRequest).result;
        
        // Store for lightweight analysis metadata
        if (!db.objectStoreNames.contains(STORE_ANALYSIS)) {
          db.createObjectStore(STORE_ANALYSIS);
        }
        
        // Store for heavyweight audio buffer data
        if (!db.objectStoreNames.contains(STORE_BUFFERS)) {
          db.createObjectStore(STORE_BUFFERS);
        }
      };
    });
  }

  private generateKey(file: File, suffix: string = ''): string {
    return `${file.name}_${file.size}_${file.lastModified}${suffix}`;
  }

  // --- Analysis Cache ---

  /**
   * Saves the analysis result to IndexedDB.
   * Maintains a history of bass detection results and results per sensitivity.
   * @param file - The audio file processed.
   * @param data - The analysis data to save.
   */
  public async saveAnalysis(file: File, data: AnalysisData): Promise<void> {
    try {
      const db = await this.dbPromise;
      // Use a unified master key for this file to share history across sensitivities
      const key = this.generateKey(file, '_master');
      
      const transaction = db.transaction(STORE_ANALYSIS, 'readwrite');
      const store = transaction.objectStore(STORE_ANALYSIS);
      
      // Get existing data first
      const getRequest = store.get(key);
      
      return new Promise((resolve, reject) => {
        getRequest.onsuccess = () => {
          const existing: StoredFileAnalysis = getRequest.result || { results: {}, history: [] };
          
          // Update Results Map
          existing.results[data.sensitivity] = data;
          
          // Update History (Add new entry)
          if (data.bassPitch !== undefined) {
             const newEntry: BassHistoryEntry = {
                 // Use bassSensitivity if available, else fallback to pitch sensitivity (for compatibility)
                 sensitivity: data.bassSensitivity !== undefined ? data.bassSensitivity : data.sensitivity,
                 frequency: data.bassPitch,
                 timestamp: Date.now()
             };
             
             // Optional: Remove older entry for same sensitivity to keep history clean? 
             // Or keep all to show drift? Let's keep a max of 20 items.
             existing.history.push(newEntry);
             
             // Sort by timestamp desc
             existing.history.sort((a, b) => b.timestamp - a.timestamp);
             if (existing.history.length > 20) {
                 existing.history = existing.history.slice(0, 20);
             }
          }

          // Save back
          store.put(existing, key);
        };
        
        getRequest.onerror = () => reject(getRequest.error);
        
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
    } catch (e) {
      console.warn('Failed to save analysis', e);
    }
  }

  /**
   * Loads analysis data from the cache.
   * Falls back to legacy keys if the unified storage is empty.
   * @param file - The audio file to look up.
   * @param sensitivity - The sensitivity level used for detection.
   * @returns The analysis data or null if not found.
   */
  public async loadAnalysis(file: File, sensitivity: number = 50): Promise<AnalysisData | null> {
    try {
      const db = await this.dbPromise;
      // Try load from master key first (New Format)
      const key = this.generateKey(file, '_master');
      
      const transaction = db.transaction(STORE_ANALYSIS, 'readonly');
      const store = transaction.objectStore(STORE_ANALYSIS);
      const request = store.get(key);

      return new Promise((resolve, reject) => {
          request.onsuccess = () => {
             const stored: StoredFileAnalysis = request.result;
             
             if (stored && stored.results && stored.results[sensitivity]) {
                 const result = stored.results[sensitivity];
                 // Inject full history into the result
                 result.bassHistory = stored.history;
                 resolve(result);
             } else {
                 // Fallback: Try loading old format (single key per sensitivity)
                 // This ensures backward compatibility if user has data from previous version
                 const oldKey = this.generateKey(file, `_s${sensitivity}`);
                 const oldRequest = store.get(oldKey);
                 
                 oldRequest.onsuccess = () => {
                     resolve(oldRequest.result || null);
                 };
                 oldRequest.onerror = () => resolve(null); // Fail gracefully
             }
          };
          request.onerror = () => reject(request.error);
      });
    } catch (e) {
      console.warn('Failed to load analysis', e);
      return null;
    }
  }

  // --- Audio Buffer Cache ---

  /**
   * Saves the decoded audio buffer to IndexedDB.
   * This avoids re-decoding the audio file (which is CPU intensive) on subsequent loads.
   * @param file - The original audio file.
   * @param data - The decoded audio data (channels and sample rate).
   */
  public async saveBuffer(file: File, data: CachedAudioBuffer): Promise<void> {
    try {
      const db = await this.dbPromise;
      const key = this.generateKey(file, '_buffer');
      
      const transaction = db.transaction(STORE_BUFFERS, 'readwrite');
      const store = transaction.objectStore(STORE_BUFFERS);
      store.put(data, key);

      // Simple LRU-like cleanup: If too many items, delete oldest? 
      // Omitted for simplicity, but IndexedDB quotas apply.
      
      return new Promise((resolve, reject) => {
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
      });
    } catch (e) {
      console.warn('Failed to save buffer', e);
    }
  }

  /**
   * Loads the decoded audio buffer from IndexedDB.
   * @param file - The audio file to look up.
   * @returns The cached audio buffer data or null if not found.
   */
  public async loadBuffer(file: File): Promise<CachedAudioBuffer | null> {
    try {
      const db = await this.dbPromise;
      const key = this.generateKey(file, '_buffer');
      
      const transaction = db.transaction(STORE_BUFFERS, 'readonly');
      const store = transaction.objectStore(STORE_BUFFERS);
      const request = store.get(key);

      return new Promise((resolve, reject) => {
          request.onsuccess = () => resolve(request.result || null);
          request.onerror = () => reject(request.error);
      });
    } catch (e) {
      console.warn('Failed to load buffer', e);
      return null;
    }
  }
}

export const cacheService = new CacheService();