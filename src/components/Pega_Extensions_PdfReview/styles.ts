import styled, { css } from 'styled-components';
import { transparentize } from 'polished';
import { defaultThemeProp } from '@pega/cosmos-react-core';

/* All colors, spacing, radii and shadows come from the Cosmos theme. */
const StyledPdfReview = styled.div(({ theme }) => {
  const { palette, colors, spacing, shadow } = theme.base;
  const radius = theme.base['border-radius'];
  const highlight = colors.yellow.medium;
  const focus = shadow.focus;
  return css`
    width: 100%;
    min-height: 28rem;
    color: ${palette['foreground-color']};

    > header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: ${spacing};
      margin-block-end: ${spacing};
    }

    .file-name {
      overflow-wrap: anywhere;
    }

    .upload-input {
      position: absolute;
      width: 0.0625rem;
      height: 0.0625rem;
      overflow: hidden;
      clip-path: inset(50%);
    }

    .banners {
      display: grid;
      gap: calc(0.5 * ${spacing});
      margin-block-end: ${spacing};
    }

    .banner-actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(0.5 * ${spacing});
      margin-block-start: calc(0.5 * ${spacing});
    }

    .review-columns {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(18rem, 0.7fr);
      gap: ${spacing};
    }

    .viewer-column {
      display: flex;
      flex-direction: column;
      min-width: 0;
      border: 0.0625rem solid ${palette['border-line']};
      border-radius: ${radius};
      background: ${palette['app-background']};
      overflow: hidden;
    }

    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(0.25 * ${spacing});
      padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
      border-block-end: 0.0625rem solid ${palette['border-line']};
      background: ${palette['primary-background']};
    }

    .toolbar .group {
      display: flex;
      align-items: center;
      gap: calc(0.25 * ${spacing});
    }

    .toolbar .spacer {
      flex: 1;
    }

    .zoom-value {
      min-width: 3.5rem;
      text-align: center;
      font-variant-numeric: tabular-nums;
    }

    .page-input {
      width: 3.5rem;
      padding: calc(0.25 * ${spacing});
      border: 0.0625rem solid ${palette['border-line']};
      border-radius: ${radius};
      background: ${palette['primary-background']};
      color: inherit;
      font: inherit;
      text-align: center;
    }

    .page-input:focus-visible {
      outline: none;
      box-shadow: ${focus};
    }

    .viewer {
      position: relative;
      height: 40rem;
      overflow: auto;
      padding: ${spacing};
    }

    .viewer:focus-visible {
      outline: none;
      box-shadow: ${shadow['focus-inset']};
    }

    .viewer-empty {
      display: grid;
      place-items: center;
      min-height: 100%;
      text-align: center;
    }

    .pdf-review-page {
      position: relative;
      margin: 0 auto ${spacing};
      background: ${colors.white};
      box-shadow: ${shadow.low};
    }

    .pdf-review-page canvas,
    .textLayer,
    .highlight-layer {
      position: absolute;
      inset: 0;
    }

    .highlight-layer {
      z-index: 1;
      pointer-events: none;
    }

    .highlight {
      position: absolute;
      border-radius: 0.125rem;
      background: ${transparentize(0.6, highlight)};
      mix-blend-mode: multiply;
      transition: background-color 0.15s;
    }

    .highlight.active {
      background: ${transparentize(0.25, highlight)};
      box-shadow: 0 0 0 0.125rem ${colors.yellow.dark};
    }

    /* PDF.js text layer: transparent text positioned over the canvas for selection. */
    .textLayer {
      z-index: 2;
      overflow: hidden;
      line-height: 1;
      text-align: initial;
      text-size-adjust: none;
      forced-color-adjust: none;
      transform-origin: 0 0;
      caret-color: ${palette['foreground-color']};
    }

    .textLayer span,
    .textLayer br {
      position: absolute;
      color: transparent;
      white-space: pre;
      cursor: text;
      transform-origin: 0% 0%;
    }

    .textLayer ::selection {
      background: ${transparentize(0.6, palette.interactive)};
    }

    .selection-popover {
      position: absolute;
      z-index: 5;
      display: flex;
      gap: calc(0.25 * ${spacing});
      padding: calc(0.25 * ${spacing});
      border: 0.0625rem solid ${palette['border-line']};
      border-radius: ${radius};
      background: ${palette['primary-background']};
      box-shadow: ${shadow.high};
      transform: translateX(-50%);
      white-space: nowrap;
    }

    .comments {
      height: calc(40rem + 3rem);
      overflow: auto;
      border: 0.0625rem solid ${palette['border-line']};
      border-radius: ${radius};
      background: ${palette['primary-background']};
    }

    .panel-heading {
      position: sticky;
      top: 0;
      z-index: 1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(0.5 * ${spacing});
      padding: calc(0.5 * ${spacing}) ${spacing};
      border-block-end: 0.0625rem solid ${palette['border-line']};
      background: ${palette['primary-background']};
    }

    .panel-empty {
      padding: ${spacing};
    }

    .thread {
      padding: calc(0.75 * ${spacing}) ${spacing};
      border-block-end: 0.0625rem solid ${palette['border-line']};
      border-inline-start: 0.25rem solid transparent;
      scroll-margin-block-start: 3rem;
    }

    .thread.active {
      border-inline-start-color: ${colors.yellow.dark};
      background: ${transparentize(0.5, colors.yellow['extra-light'])};
    }

    .thread:focus-visible {
      outline: none;
      box-shadow: ${shadow['focus-inset']};
    }

    .thread-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: calc(0.5 * ${spacing});
    }

    .location-button {
      padding: 0;
      border: 0;
      background: none;
      color: ${palette.interactive};
      font: inherit;
      font-weight: 600;
      text-align: start;
      cursor: pointer;
    }

    .location-button:hover {
      text-decoration: underline;
    }

    .location-button:focus-visible {
      outline: none;
      border-radius: 0.125rem;
      box-shadow: ${focus};
    }

    blockquote {
      margin: calc(0.5 * ${spacing}) 0;
      padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
      border-inline-start: 0.1875rem solid ${colors.yellow.dark};
      background: ${transparentize(0.3, colors.yellow['extra-light'])};
      overflow-wrap: anywhere;
      font-style: italic;
    }

    .thread:not(.active) blockquote {
      display: -webkit-box;
      overflow: hidden;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }

    .comment-list {
      display: grid;
      gap: calc(0.5 * ${spacing});
      margin: 0;
      padding: 0;
      list-style: none;
    }

    .comment {
      padding: calc(0.5 * ${spacing});
      border-radius: ${radius};
      background: ${palette['secondary-background']};
    }

    .comment-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      column-gap: calc(0.5 * ${spacing});
    }

    .comment-body {
      margin: calc(0.25 * ${spacing}) 0 0;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .comment-actions {
      display: flex;
      justify-content: flex-end;
      gap: calc(0.25 * ${spacing});
    }

    .comment-form {
      display: grid;
      gap: calc(0.5 * ${spacing});
      margin-block-start: calc(0.5 * ${spacing});
    }

    .history {
      border-block-start: 0.0625rem solid ${palette['border-line']};
    }

    .history > summary {
      padding: calc(0.5 * ${spacing}) ${spacing};
      cursor: pointer;
      font-weight: 600;
    }

    .history > summary:focus-visible {
      outline: none;
      box-shadow: ${shadow['focus-inset']};
    }

    .history-entry {
      padding: calc(0.5 * ${spacing}) ${spacing};
      border-block-start: 0.0625rem solid ${palette['border-line']};
    }

    .save-state {
      display: inline-flex;
      align-items: center;
      gap: calc(0.25 * ${spacing});
      white-space: nowrap;
    }

    .save-state.unsaved {
      color: ${palette.warn};
    }

    .save-state.saved {
      color: ${palette.success};
    }

    @media (max-width: 56rem) {
      .review-columns {
        grid-template-columns: 1fr;
      }

      .viewer {
        height: 28rem;
      }

      .comments {
        height: auto;
        max-height: 32rem;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .highlight {
        transition: none;
      }
    }
  `;
});

StyledPdfReview.defaultProps = defaultThemeProp;

export default StyledPdfReview;
