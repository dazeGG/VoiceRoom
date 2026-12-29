/** The line under a frame: what this person sees right now and why. */
import type { MidnightHat, MidnightPhase, MidnightReason } from '@/features/room/new-year/midnight.store';

export interface FrameSnapshot {
  joined: boolean;
  phase: MidnightPhase;
  layout: 'scene' | 'strip';
  reason: MidnightReason;
  hat: MidnightHat;
  countdown: string;
  secondsLeft: number;
  /** The viewer's local midnight is behind them. */
  past: boolean;
  cameras: boolean;
  screen: boolean;
  phoneChat: boolean;
  phone: boolean;
  still: boolean;
}

function stripReason(view: FrameSnapshot): string {
  if (view.screen) return 'идёт показ экрана';
  if (view.cameras) return 'включены камеры';
  if (view.phoneChat) return 'на телефоне открыт чат';
  return 'людей и экран закрывать нельзя';
}

function greeting(view: FrameSnapshot): string {
  if (view.reason === 'day') return 'Карточка «С Новым годом» для гостя: зашёл в комнату уже после 8:00 1 января.';
  const shape =
    view.layout === 'strip'
      ? `Узкая полоса с козой над участниками, потому что ${stripReason(view)}`
      : 'Большое поздравление с козой вместо плиток: камер и показа экрана нет';
  return `${shape}. Местная полночь наступила; висит, пока его не закроют крестиком, но не дольше 10 минут.`;
}

function banner(view: FrameSnapshot): string {
  if (view.hat === 'guest') return 'Плашка гостя: шапка ждёт тех, у кого есть аккаунт, поэтому предлагают создать.';
  const late = view.reason === 'joinedLater' ? ' Полночь прошла без этого человека, но голос до 8:00 засчитан.' : '';
  if (view.hat === 'waiting') return `Плашка: шапка ещё в пути («Получаем…»), ждём не дольше 2 минут.${late}`;
  return `Плашка: шапка «Новогодняя ночь» получена, можно надеть. Висит 10 минут.${late}`;
}

/** The line of a frame that shows a moment outside the room. */
export const OUTSIDE_LINES = {
  leave: 'Гость вышел из звонка: шапка, ради которой стоит создать аккаунт, и кнопка регистрации.',
  register: 'Гость нажал «Создать аккаунт»: окно регистрации с обещанием шапки.',
  lobby: 'Аккаунт, не встречавший полночь в звонке, впервые открывает лобби 1 января.'
} as const;

export function describeView(view: FrameSnapshot): string {
  if (!view.joined) return 'Ещё не в голосе: поздравление получают только те, кто в звонке.';
  const still = view.still ? ' Движение отключено: картинка без видео и снега.' : '';
  if (view.phase === 'count') {
    const where = view.layout === 'strip' ? `в узкой полосе (${stripReason(view)})` : 'крупно с козой';
    return `Отсчёт ${view.secondsLeft} ${where}: до местной полуночи меньше 10 секунд.${still}`;
  }
  if (view.phase === 'greeting') return `${greeting(view)}${still}`;
  if (view.phase === 'banner') return banner(view);
  if (view.countdown) {
    const where = view.phone ? 'на телефоне он виден вместе с кнопками' : 'вверху комнаты';
    return `Таймер «До Нового года» ${view.countdown} (${where}): здесь ещё 31 декабря.`;
  }
  if (!view.past) return 'Обычная комната: отсчёт закрыт или полночь ещё далеко.';
  return 'Обычная комната: поздравление позади (плашка ушла, закрыта, шапка надета или не пришла).';
}
