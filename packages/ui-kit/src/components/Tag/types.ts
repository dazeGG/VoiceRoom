export interface TagProps {
  size?: 'sm' | 'md';
  /** `beta`: a static label of VoiceRoom R. */
  variant?: 'default' | 'reaction' | 'beta';
  emoji?: string;
  count?: number;
  label?: string;
  selectable?: boolean;
  removable?: boolean;
  disabled?: boolean;
}

export interface TagCountProps {
  count: number;
  label: string;
}
