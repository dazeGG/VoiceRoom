/**
 * The public contract of user CSS: `data-vr-part="<name>"` names an element,
 * `data-vr-state` holds its states separated by spaces. Renaming or removing
 * one breaks CSS people have already written. Our own styles never select on them.
 */
export const THEME_PARTS = [
  // Anywhere on screen: the app shell and the basic controls.
  'app',
  'button',
  'input',
  'avatar',
  'badge',
  'splitter',
  // The left panel.
  'sidebar',
  'sidebar-head',
  'sidebar-chat',
  'sidebar-call',
  'sidebar-profile',
  // The home screen and the friend list.
  'home',
  'room-card',
  'people',
  // A room: its header, the stage and the tiles on it.
  'topbar',
  'stage',
  'participant',
  'participant-avatar',
  'participant-name',
  'participant-video',
  'screen',
  'screen-tile',
  // The call controls.
  'dock-area',
  'dock',
  'dock-button',
  'dock-leave',
  // The room chat and direct messages.
  'chat',
  'chat-header',
  'chat-day',
  'message-group',
  'message-avatar',
  'message-author',
  'message-time',
  'message',
  'message-actions',
  'reply',
  'mention',
  'link-preview',
  'theme-card',
  'attachment',
  'reaction',
  'typing',
  'composer',
  'composer-input',
  'composer-send',
  // Surfaces above the screen.
  'menu',
  'menu-item',
  'popover',
  'tooltip',
  'toast',
  'dialog-overlay',
  'dialog'
] as const;

export const THEME_STATES = [
  // participant (speaking also on avatar, muted also on dock-button, self also on message-group).
  'speaking',
  'muted',
  'deafened',
  'camera',
  'sharing',
  'self',
  // dock-button.
  'on',
  // sidebar-chat (unread also on room-card).
  'current',
  'unread',
  // room-card.
  'live',
  // message.
  'mention',
  // avatar.
  'online',
  'away',
  'dnd'
] as const;
