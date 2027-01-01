import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { mockDom, mockDomReset } from 'test-utils/mockDom';
import PrivacyContainer from 'views/static/PrivacyContainer';

beforeEach(mockDom);
afterEach(mockDomReset);

test('renders the privacy policy', () => {
  render(
    <MemoryRouter>
      <PrivacyContainer />
    </MemoryRouter>,
  );
  expect(screen.getByRole('heading', { level: 2, name: 'Privacy Policy' })).toBeTruthy();
  expect(
    screen.getByRole('heading', { level: 3, name: 'When your data leaves your browser' }),
  ).toBeTruthy();
  expect(screen.getByText('drive.appdata')).toBeTruthy();
});
