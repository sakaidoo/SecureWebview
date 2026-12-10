export type FileCategory = 'pdf' | 'image' | 'code';

export interface ProtectedFileItem {
  id: string;
  name: string;
  extension: string;
  category: FileCategory;
  sizeBytes: number;
  uploadedAt: number;
  mimeType: string;
  /** Raw bytes stored strictly in memory for canvas rendering; wiped immediately on revocation */
  buffer?: ArrayBuffer;
  /** Text content for .txt, .cs, .cpp and related text/code files */
  textContent?: string;
  /** Dimensions or page count populated after initial canvas preview */
  pageCount?: number;
  lineCount?: number;
}

export interface SecurityViolation {
  code:
    | 'USERSCRIPT_DETECTED'
    | 'DOM_TAMPERING'
    | 'CANVAS_EXTRACTION'
    | 'DEVTOOLS_ATTEMPT'
    | 'SCREEN_CAPTURE_API'
    | 'SCREENSHOT_ATTEMPT'
    | 'COPY_ATTEMPT'
    | 'TEXT_SELECTION_ATTEMPT'
    | 'PRINT_ATTEMPT'
    | 'FOCUS_LOST'
    | 'PROTECTION_BYPASS';
  reason: string;
  timestamp: number;
}
