// Testing Library registers its own afterEach(cleanup) only when Vitest globals
// are on; they are off here, so rendered components would leak across tests.

import { cleanup } from '@testing-library/vue';
import { afterEach, beforeEach } from 'vitest';
import { writeStorage } from '@voiceroom/ui/storage';

// Unrelated lobby tests should behave the same on every calendar date. The write is the safe one:
// a Node suite has no storage, and a test may have left it denied.
beforeEach(() => writeStorage('voiceroom.eventSeen.new-year-2027', '1'));
afterEach(cleanup);
