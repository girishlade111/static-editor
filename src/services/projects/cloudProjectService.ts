/**
 * Standalone Static Editor Cloud Project Service.
 *
 * Coordinates private cloud project metadata (`public.cloud_projects`)
 * and isolated project file snapshots (`static-editor-projects` bucket).
 *
 * Security & Boundary Contracts:
 * - Operates strictly through the authenticated user's session (`auth.uid()`).
 * - Row Level Security on `public.cloud_projects` enforces `owner_id = auth.uid()`.
 * - Storage RLS restricts operations strictly to `<owner_id>/<project_id>/revisions/<rev>.json`.
 * - Enforces immutable revisioned storage paths and optimistic concurrency checks.
 * - Never auto-uploads guest projects; all cloud actions require explicit user intent.
 */
import type { ProjectFile, ProjectType } from '../../types/files';
import type { EditorStyle, ProjectRecord } from './projectDatabase';
import { getSupabaseClient } from '../auth/supabaseClient';

export const CLOUD_STORAGE_BUCKET = 'static-editor-projects';

export type CloudProjectErrorCode =
  | 'UNCONFIGURED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'TRANSIENT'
  | 'STORAGE_ERROR';

export class CloudProjectServiceError extends Error {
  readonly code: CloudProjectErrorCode;
  readonly retryable: boolean;

  constructor(code: CloudProjectErrorCode, message: string, retryable = false) {
    super(message);
    this.name = 'CloudProjectServiceError';
    this.code = code;
    this.retryable = retryable;
  }
}

export class CloudSyncConflictError extends Error {
  readonly code: CloudProjectErrorCode = 'CONFLICT';
  readonly currentRevision: number;
  readonly expectedRevision: number;

  constructor(currentRevision: number, expectedRevision: number) {
    super(
      `Cloud conflict detected: project has revision ${currentRevision}, but local was at ${expectedRevision}. Choose overwrite or save as a copy.`,
    );
    this.name = 'CloudSyncConflictError';
    this.currentRevision = currentRevision;
    this.expectedRevision = expectedRevision;
  }
}

export interface CloudProjectRecord {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  project_type: ProjectType;
  editor_style: EditorStyle;
  source_provider: 'local' | 'github';
  source_repo_full_name: string | null;
  source_repo_id: number | null;
  source_branch: string | null;
  cloud_revision: number;
  storage_path: string;
  file_count: number;
  entry: string | null;
  created_at: string;
  updated_at: string;
  last_synced_at: string;
}

export interface CloudProjectSnapshot {
  version: 1;
  projectId: string;
  name: string;
  projectType: ProjectType;
  editorStyle: EditorStyle;
  entry?: string;
  files: ProjectFile[];
  exportedAt: string;
}

export interface CloudBackupBundle {
  format: 'static-editor-cloud-backup';
  version: 1;
  exportedAt: string;
  ownerId: string;
  projects: CloudProjectSnapshot[];
}

export interface CreateCloudProjectInput {
  name: string;
  description?: string;
  project_type: ProjectType;
  editor_style?: EditorStyle;
  source_provider?: 'local' | 'github';
  source_repo_full_name?: string | null;
  source_repo_id?: number | null;
  source_branch?: string | null;
  entry?: string;
  files: ProjectFile[];
}

export interface SaveCloudProjectOptions {
  name?: string;
  description?: string;
  entry?: string;
  expectedRevision?: number;
  forceOverwrite?: boolean;
  attemptId?: string;
}

const MAX_TRANSIENT_RETRIES = 2;

const isTransientErrorMessage = (msg: string): boolean => {
  const lower = msg.toLowerCase();
  return (
    lower.includes('network') ||
    lower.includes('fetch') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('429')
  );
};

async function withRetry<T>(operation: () => Promise<T>, maxRetries = MAX_TRANSIENT_RETRIES): Promise<T> {
  let attempt = 0;
  let lastError: unknown;
  while (attempt <= maxRetries) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      const shouldRetry =
        err instanceof CloudProjectServiceError
          ? err.retryable
          : err instanceof Error && isTransientErrorMessage(err.message);
      if (!shouldRetry || attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      attempt += 1;
    }
  }
  throw lastError;
}

const requireAuthenticatedOwner = async (): Promise<{
  client: NonNullable<ReturnType<typeof getSupabaseClient>>;
  ownerId: string;
}> => {
  const client = getSupabaseClient();
  if (!client) {
    throw new CloudProjectServiceError('UNCONFIGURED', 'Supabase client is not configured.');
  }

  const {
    data: { session },
    error,
  } = await client.auth.getSession();

  if (error || !session?.user?.id) {
    throw new CloudProjectServiceError('UNAUTHENTICATED', 'Must be authenticated to access cloud projects.');
  }
  if (typeof session.expires_at === 'number' && session.expires_at * 1000 <= Date.now()) {
    throw new CloudProjectServiceError('UNAUTHENTICATED', 'Authentication session expired. Please sign in again.');
  }

  return { client, ownerId: session.user.id };
};

const validateProjectNameInput = (rawName: string): string => {
  const trimmed = rawName.trim();
  if (!trimmed || trimmed.length > 100) {
    throw new CloudProjectServiceError('VALIDATION', 'Project name must be between 1 and 100 characters.');
  }
  return trimmed;
};

const normalizeProjectType = (value: unknown): ProjectType =>
  value === 'react' || value === 'vue' ? value : 'plain';

/**
 * Verifies a storage path belongs strictly to `<ownerId>/...` before storage access.
 */
export const assertStorageOwnership = (ownerId: string, storagePath: string): void => {
  if (!storagePath || storagePath.includes('..') || storagePath.includes('\\')) {
    throw new CloudProjectServiceError('VALIDATION', 'Malformed cloud storage path.');
  }
  if (!storagePath.startsWith(`${ownerId}/`)) {
    throw new CloudProjectServiceError('FORBIDDEN', 'Cross-user storage path access denied.');
  }
};

/** Returns all cloud projects owned by the currently authenticated user. */
export const listCloudProjects = async (): Promise<CloudProjectRecord[]> => {
  const client = getSupabaseClient();
  if (!client) return [];

  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.user?.id) return [];

  return await withRetry(async () => {
    const { data, error } = await client
      .from('cloud_projects')
      .select('*')
      .eq('owner_id', session.user.id)
      .order('updated_at', { ascending: false });

    if (error) {
      if (isTransientErrorMessage(error.message)) {
        throw new CloudProjectServiceError('TRANSIENT', error.message, true);
      }
      console.warn('[CloudProjectService] listCloudProjects notice:', error.message);
      return [];
    }

    return (data as CloudProjectRecord[]) || [];
  });
};

/** Fetches a single cloud project owned by the active user. */
export const getCloudProject = async (id: string): Promise<CloudProjectRecord | null> => {
  const client = getSupabaseClient();
  if (!client || !id) return null;

  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.user?.id) return null;

  return await withRetry(async () => {
    const { data, error } = await client
      .from('cloud_projects')
      .select('*')
      .eq('id', id)
      .eq('owner_id', session.user.id)
      .maybeSingle();

    if (error) {
      if (isTransientErrorMessage(error.message)) {
        throw new CloudProjectServiceError('TRANSIENT', error.message, true);
      }
      console.warn('[CloudProjectService] getCloudProject notice:', error.message);
      return null;
    }

    return (data as CloudProjectRecord) || null;
  });
};

/**
 * Uploads project files snapshot to private Supabase Storage and creates
 * the corresponding `public.cloud_projects` record under `owner_id`.
 */
export const createCloudProject = async (
  input: CreateCloudProjectInput,
): Promise<CloudProjectRecord> => {
  const { client, ownerId } = await requireAuthenticatedOwner();
  const cleanName = validateProjectNameInput(input.name);
  const projectId = crypto.randomUUID();
  const projectType = normalizeProjectType(input.project_type);
  const storagePath = `${ownerId}/${projectId}/revisions/1.json`;

  const snapshot: CloudProjectSnapshot = {
    version: 1,
    projectId,
    name: cleanName,
    projectType,
    editorStyle: 'plain',
    entry: input.entry || 'index.html',
    files: input.files,
    exportedAt: new Date().toISOString(),
  };

  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });

  await withRetry(async () => {
    const { error: uploadError } = await client.storage
      .from(CLOUD_STORAGE_BUCKET)
      .upload(storagePath, blob, {
        contentType: 'application/json',
        upsert: false,
      });

    if (uploadError) {
      throw new CloudProjectServiceError(
        'STORAGE_ERROR',
        `Failed to upload project files to storage: ${uploadError.message}`,
        isTransientErrorMessage(uploadError.message),
      );
    }
  });

  const newRecord = {
    id: projectId,
    owner_id: ownerId,
    name: cleanName,
    description: (input.description || '').trim(),
    project_type: projectType,
    editor_style: 'plain' as const,
    source_provider: input.source_provider || 'local',
    source_repo_full_name: input.source_repo_full_name || null,
    source_repo_id: input.source_repo_id || null,
    source_branch: input.source_branch || null,
    cloud_revision: 1,
    storage_path: storagePath,
    file_count: input.files.length,
    entry: input.entry || 'index.html',
  };

  const { data, error: insertError } = await client
    .from('cloud_projects')
    .insert(newRecord)
    .select('*')
    .single();

  if (insertError) {
    void client.storage.from(CLOUD_STORAGE_BUCKET).remove([storagePath]);
    throw new CloudProjectServiceError(
      'STORAGE_ERROR',
      `Failed to save cloud project metadata: ${insertError.message}`,
    );
  }

  return data as CloudProjectRecord;
};

/**
 * Saves updated project files to an existing cloud project with optimistic concurrency control.
 */
export const saveProjectToCloud = async (
  cloudProjectId: string,
  files: ProjectFile[],
  options?: SaveCloudProjectOptions,
): Promise<CloudProjectRecord> => {
  const { client, ownerId } = await requireAuthenticatedOwner();

  const existing = await getCloudProject(cloudProjectId);
  if (!existing) {
    throw new CloudProjectServiceError('NOT_FOUND', `Cloud project not found: ${cloudProjectId}`);
  }
  if (existing.owner_id !== ownerId) {
    throw new CloudProjectServiceError('FORBIDDEN', 'Cannot modify a cloud project owned by another user.');
  }

  if (
    options?.expectedRevision !== undefined &&
    !options.forceOverwrite &&
    existing.cloud_revision !== options.expectedRevision
  ) {
    throw new CloudSyncConflictError(existing.cloud_revision, options.expectedRevision);
  }

  const nextName = options?.name ? validateProjectNameInput(options.name) : existing.name;
  const nextRevision = existing.cloud_revision + 1;
  const attemptSuffix = options?.attemptId ? `-${options.attemptId}` : '';
  const newStoragePath = `${ownerId}/${cloudProjectId}/revisions/${nextRevision}${attemptSuffix}.json`;

  const snapshot: CloudProjectSnapshot = {
    version: 1,
    projectId: cloudProjectId,
    name: nextName,
    projectType: normalizeProjectType(existing.project_type),
    editorStyle: 'plain',
    entry: options?.entry || existing.entry || 'index.html',
    files,
    exportedAt: new Date().toISOString(),
  };

  const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });

  await withRetry(async () => {
    const { error: uploadError } = await client.storage
      .from(CLOUD_STORAGE_BUCKET)
      .upload(newStoragePath, blob, {
        contentType: 'application/json',
        upsert: false,
      });

    if (uploadError) {
      throw new CloudProjectServiceError(
        'STORAGE_ERROR',
        `Failed to upload updated snapshot: ${uploadError.message}`,
        isTransientErrorMessage(uploadError.message),
      );
    }
  });

  const updatePayload: Record<string, unknown> = {
    cloud_revision: nextRevision,
    storage_path: newStoragePath,
    file_count: files.length,
    editor_style: 'plain',
    last_synced_at: new Date().toISOString(),
  };

  if (options?.name) updatePayload.name = nextName;
  if (options?.description !== undefined) updatePayload.description = options.description.trim();
  if (options?.entry) updatePayload.entry = options.entry;

  let updateQuery = client
    .from('cloud_projects')
    .update(updatePayload)
    .eq('id', cloudProjectId)
    .eq('owner_id', ownerId);

  if (options?.expectedRevision !== undefined && !options.forceOverwrite) {
    updateQuery = updateQuery.eq('cloud_revision', options.expectedRevision);
  }

  const { data, error: updateError } = await updateQuery.select('*').maybeSingle();

  if (updateError) {
    void client.storage.from(CLOUD_STORAGE_BUCKET).remove([newStoragePath]);
    throw new CloudProjectServiceError(
      'STORAGE_ERROR',
      `Failed to update cloud project metadata: ${updateError.message}`,
    );
  }

  if (!data) {
    void client.storage.from(CLOUD_STORAGE_BUCKET).remove([newStoragePath]);
    const latest = await getCloudProject(cloudProjectId);
    const latestRevision = latest?.cloud_revision ?? nextRevision;
    throw new CloudSyncConflictError(latestRevision, options?.expectedRevision ?? existing.cloud_revision);
  }

  return data as CloudProjectRecord;
};

/**
 * Renames an owned cloud project without re-uploading file snapshots.
 */
export const renameCloudProject = async (
  cloudProjectId: string,
  newName: string,
  expectedRevision?: number,
): Promise<CloudProjectRecord> => {
  const { client, ownerId } = await requireAuthenticatedOwner();
  const cleanName = validateProjectNameInput(newName);

  const existing = await getCloudProject(cloudProjectId);
  if (!existing) {
    throw new CloudProjectServiceError('NOT_FOUND', `Cloud project not found: ${cloudProjectId}`);
  }
  if (existing.owner_id !== ownerId) {
    throw new CloudProjectServiceError('FORBIDDEN', 'Cannot rename a cloud project owned by another user.');
  }

  let query = client
    .from('cloud_projects')
    .update({
      name: cleanName,
      last_synced_at: new Date().toISOString(),
    })
    .eq('id', cloudProjectId)
    .eq('owner_id', ownerId);

  if (expectedRevision !== undefined) {
    query = query.eq('cloud_revision', expectedRevision);
  }

  const { data, error } = await query.select('*').maybeSingle();
  if (error) {
    throw new CloudProjectServiceError('STORAGE_ERROR', `Failed to rename cloud project: ${error.message}`);
  }
  if (!data) {
    const latest = await getCloudProject(cloudProjectId);
    throw new CloudSyncConflictError(latest?.cloud_revision ?? existing.cloud_revision, expectedRevision ?? existing.cloud_revision);
  }

  return data as CloudProjectRecord;
};

/** Downloads and parses project files from private Supabase Storage under owner verification. */
export const loadCloudProjectFiles = async (
  storagePath: string,
): Promise<{ files: ProjectFile[]; entry: string }> => {
  const { client, ownerId } = await requireAuthenticatedOwner();
  assertStorageOwnership(ownerId, storagePath);

  const text = await withRetry(async () => {
    const { data, error } = await client.storage.from(CLOUD_STORAGE_BUCKET).download(storagePath);
    if (error || !data) {
      const msg = error?.message || 'Empty file';
      throw new CloudProjectServiceError(
        'STORAGE_ERROR',
        `Failed to download project files from storage: ${msg}`,
        isTransientErrorMessage(msg),
      );
    }
    return await data.text();
  });

  const parsed = JSON.parse(text) as CloudProjectSnapshot;
  if (!parsed.files || !Array.isArray(parsed.files)) {
    throw new CloudProjectServiceError('VALIDATION', 'Downloaded snapshot contains invalid or missing file data.');
  }

  return {
    files: parsed.files,
    entry: parsed.entry || 'index.html',
  };
};

/** Deletes both the cloud storage snapshot and PostgreSQL metadata row for the owner. */
export const deleteCloudProject = async (
  cloudProjectId: string,
  storagePath?: string,
): Promise<boolean> => {
  const client = getSupabaseClient();
  if (!client) return false;

  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.user?.id) return false;

  let resolvedPath = storagePath;
  if (!resolvedPath) {
    const proj = await getCloudProject(cloudProjectId);
    resolvedPath = proj?.storage_path;
  }

  if (resolvedPath) {
    if (!resolvedPath.startsWith(`${session.user.id}/`)) {
      return false;
    }
    try {
      await client.storage.from(CLOUD_STORAGE_BUCKET).remove([resolvedPath]);
    } catch {
      // Continue metadata cleanup even if storage deletion failed
    }
  }

  const { error } = await client
    .from('cloud_projects')
    .delete()
    .eq('id', cloudProjectId)
    .eq('owner_id', session.user.id);

  if (error) {
    console.warn('[CloudProjectService] deleteCloudProject error:', error.message);
    return false;
  }

  return true;
};

/** Exports all owned cloud projects into a portable JSON cloud backup bundle. */
export const exportCloudBackupBundle = async (): Promise<CloudBackupBundle> => {
  const { ownerId } = await requireAuthenticatedOwner();
  const records = await listCloudProjects();

  const snapshots: CloudProjectSnapshot[] = [];
  for (const record of records) {
    const { files, entry } = await loadCloudProjectFiles(record.storage_path);
    snapshots.push({
      version: 1,
      projectId: record.id,
      name: record.name,
      projectType: normalizeProjectType(record.project_type),
      editorStyle: 'plain',
      entry: entry || record.entry || 'index.html',
      files,
      exportedAt: record.updated_at,
    });
  }

  return {
    format: 'static-editor-cloud-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    ownerId,
    projects: snapshots,
  };
};

/** Restores a cloud backup bundle safely as new cloud project copies owned by the active user. */
export const restoreCloudBackupBundle = async (
  bundle: CloudBackupBundle,
): Promise<{ restoredCount: number; projects: CloudProjectRecord[] }> => {
  await requireAuthenticatedOwner();
  if (!bundle || bundle.format !== 'static-editor-cloud-backup' || !Array.isArray(bundle.projects)) {
    throw new CloudProjectServiceError('VALIDATION', 'Invalid standalone cloud backup bundle format.');
  }

  const created: CloudProjectRecord[] = [];
  for (const snap of bundle.projects) {
    if (!snap || typeof snap.name !== 'string' || !Array.isArray(snap.files)) continue;
    const record = await createCloudProject({
      name: snap.name.slice(0, 100),
      project_type: normalizeProjectType(snap.projectType),
      editor_style: 'plain',
      entry: snap.entry || 'index.html',
      files: snap.files,
      source_provider: 'local',
    });
    created.push(record);
  }

  return { restoredCount: created.length, projects: created };
};

/** Explicitly converts a local ProjectRecord and its files into a new Private Cloud Project. */
export const uploadLocalProjectToCloud = async (
  localProject: ProjectRecord,
  files: ProjectFile[],
  description = '',
): Promise<CloudProjectRecord> => {
  return await createCloudProject({
    name: localProject.name,
    description,
    project_type: normalizeProjectType(localProject.projectType),
    editor_style: 'plain',
    entry: localProject.entry || 'index.html',
    files,
    source_provider: 'local',
  });
};
