import type { MeaningfulAction } from '@voiceroom/shared/contracts/metrics';

/** What people do, in the words of the ranking: «Говорят дольше минуты». */
export const ACTION_PEOPLE_LABELS: Record<MeaningfulAction, string> = {
  voice: 'Говорят дольше минуты',
  message: 'Пишут сообщения',
  reaction: 'Ставят реакции',
  call_answered: 'Отвечают на звонки',
  call_placed: 'Звонят сами',
  room_created: 'Создают комнаты'
};
