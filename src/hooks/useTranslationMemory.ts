import useSWR from 'swr';
import { useCallback } from 'react';
import { translationMemoryCommands } from '../services/termCommands';
import type { TranslationMemorySnapshot } from '../types/generated/TranslationMemorySnapshot';

export const TRANSLATION_MEMORY_KEY = 'translation_memory';

export function useTranslationMemory() {
  const { data, error, isLoading, mutate } = useSWR<TranslationMemorySnapshot>(
    TRANSLATION_MEMORY_KEY,
    () => translationMemoryCommands.get(),
    {
      keepPreviousData: true,
      revalidateOnMount: false,
      revalidateOnFocus: false,
      revalidateOnReconnect: false,
      dedupingInterval: 2000,
    }
  );
  // Join the IPC read to the SWR mutation so an older response cannot replace a later one.
  const readSnapshot = useCallback(() => mutate(translationMemoryCommands.get(), false), [mutate]);

  return {
    tm: data,
    error,
    isLoading: !!isLoading,
    readSnapshot,
    refresh: mutate,
    mutate,
  } as const;
}
