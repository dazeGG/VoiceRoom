import {
  computed,
  inject,
  onScopeDispose,
  provide,
  shallowRef,
  type ShallowRef,
  toValue,
  type InjectionKey,
  type MaybeRefOrGetter
} from 'vue';
import type { RangePreset, TimeRange } from './time-range.ts';

export interface RefreshStatus {
  at: number | null;
  everyMs: number;
  busy: boolean;
  reload: () => void;
  what?: string;
}

/** What a page asks of the header's period control: the chosen range, its choices, and how to change it. */
export interface PeriodControl {
  value: TimeRange;
  presets: readonly RangePreset[];
  withTime: boolean;
  resolved?: { from: number; to: number } | null | undefined;
  onChange: (range: TimeRange) => void;
}

type Source<T> = () => T | null;

function pageValue<T>() {
  const source = shallowRef<Source<T>>();
  const value = computed(() => source.value?.() ?? null);

  function report(next: MaybeRefOrGetter<T | null>): void {
    const read = () => toValue(next);
    source.value = read;
    onScopeDispose(() => {
      if (source.value === read) source.value = undefined;
    });
  }

  return { value, report };
}

function createFrame() {
  return {
    title: pageValue<string>(),
    refresh: pageValue<RefreshStatus>(),
    period: pageValue<PeriodControl>(),
    // The range of each section, kept while its pages come and go: the period survives a move between tabs.
    ranges: new Map<string, ShallowRef<TimeRange>>()
  };
}

const frameKey: InjectionKey<ReturnType<typeof createFrame>> = Symbol('admin frame');

export function provideFrame() {
  const frame = createFrame();
  provide(frameKey, frame);
  return {
    pageTitle: frame.title.value,
    refresh: frame.refresh.value,
    period: frame.period.value,
    reportTitle: frame.title.report,
    reportRefresh: frame.refresh.report,
    reportPeriod: frame.period.report
  };
}

export function usePageTitle(title: MaybeRefOrGetter<string | null>): void {
  inject(frameKey, null)?.title.report(title);
}

export function useRefreshStatus(status: MaybeRefOrGetter<RefreshStatus | null>): void {
  inject(frameKey, null)?.refresh.report(status);
}

/** Puts the period control in the page header; it is gone from there when the page is. */
export function usePagePeriod(control: MaybeRefOrGetter<PeriodControl | null>): void {
  inject(frameKey, null)?.period.report(control);
}

/**
 * The range a page shows, shared by the pages of one section and chosen in the header.
 * Without a frame (a page on its own) it is the page's own.
 */
export function usePeriod(options: {
  section: string;
  presets: readonly RangePreset[];
  withTime?: boolean;
  /** What the server answered for the range, shown under a ready-made choice. */
  resolved?: MaybeRefOrGetter<{ from: number; to: number } | null | undefined>;
  initial?: TimeRange;
}): ShallowRef<TimeRange> {
  const frame = inject(frameKey, null);
  const initial: TimeRange = options.initial ?? { kind: 'preset', id: '30d' };
  let range = frame?.ranges.get(options.section);
  if (!range) {
    range = shallowRef(initial);
    frame?.ranges.set(options.section, range);
  }
  const shared = range;
  frame?.period.report(() => ({
    value: shared.value,
    presets: options.presets,
    withTime: options.withTime ?? false,
    resolved: toValue(options.resolved),
    onChange: (next) => {
      shared.value = next;
    }
  }));
  return shared;
}
