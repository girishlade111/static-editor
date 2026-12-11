/**
 * Static Editor — Backup and Restore Types & Invariants
 */
import type { EditorStyle } from '../projects/projectDatabase';
import type { ProjectFile, ProjectType } from '../../types/files';

/** Formal schema version for the backup archive format. */
export const BACKUP_FORMAT_NAME = 'static-editor-backup' as const;
export const BACKUP_FORMAT_VERSION = 1 as const;
export const BACKUP_INTEGRITY_ALGORITHM = 'SHA-256' as const;

export const BACKUP_MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;
export const BACKUP_MAX_FILES_COUNT = 2500;
export const BACKUP_MAX_ENTRY_SIZE_BYTES = 25 * 1024 * 1024;

export const ALLOWLISTED_PREFERENCE_KEYS = [
  'static_editor_theme',
  'theme',
  'static-editor-settings',
  'static_editor_custom_templates',
  'static-editor-format-settings',
  'static_editor_device_preset',
  'static_editor_onboarded',
] as const;

export type AllowlistedPreferenceKey = typeof ALLOWLISTED_PREFERENCE_KEYS[number];

export interface BackupProjectMeta {
  id: string;
  name: string;
  createdAt: number;
  lastOpenedAt: number;
  editorStyle: EditorStyle;
  projectType: ProjectType;
  entry?: string;
  fileCount: number;
  [key: string]: unknown;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT_NAME | 'gb-coder-backup';
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  application: 'Static Editor' | 'GB Coder';
  applicationVersion?: string;
  createdAt: number;
  exportedAt: string;
  sourceOrigin: string;
  exportedProjectCount: number;
  exportedFileCount: number;
  workspaceIncluded: boolean;
  preferencesIncluded: boolean;
  integrityAlgorithm: typeof BACKUP_INTEGRITY_ALGORITHM;
  projects: BackupProjectMeta[];
}

export type BackupChecksums = Record<string, string>;

export interface BackupProjectPayload {
  metadata: BackupProjectMeta;
  files: ProjectFile[];
}

export interface BackupData {
  manifest: BackupManifest;
  projects: BackupProjectPayload[];
  workspace?: null;
  preferences?: Record<string, string>;
  checksums: BackupChecksums;
}

export type RestoreProjectAction = 'create_new' | 'create_copy' | 'skip';

export interface RestorePlanProject {
  originalId: string;
  targetId: string;
  name: string;
  targetName: string;
  fileCount: number;
  projectType: ProjectType;
  editorStyle: EditorStyle;
  action: RestoreProjectAction;
  conflict: boolean;
  files: ProjectFile[];
  metadata: BackupProjectMeta;
}

export interface RestorePlan {
  manifest: BackupManifest;
  projects: RestorePlanProject[];
  hasWorkspace: boolean;
  restoreWorkspace: boolean;
  hasPreferences: boolean;
  restorePreferences: boolean;
  totalFilesToRestore: number;
  conflictsCount: number;
}

export interface RestoreAnalysis {
  valid: boolean;
  error?: string;
  warnings: string[];
  plan: RestorePlan;
  rawArchiveData: BackupData;
}

export interface RestoreExecutionResult {
  success: boolean;
  restoredProjectCount: number;
  restoredFileCount: number;
  restoredProjects: Array<{ id: string; name: string }>;
  restoredWorkspace: boolean;
  restoredPreferences: boolean;
  errors?: string[];
}

export interface BackupExportResult {
  success: boolean;
  filename: string;
  sizeBytes: number;
  projectCount: number;
  fileCount: number;
  blob: Blob;
  manifest: BackupManifest;
}

export type BackupProgressCallback = (stage: string, percent: number) => void;
