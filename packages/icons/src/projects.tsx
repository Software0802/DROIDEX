// Its own module, so it loads with the Project view rather than the first screen.
import { createIcon, SOFT_FILL } from './Icon.js';

// The user's words to everyone at once.
export const Megaphone = createIcon(
  'megaphone',
  <>
    <path
      d="M4 10.75v2.5c0 .8.55 1.35 1.35 1.35H8l8.6 4.1c.65.3 1.4-.15 1.4-.9V6.2c0-.75-.75-1.2-1.4-.9L8 9.4H5.35C4.55 9.4 4 9.95 4 10.75Z"
      {...SOFT_FILL}
    />
    <path d="M7.5 14.75 8.75 19a1.4 1.4 0 0 0 2.7-.75l-.7-2.45M20.5 10v4" />
  </>,
);
