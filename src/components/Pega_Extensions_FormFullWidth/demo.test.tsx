import React from 'react';
import { render, screen } from '@testing-library/react';
import { composeStories } from '@storybook/react';
import * as DemoStories from './demo.stories';

const { Default } = composeStories(DemoStories);

test('renders FormFullWidth component with default args', async () => {
  render(<Default />);
  expect(await screen.findByText('Heading')).toBeVisible();
  expect(screen.getByLabelText('Field1')).toBeInTheDocument();
  expect(screen.getByLabelText('Field2')).toBeInTheDocument();
  expect(screen.getByLabelText('Field3')).toBeInTheDocument();
});

test.each(['', undefined, '0', 'abc'])('uses a single column when NumCols is %p', async (NumCols) => {
  const { container } = render(<Default NumCols={NumCols as string} />);
  await screen.findByText('Heading');
  const columns = Array.from(container.querySelectorAll('div'))
    .map((el) => getComputedStyle(el).gridTemplateColumns)
    .filter((value) => value.startsWith('repeat('));
  expect(columns).toEqual(['repeat(1, minmax(0, 1fr))']);
});
