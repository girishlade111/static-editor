/**
 * Client-side routes for the standalone Static Editor.
 */

export const APP_BASE_ROUTE = '/';
export const EDITOR_ROUTE = '/';
export const PROJECTS_ROUTE = '/projects';
export const STATIC_EDITOR_ROUTE = '/editor';

export const PROJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const isValidProjectId = (id: string): boolean => PROJECT_ID_PATTERN.test(id);

export const projectEditorUrl = (projectId: string): string =>
  `${PROJECTS_ROUTE}/${encodeURIComponent(projectId)}/editor`;

export const projectUrl = (projectId: string): string =>
  `${PROJECTS_ROUTE}/${encodeURIComponent(projectId)}`;

export const NEW_PROJECT_ROUTE = '/projects/new';
export const AUTH_CALLBACK_ROUTE = '/auth/callback';
export const ACCOUNT_ROUTE = '/account';
export const PREVIEW_POPOUT_ROUTE = '/preview-popout';

export type ParsedAppRoute =
  | { kind: 'auth-callback' }
  | { kind: 'account' }
  | { kind: 'dashboard' }
  | { kind: 'new' }
  | { kind: 'project'; projectId: string }
  | { kind: 'editor'; projectId: string }
  | { kind: 'legacy-editor' }
  | { kind: 'invalid'; rawId: string }
  | { kind: 'unknown-app' };

export const parseAppRoute = (pathname?: string): ParsedAppRoute => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return { kind: 'unknown-app' };
  const clean = path.endsWith('/') && path.length > 1 ? path.slice(0, -1) : path;

  if (
    clean === APP_BASE_ROUTE ||
    clean === PROJECTS_ROUTE ||
    clean === '/app' ||
    clean === '/app/projects'
  ) {
    return { kind: 'dashboard' };
  }
  if (clean === NEW_PROJECT_ROUTE || clean === '/app/projects/new') return { kind: 'new' };
  if (clean === AUTH_CALLBACK_ROUTE || clean === '/app/auth/callback') return { kind: 'auth-callback' };
  if (clean === ACCOUNT_ROUTE || clean === '/app/account') return { kind: 'account' };
  if (clean === STATIC_EDITOR_ROUTE || clean === '/app/editor') return { kind: 'legacy-editor' };

  for (const prefix of [`${PROJECTS_ROUTE}/`, '/app/projects/']) {
    if (clean.startsWith(prefix)) {
      const rest = clean.slice(prefix.length);
      if (rest.length === 0) return { kind: 'dashboard' };
      const [rawId, sub, extra] = rest.split('/');
      let projectId: string;
      try {
        projectId = decodeURIComponent(rawId);
      } catch {
        return { kind: 'invalid', rawId };
      }
      if (!isValidProjectId(projectId)) return { kind: 'invalid', rawId };
      if (sub === undefined) return { kind: 'project', projectId };
      if ((sub === 'editor' || sub === 'ide') && extra === undefined) return { kind: 'editor', projectId };
      return { kind: 'invalid', rawId: rest };
    }
  }

  return { kind: 'unknown-app' };
};

export const isDashboardPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === APP_BASE_ROUTE ||
    path === PROJECTS_ROUTE ||
    path === `${PROJECTS_ROUTE}/` ||
    path === '/app' ||
    path === '/app/' ||
    path === '/app/projects' ||
    path === '/app/projects/'
  );
};

export const isStaticEditorPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === STATIC_EDITOR_ROUTE ||
    path === `${STATIC_EDITOR_ROUTE}/` ||
    path === '/app/editor' ||
    path === '/app/editor/'
  );
};

export const isEditorRoutePath = (pathname?: string): boolean => isStaticEditorPath(pathname);

const currentPathname = (): string | undefined => {
  if (typeof window === 'undefined') return undefined;
  return window.location.pathname;
};

export const isPreviewPopoutPath = (pathname?: string): boolean => {
  const path = pathname ?? currentPathname();
  if (path === undefined) return false;
  return (
    path === PREVIEW_POPOUT_ROUTE ||
    path === `${PREVIEW_POPOUT_ROUTE}/` ||
    path.startsWith('/preview-popout') ||
    path.startsWith('/app/preview-popout')
  );
};

export const navigateTo = (path: string): void => {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path) return;
  window.history.pushState({}, '', path);
};

export const navigateReplace = (path: string): void => {
  if (typeof window === 'undefined') return;
  if (window.location.pathname === path && !window.location.search) return;
  window.history.replaceState({}, '', path);
};
