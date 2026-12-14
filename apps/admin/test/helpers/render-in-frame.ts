import { defineComponent, h, type Component } from 'vue';
import type { StaffRole } from '@voiceroom/shared/contracts/staff';
import { provideFrame } from '../../src/frame.ts';
import PageHeader from '../../src/shell/PageHeader.vue';
import { renderAsStaff } from './render.ts';

/**
 * A page under the real page header, as the app shows it: the period control and the refresh status a page
 * registers appear there, not in the page itself.
 */
export function renderInFrame(page: Component, options: { role?: StaffRole; props?: Record<string, unknown> } = {}) {
  const Frame = defineComponent({
    setup() {
      const { refresh, period } = provideFrame();
      return () =>
        h('div', [
          h(PageHeader, { title: 'Страница', refresh: refresh.value, period: period.value }),
          h(page, options.props)
        ]);
    }
  });
  return renderAsStaff(Frame, {}, options.role ?? 'admin');
}
