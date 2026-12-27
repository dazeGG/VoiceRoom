// A leaf module: startup code asks the question without loading the call store.

/**
 * The layout is drawn for a phone held upright. A tablet or a phone on its side
 * keeps the room stage, where the chat panel also has its place beside the call.
 */
export const PORTRAIT_PHONE_QUERY = '(orientation: portrait) and (max-width: 600px)';
