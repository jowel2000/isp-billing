/**
 * Shared types for the AI recharge fallback layer.
 *
 * These types deliberately contain no Playwright imports so the API can use
 * them without pulling browser code into the Nest process.
 */

export interface UiElementCandidate {
  /** Index in the candidate list sent to the LLM. */
  index: number;
  tag: string;
  role: string | null;
  /** Visible text / aria-label / value, truncated. */
  name: string;
  placeholder: string | null;
  type: string | null;
  /** Calendar day attribute, when present (e.g. "12/25/2026"). */
  dataDay: string | null;
}

export interface UiElementRequest {
  step: string;
  description: string;
  candidates: UiElementCandidate[];
}

export interface UiValueRequest {
  kind: 'date' | 'money' | 'days';
  step: string;
  description: string;
  /** Visible page text, already truncated by the adapter. */
  text: string;
}

export interface UiFallbackHooks {
  /**
   * Called when a scripted selector fails. Must switch the persisted plan to
   * LLM (once), validate the key, audit the reason and return true only when
   * fallback may proceed.
   */
  onUiChanged(info: { step: string; error: string }): Promise<boolean>;
  /** Ask the LLM which candidate index matches the description. */
  resolveElement(request: UiElementRequest): Promise<number | null>;
  /** Ask the LLM to extract a validated value from page text. */
  resolveValue(request: UiValueRequest): Promise<string | null>;
}

/** Typed error so the worker can distinguish UI changes from business errors. */
export class UpstreamUiChangedError extends Error {
  readonly code = 'UPSTREAM_UI_CHANGED';

  constructor(
    readonly step: string,
    detail: string,
  ) {
    super(`UPSTREAM_UI_CHANGED@${step}: ${detail}`);
    this.name = 'UpstreamUiChangedError';
  }
}
