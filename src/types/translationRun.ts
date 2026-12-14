import type { BatchFailure } from './generated/BatchFailure';

export interface InterruptedTranslation {
  revision: number;
  targetLanguage: string;
  refine: boolean;
  completed: number;
  attempted: number;
  cancelled: boolean;
  reason?: string;
  failure?: BatchFailure;
  locations: {
    entryIndex: number;
    pluralIndex: number | null;
    line: number;
  }[];
  remaining: { entryIndex: number; pluralIndex: number | null; entryVersion: number }[];
}
