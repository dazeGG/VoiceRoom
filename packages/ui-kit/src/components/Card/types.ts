export interface CardProps {
  as?: 'div' | 'section' | 'article';
  /**
   * `dashed`: a dashed outline and no fill, for an optional invitation that sits apart from the content around it.
   * `raised`: the next surface up, for a card inside a panel or a chat.
   * `beta`: the VoiceRoom R surface, with a soft light under a mouse.
   */
  variant?: 'default' | 'dashed' | 'raised' | 'beta';
  /** No padding and clipped corners, for a picture that reaches the card's edges; the content pads itself. */
  flush?: boolean;
}
