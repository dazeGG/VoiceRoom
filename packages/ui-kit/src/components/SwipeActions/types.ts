import type { Component } from 'vue';

export interface SwipeAction {
  id: string;
  label: string;
  icon: Component;
  tone?: 'default' | 'danger';
}

export interface SwipeActionsProps {
  actions: SwipeAction[];
  /** Turns the gesture off. */
  disabled?: boolean;
}
