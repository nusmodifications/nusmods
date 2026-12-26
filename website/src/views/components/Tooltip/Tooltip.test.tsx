import { render, screen } from '@testing-library/react';

import Tooltip from './Tooltip';

describe(Tooltip, () => {
  test('should not render an arrow, which pushes tooltips past the edge of the window', () => {
    render(
      <Tooltip content="Tooltip content" showOnCreate>
        <button type="button">Trigger</button>
      </Tooltip>,
    );

    expect(screen.getByText('Tooltip content')).toBeInTheDocument();
    expect(document.querySelector('.tippy-arrow')).toBeNull();
  });
});
