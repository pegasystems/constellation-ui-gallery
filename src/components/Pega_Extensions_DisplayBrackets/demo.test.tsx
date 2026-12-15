import React from 'react';
import { render, screen } from '@testing-library/react';
import { composeStories } from '@storybook/react';
import * as DemoStories from './demo.stories';

const { Default } = composeStories(DemoStories);

test('renders bracket component with default args', async () => {
  render(<Default />);
  expect(await screen.findByRole('heading', { name: 'Round of 16' })).toBeVisible();
});
