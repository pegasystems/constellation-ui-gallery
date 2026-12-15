import { render, screen } from '@testing-library/react';
import { composeStories } from '@storybook/react';
import { selectAttachmentCandidate } from './index';
import config from './config.json';
import * as DemoStories from './demo.stories';

const { Default } = composeStories(DemoStories);

test('renders the profile card with identity details', () => {
  render(<Default />);

  expect(screen.getByRole('article', { name: 'Javi A. Torres, Software Engineer' })).toBeVisible();
  expect(screen.getByText('Javi A. Torres')).toBeVisible();
  expect(screen.getByText('@javicodes')).toBeVisible();
  expect(screen.getByText('Online')).toBeVisible();
});

test('falls back to initials when an image is not available', () => {
  render(<Default imageUrl='' />);

  expect(screen.getByText('JA')).toBeVisible();
});

test('uses a resolved local image field without looking it up as a property name', () => {
  render(<Default imageUrl='' imageProperty='https://example.com/profile.png' />);
  expect(screen.getByRole('img')).toHaveAttribute('src', 'https://example.com/profile.png');
});

test('clears mapped identity and image values when the fields are cleared', () => {
  const { rerender } = render(<Default imageUrl='' imageProperty='https://example.com/profile.png' />);
  rerender(<Default name='' title='' handle='' status='' imageUrl='' imageProperty='' />);
  expect(screen.queryByText('Javi A. Torres')).not.toBeInTheDocument();
  expect(screen.queryByText('Online')).not.toBeInTheDocument();
  expect(screen.queryByRole('img')).not.toBeInTheDocument();
  expect(screen.getByText('?')).toBeVisible();
});

test('resolves explicit image references', () => {
  render(<Default imageUrl='' imageProperty='@P .ProfileImage' />);
  expect(screen.getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,iVBORw0KGgo=');
});

test('accepts an empty local name field', () => {
  render(<Default name={null} imageUrl='' />);
  expect(screen.getByText('?')).toBeVisible();
});

test('offers Driving Licence as an attachment field', () => {
  const field = config.properties.find((property) => property.name === 'attachmentField');
  expect(field).toMatchObject({ format: 'SELECT' });
  expect(field?.source).toContainEqual({ key: 'DrivingLicence', value: 'Driving Licence' });
});

test('selects the attachment in the mapped field category', () => {
  window.PCore = {
    getNameSpaceUtils: () => ({ getDefaultQualifiedName: (key: string) => key }),
    getEnvironmentInfo: () => ({ getKeyMapping: (key: string) => key }),
  } as unknown as typeof PCore;
  const attachments = [
    { ID: 'other-image', category: 'Image', mimeType: 'image/png', createTime: '2026-12-08T12:00:00Z' },
    { ID: 'licence-image', category: 'DrivingLicence', mimeType: 'image/png', createTime: '2026-12-08T11:00:00Z' },
  ];

  expect(selectAttachmentCandidate(attachments, 'DrivingLicence')?.ID).toBe('licence-image');
});
