import styled, { css } from 'styled-components';
import { transparentize } from 'polished';
import { defaultThemeProp, Input, Text } from '@pega/cosmos-react-core';

const VIEWER_HEIGHT = '40rem';
/* Below this width the review panel is placed under the PDF. */
const NARROW = '56rem';

export const StyledFileName = styled(Text)`
  display: block;
  overflow-wrap: anywhere;
`;

/* Opened with the Upload button; hidden from view but not from assistive technology. */
export const StyledFileInput = styled.input`
  position: absolute;
  width: 0.0625rem;
  height: 0.0625rem;
  overflow: hidden;
  clip-path: inset(50%);
`;

export const StyledMessages = styled.div(({ theme }) => {
  return css`
    display: grid;
    gap: calc(0.5 * ${theme.base.spacing});

    &:not(:empty) {
      margin-block-end: ${theme.base.spacing};
    }
  `;
});

StyledMessages.defaultProps = defaultThemeProp;

export const StyledSaveState = styled.span<{ $tone?: 'success' | 'warn' }>(({ theme, $tone }) => {
  return css`
    display: inline-flex;
    align-items: center;
    gap: calc(0.25 * ${theme.base.spacing});
    white-space: nowrap;

    svg {
      ${$tone && `color: ${theme.base.palette[$tone]};`}
    }
  `;
});

StyledSaveState.defaultProps = defaultThemeProp;

export const StyledColumns = styled.div(({ theme }) => {
  return css`
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(18rem, 0.7fr);
    gap: ${theme.base.spacing};

    @media (max-width: ${NARROW}) {
      grid-template-columns: minmax(0, 1fr);
    }
  `;
});

StyledColumns.defaultProps = defaultThemeProp;

export const StyledViewerColumn = styled.div(({ theme }) => {
  return css`
    display: flex;
    flex-direction: column;
    min-width: 0;
    border: 0.0625rem solid ${theme.base.palette['border-line']};
    border-radius: ${theme.base['border-radius']};
    background: ${theme.base.palette['app-background']};
    overflow: hidden;
  `;
});

StyledViewerColumn.defaultProps = defaultThemeProp;

export const StyledToolbar = styled.div(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: calc(0.25 * ${spacing});
    padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
    border-block-end: 0.0625rem solid ${palette['border-line']};
    background: ${palette['primary-background']};
  `;
});

StyledToolbar.defaultProps = defaultThemeProp;

export const StyledZoomValue = styled.span`
  min-width: 3.5rem;
  text-align: center;
  font-variant-numeric: tabular-nums;
`;

export const StyledPageInput = styled(Input)`
  width: 3.5rem;
  text-align: center;
`;

export const StyledSearchField = styled.div`
  flex: 1 1 12rem;
  min-width: 0;
`;

export const StyledSearchCount = styled.span`
  font-variant-numeric: tabular-nums;
`;

export const StyledViewer = styled.section(({ theme }) => {
  return css`
    position: relative;
    height: ${VIEWER_HEIGHT};
    overflow: auto;
    padding: ${theme.base.spacing};

    &:focus-visible {
      outline: none;
      box-shadow: ${theme.base.shadow['focus-inset']};
    }

    @media (max-width: ${NARROW}) {
      height: 28rem;
    }
  `;
});

StyledViewer.defaultProps = defaultThemeProp;

export const StyledEmptyViewer = styled.div(({ theme }) => {
  return css`
    display: grid;
    place-items: center;
    align-content: center;
    gap: ${theme.base.spacing};
    min-height: 100%;
    text-align: center;
  `;
});

StyledEmptyViewer.defaultProps = defaultThemeProp;

export const StyledPage = styled.div(({ theme }) => {
  return css`
    position: relative;
    margin: 0 auto ${theme.base.spacing};
    background: ${theme.base.colors.white};
    box-shadow: ${theme.base.shadow.low};

    canvas {
      position: absolute;
      inset: 0;
    }
  `;
});

StyledPage.defaultProps = defaultThemeProp;

/* Below the text layer, so that highlights never prevent selecting text. The blend mode keeps the text readable. */
export const StyledHighlightLayer = styled.div`
  position: absolute;
  inset: 0;
  mix-blend-mode: multiply;
  pointer-events: none;
`;

export const StyledHighlight = styled.div<{ $active: boolean }>(({ theme, $active }) => {
  const { yellow } = theme.base.colors;
  return css`
    position: absolute;
    border-radius: 0.125rem;
    background: ${transparentize($active ? 0.25 : 0.6, yellow.medium)};
    box-shadow: ${$active ? `0 0 0 0.125rem ${yellow.dark}` : 'none'};
    transition: background-color 0.15s;

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `;
});

StyledHighlight.defaultProps = defaultThemeProp;

/* Temporary search results; stored highlights are yellow. */
export const StyledSearchMatch = styled.div<{ $current: boolean }>(({ theme, $current }) => {
  const { interactive } = theme.base.palette;
  return css`
    position: absolute;
    border-radius: 0.125rem;
    background: ${transparentize($current ? 0.55 : 0.75, interactive)};
    box-shadow: ${$current ? `0 0 0 0.125rem ${interactive}` : 'none'};
  `;
});

StyledSearchMatch.defaultProps = defaultThemeProp;

/*
 * PDF.js text layer: transparent text positioned over the canvas for selection. On a rotated page
 * PDF.js lays the text out without the rotation and marks the layer with data-main-rotation; the rotation
 * rules, taken from its pdf_viewer.css, turn it onto the rendered page.
 */
export const StyledTextLayer = styled.div(({ theme }) => {
  const { palette } = theme.base;
  return css`
    position: absolute;
    inset: 0;
    z-index: 2;
    overflow: hidden;
    line-height: 1;
    text-align: initial;
    text-size-adjust: none;
    forced-color-adjust: none;
    transform-origin: 0 0;
    caret-color: ${palette['foreground-color']};

    &[data-main-rotation='90'] {
      transform: rotate(90deg) translateY(-100%);
    }

    &[data-main-rotation='180'] {
      transform: rotate(180deg) translate(-100%, -100%);
    }

    &[data-main-rotation='270'] {
      transform: rotate(270deg) translateX(-100%);
    }

    span,
    br {
      position: absolute;
      color: transparent;
      white-space: pre;
      cursor: text;
      transform-origin: 0% 0%;
    }

    ::selection {
      background: ${transparentize(0.6, palette.interactive)};
    }
  `;
});

StyledTextLayer.defaultProps = defaultThemeProp;

export const StyledSelectionActions = styled.div(({ theme }) => {
  const { palette, shadow, spacing } = theme.base;
  return css`
    position: absolute;
    z-index: 5;
    display: flex;
    gap: calc(0.25 * ${spacing});
    padding: calc(0.25 * ${spacing});
    border: 0.0625rem solid ${palette['border-line']};
    border-radius: ${theme.base['border-radius']};
    background: ${palette['primary-background']};
    box-shadow: ${shadow.high};
    transform: translateX(-50%);
    white-space: nowrap;
  `;
});

StyledSelectionActions.defaultProps = defaultThemeProp;

/* Comments of the highlight under the pointer. A click pins them: they stay open and can be scrolled. */
export const StyledMarkComments = styled.div<{ $pinned: boolean }>(({ theme, $pinned }) => {
  const { palette, shadow } = theme.base;
  return css`
    position: absolute;
    z-index: 4;
    width: max-content;
    max-width: min(22rem, 60%);
    max-height: 16rem;
    overflow: auto;
    border: 0.0625rem solid ${palette['border-line']};
    border-radius: ${theme.base['border-radius']};
    background: ${palette['primary-background']};
    box-shadow: ${shadow.high};
    overscroll-behavior: contain;
    pointer-events: ${$pinned ? 'auto' : 'none'};
    user-select: ${$pinned ? 'text' : 'none'};

    &:focus-visible {
      outline: none;
      box-shadow: ${shadow.focus};
    }
  `;
});

StyledMarkComments.defaultProps = defaultThemeProp;

export const StyledMarkCommentsHeader = styled.div(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
    border-block-end: 0.0625rem solid ${palette['border-line']};
    background: ${palette['primary-background']};
  `;
});

StyledMarkCommentsHeader.defaultProps = defaultThemeProp;

export const StyledMarkCommentsHint = styled.div(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
    position: sticky;
    bottom: 0;
    z-index: 1;
    padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
    border-block-start: 0.0625rem solid ${palette['border-line']};
    background: ${palette['primary-background']};
  `;
});

StyledMarkCommentsHint.defaultProps = defaultThemeProp;

export const StyledMarkThread = styled.div(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
    padding: calc(0.5 * ${spacing});

    & + & {
      border-block-start: 0.0625rem solid ${palette['border-line']};
    }
  `;
});

StyledMarkThread.defaultProps = defaultThemeProp;

/* As high as the toolbar and the PDF next to it, however long the comments are. */
export const StyledPanel = styled.aside(({ theme }) => {
  const { palette } = theme.base;
  return css`
    height: 0;
    min-height: 100%;
    overflow: auto;
    border: 0.0625rem solid ${palette['border-line']};
    border-radius: ${theme.base['border-radius']};
    background: ${palette['primary-background']};

    @media (max-width: ${NARROW}) {
      height: auto;
      min-height: 0;
      max-height: 32rem;
    }
  `;
});

StyledPanel.defaultProps = defaultThemeProp;

export const StyledPanelHeader = styled.div(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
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
  `;
});

StyledPanelHeader.defaultProps = defaultThemeProp;

export const StyledPanelEmpty = styled.div(({ theme }) => {
  return css`
    padding: ${theme.base.spacing};
  `;
});

StyledPanelEmpty.defaultProps = defaultThemeProp;

export const StyledThread = styled.article<{ $active: boolean }>(({ theme, $active }) => {
  const { colors, palette, shadow, spacing } = theme.base;
  return css`
    padding: calc(0.75 * ${spacing}) ${spacing};
    border-block-end: 0.0625rem solid ${palette['border-line']};
    border-inline-start: 0.25rem solid ${$active ? colors.yellow.dark : 'transparent'};
    background: ${$active ? transparentize(0.5, colors.yellow['extra-light']) : 'none'};
    scroll-margin-block-start: 3rem;

    &:focus-visible {
      outline: none;
      box-shadow: ${shadow['focus-inset']};
    }
  `;
});

StyledThread.defaultProps = defaultThemeProp;

/* The highlighted text. Threads that are not selected show its first two lines. */
export const StyledQuote = styled.blockquote<{ $shortened?: boolean }>(({ theme, $shortened }) => {
  const { colors, spacing } = theme.base;
  return css`
    margin: calc(0.5 * ${spacing}) 0;
    padding: calc(0.25 * ${spacing}) calc(0.5 * ${spacing});
    border-inline-start: 0.1875rem solid ${colors.yellow.dark};
    background: ${transparentize(0.3, colors.yellow['extra-light'])};
    overflow-wrap: anywhere;
    font-style: italic;

    ${
      $shortened &&
      css`
        display: -webkit-box;
        overflow: hidden;
        -webkit-box-orient: vertical;
        -webkit-line-clamp: 2;
      `
    }
  `;
});

StyledQuote.defaultProps = defaultThemeProp;

export const StyledCommentList = styled.ul(({ theme }) => {
  return css`
    display: grid;
    gap: calc(0.5 * ${theme.base.spacing});
    margin: 0;
    padding: 0;
    list-style: none;
  `;
});

StyledCommentList.defaultProps = defaultThemeProp;

/* Replies are indented below the comment they answer, up to three levels. */
export const StyledComment = styled.li<{ $depth: number }>(({ theme, $depth }) => {
  const { palette, spacing } = theme.base;
  return css`
    margin-inline-start: calc(${Math.min($depth, 3)} * ${spacing});
    padding: calc(0.5 * ${spacing});
    border-radius: ${theme.base['border-radius']};
    background: ${palette['secondary-background']};
  `;
});

StyledComment.defaultProps = defaultThemeProp;

export const StyledCommentBody = styled.p(({ theme }) => {
  return css`
    margin: calc(0.25 * ${theme.base.spacing}) 0 0;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  `;
});

StyledCommentBody.defaultProps = defaultThemeProp;

export const StyledCommentForm = styled.form(({ theme }) => {
  const { spacing } = theme.base;
  return css`
    display: grid;
    gap: calc(0.5 * ${spacing});
    margin-block-start: calc(0.5 * ${spacing});
  `;
});

StyledCommentForm.defaultProps = defaultThemeProp;

export const StyledHistory = styled.details(({ theme }) => {
  const { palette, shadow, spacing } = theme.base;
  return css`
    border-block-start: 0.0625rem solid ${palette['border-line']};

    > summary {
      padding: calc(0.5 * ${spacing}) ${spacing};
      cursor: pointer;
      font-weight: 600;
    }

    > summary:focus-visible {
      outline: none;
      box-shadow: ${shadow['focus-inset']};
    }
  `;
});

StyledHistory.defaultProps = defaultThemeProp;

export const StyledHistoryEntry = styled.section(({ theme }) => {
  const { palette, spacing } = theme.base;
  return css`
    padding: calc(0.5 * ${spacing}) ${spacing};
    border-block-start: 0.0625rem solid ${palette['border-line']};
  `;
});

StyledHistoryEntry.defaultProps = defaultThemeProp;
