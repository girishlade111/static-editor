/**
 * Debounced validation driver.
 *
 * Content is pushed to the validators 350 ms after the last edit rather than on
 * every keystroke. Static + security + build results publish immediately, while
 * Monaco language-service markers flow back asynchronously through the
 * subscription as web workers settle.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { MultiFileProject } from '../types/files';
import {
  EMPTY_SUMMARY,
  ValidationSummary,
  validationService,
} from '../services/validationService';
import type { BundleError } from '../services/bundlerService';

/** Idle time after the last change before validating. */
const DEBOUNCE_MS = 350;

export interface ValidationState {
  summary: ValidationSummary;
  /** True between a content change and the next published result. */
  isValidating: boolean;
  /** Forces an immediate run, used by the Validate button. */
  revalidate: () => void;
}

export const useValidation = (
  project: MultiFileProject,
  enabled = true,
  activePath?: string | null,
  buildErrors: BundleError[] = [],
): ValidationState => {
  const [summary, setSummary] = useState<ValidationSummary>(EMPTY_SUMMARY);
  const [isValidating, setIsValidating] = useState(false);
  const [manualTrigger, setManualTrigger] = useState(0);
  const pendingRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    return validationService.subscribe((next) => {
      setSummary(next);
      if (pendingRef.current) {
        pendingRef.current = false;
        setIsValidating(false);
      }
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    setIsValidating(true);
    pendingRef.current = true;

    const timer = setTimeout(() => {
      validationService.syncProject(project, buildErrors);
      setTimeout(() => {
        pendingRef.current = false;
        setIsValidating(false);
      }, 1200);
    }, manualTrigger > 0 ? 0 : DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [project, enabled, manualTrigger, activePath, buildErrors]);

  const revalidate = useCallback(() => setManualTrigger((value) => value + 1), []);

  return { summary, isValidating, revalidate };
};
