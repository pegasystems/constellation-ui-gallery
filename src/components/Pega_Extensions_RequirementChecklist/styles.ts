import styled, { css } from 'styled-components';

export const ChecklistShell = styled.section`
  width: min(100%, 42rem);
  padding: 1.25rem;
  border: 0.0625rem solid ${({ theme }) => theme.base.palette['border-line']};
  border-radius: 1.25rem;
  background: ${({ theme }) => theme.base.palette['background-color']};
  box-shadow: 0 1rem 2.5rem rgba(8, 15, 30, 0.12);
`;

export const ChecklistHeader = styled.div`
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 1rem;
  margin-bottom: 1rem;
`;

export const ChecklistTitle = styled.h2`
  margin: 0;
  font-size: 1.1rem;
`;

export const ChecklistDescription = styled.p`
  margin: 0.3rem 0 0;
  color: color-mix(in srgb, currentColor 68%, transparent);
  font-size: 0.875rem;
`;

export const ChecklistProgress = styled.div`
  min-width: 4rem;
  color: ${({ theme }) => theme.base.palette['brand-primary']};
  font-size: 0.875rem;
  font-weight: 700;
  text-align: right;
`;

export const ChecklistProgressTrack = styled.div`
  height: 0.35rem;
  margin-top: 0.4rem;
  overflow: hidden;
  border-radius: 62.4375rem;
  background: color-mix(in srgb, currentColor 14%, transparent);
`;

export const ChecklistProgressValue = styled.div<{ progress: number }>(
  ({ theme, progress }) => css`
    width: ${progress}%;
    height: 100%;
    border-radius: inherit;
    background: ${theme.base.palette['brand-primary']};
    transition: width 240ms ease;
  `,
);

export const ChecklistItems = styled.div`
  display: grid;
  gap: 0.25rem;
`;

export const ChecklistItem = styled.button<{ checked: boolean }>(
  ({ theme, checked }) => css`
    display: flex;
    align-items: center;
    gap: 0.8rem;
    width: 100%;
    min-height: 3rem;
    padding: 0.55rem 0.6rem;
    border: 0;
    border-radius: 0.75rem;
    color: inherit;
    background: transparent;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition:
      background 160ms ease,
      transform 160ms ease;

    &:hover:not(:disabled) {
      background: color-mix(in srgb, ${theme.base.palette['brand-primary']} 8%, transparent);
    }

    &:active:not(:disabled) {
      transform: scale(0.99);
    }

    &:focus-visible {
      outline: 0.15rem solid color-mix(in srgb, ${theme.base.palette['brand-primary']} 55%, transparent);
      outline-offset: 0.1rem;
    }

    ${
      checked &&
      css`
        color: color-mix(in srgb, currentColor 52%, transparent);
      `
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
);

export const ChecklistBox = styled.span<{ checked: boolean }>(
  ({ theme, checked }) => css`
    position: relative;
    display: grid;
    flex: 0 0 1.65rem;
    width: 1.65rem;
    height: 1.65rem;
    place-items: center;
    overflow: hidden;
    border: 0.13rem solid
      ${checked ? theme.base.palette['brand-primary'] : 'color-mix(in srgb, currentColor 42%, transparent)'};
    border-radius: 0.5rem;
    background: ${checked ? theme.base.palette['brand-primary'] : 'transparent'};
    transition:
      border-color 180ms ease,
      background 180ms ease,
      transform 180ms ease;

    ${
      checked &&
      css`
        animation: none;
      `
    }

    @keyframes checklist-pop {
      0% {
        transform: scale(0.8);
      }
      65% {
        transform: scale(1.12);
      }
      100% {
        transform: scale(1);
      }
    }

    @media (prefers-reduced-motion: reduce) {
      animation: none;
      transition: none;
    }
  `,
);

export const ChecklistTick = styled.span<{ checked: boolean }>(
  ({ checked }) => css`
    width: 0.7rem;
    height: 0.38rem;
    border-bottom: 0.16rem solid white;
    border-left: 0.16rem solid white;
    opacity: ${checked ? 1 : 0};
    transform: rotate(-45deg) translateY(-0.05rem) scale(${checked ? 1 : 0.4});
    transition:
      opacity 150ms ease,
      transform 220ms cubic-bezier(0.23, 1, 0.32, 1);
  `,
);

export const ChecklistLabel = styled.span<{ checked: boolean }>(
  ({ checked }) => css`
    position: relative;
    font-size: 0.95rem;
    line-height: 1.35;

    &::after {
      position: absolute;
      top: 50%;
      right: 0;
      left: 0;
      height: 0.1rem;
      content: '';
      background: currentColor;
      transform: scaleX(${checked ? 1 : 0});
      transform-origin: left center;
      transition: transform 220ms ease;
    }

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  `,
);
