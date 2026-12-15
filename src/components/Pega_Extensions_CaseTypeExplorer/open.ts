/*
 * "Open" for a rule. Pega has no public API to open a rule form from a Constellation portal, and
 * direct UI-action links are refused on servers that only accept encrypted URLs. So by default
 * Open starts Infinity Studio in its own session on the same server and copies the rule name,
 * which the studio's search finds. A server that does allow a direct link can supply its own
 * URL template in the widget settings.
 */
import type { Rule } from './model';

/** Infinity Studio, in a session of its own so it does not replace a studio the user already has open. */
export const DEFAULT_OPEN_TEMPLATE = '{app}/!CaseTypeExplorer?portal=Developer';

/** "/prweb/PRAuth/app/motor-insurance-claim-processing/..." -> "/prweb/PRAuth/app/motor-insurance-claim-processing". */
export function appPath(pathname: string): string {
  return /^(.*?\/app\/[^/]+)/.exec(pathname)?.[1] || '';
}

/**
 * Fills the template. Returns '' when it cannot produce a safe link: {app} unknown here, or the
 * result points to another server or a non-http scheme.
 */
export function buildOpenUrl(template: string, rule: Rule, location: { origin: string; pathname: string }): string {
  const app = appPath(location.pathname);
  if (template.includes('{app}') && !app) return '';
  const key = rule.versions[0]?.insKey || '';
  if (template.includes('{key}') && !key) return '';
  const filled = template
    .replace(/\{app\}/g, app)
    .replace(/\{key\}/g, encodeURIComponent(key))
    .replace(/\{name\}/g, encodeURIComponent(rule.name))
    .replace(/\{type\}/g, encodeURIComponent(rule.type))
    .replace(/\{class\}/g, encodeURIComponent(rule.owner));
  try {
    const url = new URL(filled, location.origin);
    if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) return '';
    return url.href;
  } catch {
    return '';
  }
}

export type OpenResult = {
  /** opened: a tab was opened; blocked: the browser blocked it; unavailable: no safe link here. */
  status: 'opened' | 'blocked' | 'unavailable';
  /** The rule name is on the clipboard, ready for the studio search. */
  copied: boolean;
  direct: boolean;
};

export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function openRule(rule: Rule, template: string): Promise<OpenResult> {
  const copied = await copyText(rule.name);
  const url = buildOpenUrl(template || DEFAULT_OPEN_TEMPLATE, rule, window.location);
  const direct = /\{key\}/.test(template);
  if (!url) return { status: 'unavailable', copied, direct };
  let opened: Window | null = null;
  try {
    opened = window.open(url, 'pega-case-type-explorer-studio');
  } catch {
    opened = null;
  }
  if (!opened) return { status: 'blocked', copied, direct };
  try {
    opened.opener = null;
  } catch {
    // Some browsers do not allow this; the link is same-origin either way.
  }
  return { status: 'opened', copied, direct };
}
