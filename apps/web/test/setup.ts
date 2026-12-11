// Testing Library registers its own afterEach(cleanup) only when Vitest globals
// are on; they are off here, so rendered components would leak across tests.

import { cleanup } from '@testing-library/vue';
import { afterEach, beforeEach } from 'vitest';

// Unrelated lobby tests should behave the same on every calendar date.
beforeEach(() => localStorage.setItem('voiceroom.eventSeen.new-year-2027', '1'));
afterEach(cleanup);
