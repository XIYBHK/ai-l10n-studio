import i18n from '../i18n/config';
import { open, save } from '@tauri-apps/plugin-dialog';
import type { LocalizationFormatId, PODocument, WorkspaceDocument } from '../types/tauri';
import type { UnifiedDocument } from '../types/generated/UnifiedDocument';
import type { DiskBase } from '../types/generated/DiskBase';
import type { FileFormat, FileMetadata } from '../types/fileFormat';
import { invoke } from './apiClient';

function fileExtension(filePath: string): string {
  const name = filePath.split(/[/\\]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function localizationFormatForPath(filePath: string): LocalizationFormatId | undefined {
  const extension = fileExtension(filePath);
  if (extension === 'po' || extension === 'pot') return 'po';
  if (extension === 'json' || extension === 'csv') return extension;
}

export const localizationFileCommands = {
  async parse(filePath: string): Promise<WorkspaceDocument> {
    if (localizationFormatForPath(filePath) === 'po' || fileExtension(filePath) === 'txt') {
      return invoke<PODocument>(
        'parse_po_file',
        { filePath },
        {
          errorMessage: i18n.t('errors.ipc.parsePo'),
        }
      );
    }
    const { document, format, formatMetadata } = await invoke<UnifiedDocument>(
      'parse_localization_file',
      { filePath },
      { errorMessage: i18n.t('errors.ipc.parseLocalization') }
    );
    return { ...document, format, formatMetadata };
  },

  async snapshotDestination(filePath: string): Promise<DiskBase> {
    return invoke<DiskBase>(
      'snapshot_localization_save_destination',
      { filePath },
      { silent: true }
    );
  },

  async save(
    filePath: string,
    { format, formatMetadata, ...document }: WorkspaceDocument,
    destinationBase?: DiskBase
  ): Promise<DiskBase> {
    const destination = destinationBase ? { destinationBase } : {};
    if (format && format !== 'po') {
      return invoke<DiskBase>(
        'save_localization_file',
        {
          filePath,
          ...destination,
          document: {
            format,
            document,
            formatMetadata: formatMetadata ?? null,
          } satisfies UnifiedDocument,
        },
        { silent: true }
      );
    }
    const outputFormat = localizationFormatForPath(filePath);
    if (outputFormat && outputFormat !== 'po') {
      throw new Error(i18n.t('fileDialogs.poExtension'));
    }
    return invoke<DiskBase>(
      'save_po_file',
      { filePath, document, ...destination },
      { silent: true }
    );
  },
};

export const fileFormatCommands = {
  async detect(filePath: string): Promise<FileFormat> {
    return invoke<FileFormat>(
      'detect_file_format',
      { filePath },
      { errorMessage: i18n.t('errors.ipc.detectFormat') }
    );
  },

  async getMetadata(filePath: string): Promise<FileMetadata> {
    return invoke<FileMetadata>(
      'get_file_metadata',
      { filePath },
      { errorMessage: i18n.t('errors.ipc.fileMetadata') }
    );
  },
};

export const dialogCommands = {
  async openFile(): Promise<string | null> {
    const result = await open({
      title: i18n.t('fileDialogs.importLocalization'),
      multiple: false,
      directory: false,
      filters: [
        { name: i18n.t('fileDialogs.localizationFiles'), extensions: ['po', 'json', 'csv'] },
        { name: i18n.t('fileDialogs.allFiles'), extensions: ['*'] },
      ],
    });
    return result;
  },

  async saveFile(
    format: LocalizationFormatId = 'po',
    defaultPath?: string
  ): Promise<string | null> {
    if (format !== 'po') {
      const isCsv = format === 'csv';
      const path = await save({
        title: isCsv ? i18n.t('fileDialogs.saveCsv') : i18n.t('fileDialogs.saveJson'),
        defaultPath: defaultPath ?? `messages.${format}`,
        filters: [
          {
            name: isCsv ? i18n.t('fileDialogs.csvFiles') : i18n.t('fileDialogs.jsonFiles'),
            extensions: [format],
          },
        ],
      });
      if (!path) return null;
      if (!fileExtension(path)) return `${path}.${format}`;
      if (localizationFormatForPath(path) !== format) {
        throw new Error(
          isCsv ? i18n.t('fileDialogs.csvExtension') : i18n.t('fileDialogs.jsonExtension')
        );
      }
      return path;
    }
    const result = await save({
      title: i18n.t('fileDialogs.savePo'),
      filters: [
        { name: i18n.t('fileDialogs.poFiles'), extensions: ['po'] },
        { name: i18n.t('fileDialogs.allFiles'), extensions: ['*'] },
      ],
    });
    return result;
  },
};
