import styled, { css } from 'styled-components';

export const Shell = styled.div(({ theme }) => {
  // Fall back to neutral colours if the widget is ever rendered outside a Cosmos theme.
  const palette: Partial<Record<'border-line' | 'primary-background' | 'app-background' | 'interactive', string>> =
    theme?.base?.palette ?? {};
  return css`
    --cte-border: ${palette['border-line'] || '#cbd5e1'};
    --cte-surface: ${palette['primary-background'] || '#ffffff'};
    --cte-page: ${palette['app-background'] || '#f8fafc'};
    --cte-accent: ${palette.interactive || '#2563eb'};
    container-type: inline-size;
    display: grid;
    gap: 0.75rem;

    .cte-header {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem 1rem;
      align-items: center;
      justify-content: space-between;
    }

    .cte-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .cte-stat {
      display: grid;
      padding: 0.375rem 0.75rem;
      border: 0.0625rem solid var(--cte-border);
      border-radius: 0.5rem;
      background: var(--cte-surface);
      min-width: 6rem;
    }

    .cte-stat strong {
      font-size: 1.125rem;
    }

    .cte-toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      align-items: end;
    }

    .cte-toolbar > :first-child {
      flex: 1 1 16rem;
    }

    .cte-body {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 22rem;
      gap: 0.75rem;
      align-items: start;
    }

    /* Stack the details under the diagram when the widget itself is narrow, not the window. */
    @container (width <= 64rem) {
      .cte-body {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .cte-frame {
      position: relative;
      border: 0.0625rem solid var(--cte-border);
      border-radius: 0.75rem;
      background: var(--cte-page);
      overflow: hidden;
      min-height: 20rem;
    }

    .cte-canvas {
      width: 100%;
      height: 100%;
      cursor: grab;
      touch-action: none;
      user-select: none;
    }

    .cte-canvas:active {
      cursor: grabbing;
    }

    .cte-canvas:focus-visible,
    .cte-canvas g[role='button']:focus-visible {
      outline: 0.125rem solid var(--cte-accent);
      outline-offset: -0.125rem;
    }

    .cte-canvas g[role='button']:focus {
      outline: none;
    }

    .cte-canvas g[role='button']:focus-visible > rect:not([fill='none']) {
      stroke: var(--cte-accent);
      stroke-width: 3;
    }

    .cte-zoom {
      position: absolute;
      top: 0.5rem;
      right: 0.5rem;
      z-index: 1;
      display: flex;
      gap: 0.25rem;
      align-items: center;
      padding: 0.25rem;
      border: 0.0625rem solid var(--cte-border);
      border-radius: 0.5rem;
      background: var(--cte-surface);
    }

    .cte-zoom button {
      width: 2rem;
      height: 2rem;
      border: 0;
      border-radius: 0.375rem;
      background: transparent;
      color: inherit;
      font-size: 1rem;
      cursor: pointer;
    }

    .cte-zoom button:hover,
    .cte-zoom button:focus-visible {
      background: color-mix(in srgb, var(--cte-accent) 12%, transparent);
    }

    .cte-zoom span {
      min-width: 3rem;
      text-align: center;
      font-size: 0.75rem;
    }

    .cte-legend {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 1rem;
      font-size: 0.8125rem;
    }

    .cte-legend span {
      display: inline-flex;
      gap: 0.375rem;
      align-items: center;
    }

    .cte-swatch {
      display: inline-block;
      width: 0.75rem;
      height: 0.75rem;
      border-radius: 0.1875rem;
    }

    .cte-line {
      display: inline-block;
      width: 1.5rem;
      border-top: 0.125rem solid currentcolor;
      opacity: 0.7;
    }

    .cte-line.dashed {
      border-top-style: dashed;
    }

    .cte-panel {
      display: grid;
      gap: 0.75rem;
      padding: 1rem;
      border: 0.0625rem solid var(--cte-border);
      border-radius: 0.75rem;
      background: var(--cte-surface);
      max-height: 44rem;
      overflow: auto;
    }

    .cte-panel h3 {
      margin: 0;
      font-size: 1.0625rem;
    }

    .cte-kicker {
      font-size: 0.75rem;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      opacity: 0.75;
    }

    .cte-facts {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: 0.25rem 0.75rem;
      margin: 0;
      font-size: 0.875rem;
    }

    .cte-facts dt {
      opacity: 0.75;
    }

    .cte-facts dd {
      margin: 0;
      overflow-wrap: anywhere;
    }

    .cte-list {
      display: grid;
      gap: 0.25rem;
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .cte-list button {
      display: flex;
      gap: 0.5rem;
      justify-content: space-between;
      width: 100%;
      padding: 0.375rem 0.5rem;
      border: 0.0625rem solid transparent;
      border-radius: 0.375rem;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 0.875rem;
      text-align: start;
      cursor: pointer;
    }

    .cte-list button:hover,
    .cte-list button:focus-visible {
      border-color: var(--cte-border);
      background: color-mix(in srgb, var(--cte-accent) 8%, transparent);
    }

    .cte-list button[aria-current='true'] {
      border-color: var(--cte-accent);
    }

    .cte-list small {
      opacity: 0.7;
      white-space: nowrap;
    }

    .cte-name {
      overflow-wrap: anywhere;
    }

    .cte-versions {
      display: grid;
      gap: 0.375rem;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 0.8125rem;
    }

    .cte-versions li {
      padding: 0.5rem;
      border: 0.0625rem solid var(--cte-border);
      border-radius: 0.375rem;
    }

    .cte-versions code,
    .cte-key {
      font-size: 0.75rem;
      overflow-wrap: anywhere;
    }

    .cte-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
    }

    .cte-message {
      flex-basis: 100%;
      margin: 0;
    }

    .cte-message.warning,
    .cte-message.urgent {
      opacity: 1;
      font-weight: 600;
    }

    .cte-summary {
      display: grid;
      gap: 0.375rem;
      padding: 0.75rem;
      border-inline-start: 0.25rem solid var(--cte-accent);
      border-radius: 0.375rem;
      background: color-mix(in srgb, var(--cte-accent) 6%, transparent);
      font-size: 0.875rem;
    }

    .cte-summary p {
      margin: 0;
    }

    .cte-note {
      font-size: 0.8125rem;
      opacity: 0.8;
    }

    .cte-problems {
      display: grid;
      gap: 0.5rem;
    }

    .cte-attempts {
      margin: 0.25rem 0 0;
      padding-inline-start: 1.25rem;
      font-size: 0.8125rem;
    }

    .cte-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.875rem;
    }

    .cte-table th,
    .cte-table td {
      padding: 0.375rem 0.5rem;
      border-bottom: 0.0625rem solid var(--cte-border);
      text-align: start;
    }

    .cte-sr {
      position: absolute;
      width: 0.0625rem;
      height: 0.0625rem;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `;
});

export default Shell;
