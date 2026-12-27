// The tables of «Части и переменные». The parts and states are the public contract
// of user CSS: the app lists them in apps/web/src/shared/theme/theme-parts.ts, and
// test/theme-reference.test.mjs fails when the page and that list differ.

export interface PartGroup {
  id: string;
  parts: ReadonlyArray<readonly [name: string, description: string]>;
}

export const PART_GROUPS = [
  {
    id: 'basic',
    parts: [
      ['app', 'Главный экран приложения: левая панель и всё рядом с ней'],
      ['button', 'Кнопка с текстом. Кнопки из одного значка сюда не входят'],
      ['input', 'Поле ввода в формах и окнах. Поле сообщения называется composer-input'],
      ['avatar', 'Аватар в списках и окнах'],
      ['badge', 'Счётчик или пометка'],
      ['splitter', 'Граница, за которую тянут панель']
    ]
  },
  {
    id: 'sidebar',
    parts: [
      ['sidebar', 'Левая панель целиком'],
      ['sidebar-head', 'Логотип и название'],
      ['sidebar-chat', 'Строка чата'],
      ['sidebar-call', 'Карточка текущего звонка'],
      ['sidebar-profile', 'Ваш профиль внизу']
    ]
  },
  {
    id: 'home',
    parts: [
      ['home', 'Главная со списком комнат'],
      ['room-card', 'Карточка комнаты'],
      ['people', 'Раздел «Друзья»: список и заявки']
    ]
  },
  {
    id: 'room',
    parts: [
      ['topbar', 'Верхняя строка с названием комнаты'],
      ['stage', 'Область с участниками'],
      ['participant', 'Плитка участника'],
      ['participant-avatar', 'Аватар на плитке'],
      ['participant-name', 'Имя и значки на плитке'],
      ['participant-video', 'Видео с камеры'],
      ['screen', 'Открытая демонстрация экрана'],
      ['screen-tile', 'Плитка с демонстрацией']
    ]
  },
  {
    id: 'dock',
    parts: [
      ['dock-area', 'Место, где стоит панель звонка'],
      ['dock', 'Сама панель'],
      ['dock-button', 'Кнопка микрофона, звука, камеры или экрана'],
      ['dock-leave', 'Кнопка выхода']
    ]
  },
  {
    id: 'chat',
    parts: [
      ['chat', 'Чат целиком'],
      ['chat-header', 'Вкладки чата комнаты или имя собеседника'],
      ['chat-day', 'Разделитель с датой'],
      ['message-group', 'Сообщения одного автора подряд'],
      ['message-avatar', 'Аватар автора'],
      ['message-author', 'Имя автора'],
      ['message-time', 'Время'],
      ['message', 'Одно сообщение'],
      ['message-actions', 'Кнопки при наведении на сообщение'],
      ['reply', 'Цитата в ответе'],
      ['mention', 'Упоминание в тексте'],
      ['link-preview', 'Карточка ссылки'],
      ['theme-card', 'Карточка темы из кода'],
      ['attachment', 'Картинка, файл или голосовое сообщение'],
      ['reaction', 'Реакция'],
      ['typing', 'Строка «печатает»'],
      ['composer', 'Нижняя часть чата с полем ввода'],
      ['composer-input', 'Поле ввода сообщения'],
      ['composer-send', 'Кнопка отправки']
    ]
  },
  {
    id: 'overlay',
    parts: [
      ['menu', 'Меню и выпадающие списки'],
      ['menu-item', 'Пункт меню'],
      ['popover', 'Всплывающая панель'],
      ['tooltip', 'Подсказка'],
      ['toast', 'Уведомление внутри приложения'],
      ['dialog-overlay', 'Затемнение под окном'],
      ['dialog', 'Окно']
    ]
  }
] as const satisfies readonly PartGroup[];

export const STATES: ReadonlyArray<readonly [name: string, parts: readonly string[], when: string]> = [
  ['speaking', ['participant', 'avatar'], 'Сейчас говорит'],
  ['muted', ['participant', 'dock-button'], 'Микрофон, звук или камера выключены'],
  ['deafened', ['participant'], 'Выключил звук и никого не слышит'],
  ['camera', ['participant'], 'Включена камера'],
  ['sharing', ['participant'], 'Показывает экран'],
  ['self', ['participant', 'message-group'], 'Это вы'],
  ['on', ['dock-button'], 'Кнопка включена'],
  ['current', ['sidebar-chat'], 'Открытый чат'],
  ['unread', ['sidebar-chat', 'room-card'], 'Есть непрочитанное'],
  ['live', ['room-card'], 'В комнате кто-то есть'],
  ['mention', ['message'], 'Вас упомянули'],
  ['online', ['avatar'], 'В сети'],
  ['away', ['avatar'], 'Отошёл'],
  ['dnd', ['avatar'], 'Не беспокоить']
];

export interface VariableGroup {
  id: string;
  /** `sample` is the colour in the standard theme Graphite Volt. */
  variables: ReadonlyArray<readonly [name: string, use: string, sample: string]>;
}

export const COLOR_GROUPS = [
  {
    id: 'layers',
    variables: [
      ['--vr-bg', 'Общий фон', 'oklch(15.5% 0.005 260)'],
      ['--vr-surface', 'Панели и окна', 'oklch(17.5% 0.005 260)'],
      ['--vr-surface-2', 'Карточки и поля', 'oklch(19.5% 0.006 260)'],
      ['--vr-surface-3', 'Кнопки и выбранный пункт', 'oklch(24% 0.006 260)'],
      ['--vr-surface-2-hover', 'Карточка под курсором', 'oklch(21% 0.006 260)'],
      ['--vr-surface-3-hover', 'Кнопка под курсором', 'oklch(28% 0.006 260)'],
      ['--vr-hover', 'Подсветка строки под курсором', 'oklch(100% 0 0 / 0.045)'],
      ['--vr-dock-bg', 'Панель звонка', 'oklch(19% 0.006 260 / 0.92)'],
      ['--vr-video-bg', 'Фон за видео', 'oklch(13% 0.005 260)'],
      ['--vr-scrim', 'Подложка имени на плитке', 'oklch(12% 0.005 260 / 0.78)'],
      ['--vr-backdrop', 'Затемнение под окном', 'oklch(0% 0 0 / 0.6)']
    ]
  },
  {
    id: 'text',
    variables: [
      ['--vr-text', 'Основной текст', 'oklch(96% 0.003 260)'],
      ['--vr-text-2', 'Второстепенный текст', 'oklch(72% 0.006 260)'],
      ['--vr-text-muted', 'Подписи и время', 'oklch(71% 0.006 260)'],
      ['--vr-text-3', 'Бледные значки и отметки', 'oklch(54% 0.006 260)'],
      ['--vr-line', 'Тонкие линии', 'oklch(100% 0 0 / 0.07)'],
      ['--vr-line-strong', 'Рамки полей и кнопок', 'oklch(100% 0 0 / 0.12)']
    ]
  },
  {
    id: 'accent',
    variables: [
      ['--vr-accent', 'Главные кнопки и выбранное', 'oklch(90% 0.19 125)'],
      ['--vr-accent-gradient-end', 'Второй цвет яркой кнопки', 'oklch(84% 0.13 175)'],
      ['--vr-accent-hover', 'Главная кнопка под курсором', 'oklch(94% 0.16 125)'],
      ['--vr-accent-ink', 'Текст на акценте', 'oklch(20% 0.04 125)'],
      ['--vr-accent-soft', 'Слабая заливка акцентом', 'oklch(90% 0.19 125 / 0.09)'],
      ['--vr-accent-soft-hover', 'Она же под курсором', 'oklch(90% 0.19 125 / 0.16)'],
      ['--vr-accent-line', 'Рамка поля при вводе', 'oklch(90% 0.19 125 / 0.32)'],
      ['--vr-speaking', 'Рамка говорящего', 'oklch(90% 0.19 125)'],
      ['--vr-brand', 'Зелёный цвет самого VoiceRoom: логотип и новогодняя ёлка', 'oklch(90% 0.19 125)']
    ]
  },
  {
    id: 'status',
    variables: [
      ['--vr-online', 'В сети', 'oklch(90% 0.19 125)'],
      ['--vr-away', 'Отошёл', 'oklch(80% 0.12 80)'],
      ['--vr-dnd', 'Не беспокоить', 'oklch(64% 0.18 25)'],
      ['--vr-offline', 'Не в сети', 'oklch(46% 0.006 260)'],
      ['--vr-danger', 'Опасное действие', 'oklch(60% 0.19 25)'],
      ['--vr-danger-soft', 'Слабая красная заливка', 'oklch(60% 0.19 25 / 0.14)'],
      ['--vr-danger-off', 'Выключенный микрофон или звук', 'oklch(60% 0.19 25 / 0.18)'],
      ['--vr-danger-hover', 'Красная кнопка под курсором', 'oklch(60% 0.19 25 / 0.1)'],
      ['--vr-on-danger', 'Текст на красном', 'oklch(100% 0 0)'],
      ['--vr-success', 'Успех', 'oklch(78% 0.15 150)'],
      ['--vr-warning', 'Предупреждение', 'oklch(80% 0.14 83)'],
      ['--vr-info', 'Информация', 'oklch(75% 0.12 240)'],
      ['--vr-badge-muted-bg', 'Фон серого счётчика', 'oklch(30% 0.006 260)'],
      ['--vr-badge-muted-ink', 'Цифра на сером счётчике', 'oklch(68% 0.006 260)'],
      ['--vr-category-slate', 'Серая пометка', 'oklch(72% 0.006 260)'],
      ['--vr-category-indigo', 'Синяя пометка', 'oklch(74% 0.1 284)']
    ]
  },
  {
    id: 'festive',
    variables: [
      ['--vr-festive-bulb-red', 'Красные огоньки гирлянды', 'oklch(78% 0.15 25)'],
      ['--vr-festive-bulb-amber', 'Жёлтые огоньки', 'oklch(85% 0.14 85)'],
      ['--vr-festive-bulb-ice', 'Голубые огоньки', 'oklch(80% 0.12 220)'],
      ['--vr-festive-bulb-lime', 'Зелёные огоньки', 'oklch(90% 0.19 125)'],
      ['--vr-festive-bulb-violet', 'Фиолетовые огоньки', 'oklch(78% 0.12 320)'],
      ['--vr-festive-warm', 'Тёплое свечение', 'oklch(92% 0.07 85)'],
      ['--vr-festive-gold', 'Золотые детали', 'oklch(86% 0.12 80)'],
      ['--vr-festive-star-core', 'Середина звезды', 'oklch(98% 0.03 125)'],
      ['--vr-festive-drift', 'Снег', 'oklch(90% 0.012 240)'],
      ['--vr-festive-hat', 'Новогодняя шапка', 'oklch(60% 0.19 22)'],
      ['--vr-festive-hat-volt', 'Зелёный эффект на заработанной шапке', 'oklch(90% 0.19 125)'],
      ['--vr-festive-hat-ice', 'Голубой эффект на шапке', 'oklch(84% 0.12 220)'],
      ['--vr-festive-hat-coral', 'Коралловый эффект на шапке', 'oklch(75% 0.15 35)'],
      ['--vr-festive-hat-gold', 'Золотой эффект на шапке', 'oklch(86% 0.13 85)']
    ]
  }
] as const satisfies readonly VariableGroup[];

export const OTHER_VARIABLES: ReadonlyArray<readonly [names: readonly string[], change: string]> = [
  [
    [
      '--radius-4',
      '--radius-6',
      '--radius-8',
      '--radius-10',
      '--radius-12',
      '--radius-16',
      '--radius-20',
      '--radius-24'
    ],
    'Скругления. Число в имени это размер в пикселях при обычном скруглении, крупные числа у крупных элементов'
  ],
  [['--radius-pill'], 'Полностью круглые элементы: счётчики, переключатели, круглые кнопки'],
  [['--font-ui'], 'Шрифт интерфейса'],
  [['--font-display'], 'Крупные заголовки на странице входа в комнату и на странице «не найдено»'],
  [['--font-mono'], 'Шрифт цифр, кодов и логинов'],
  [
    [
      '--space-2',
      '--space-4',
      '--space-6',
      '--space-8',
      '--space-12',
      '--space-16',
      '--space-20',
      '--space-24',
      '--space-32',
      '--space-40',
      '--space-48',
      '--space-64'
    ],
    'Отступы. Чем меньше значения, тем плотнее интерфейс'
  ],
  [
    [
      '--size-16',
      '--size-20',
      '--size-24',
      '--size-28',
      '--size-32',
      '--size-36',
      '--size-40',
      '--size-44',
      '--size-48',
      '--size-56',
      '--size-128'
    ],
    'Высота и ширина кнопок, полей, аватаров и других элементов'
  ],
  [['--icon-12', '--icon-16', '--icon-18', '--icon-20', '--icon-24'], 'Размер значков'],
  [['--room-panel-width'], 'Ширина чата в комнате на компьютере, обычно 360px'],
  [['--vr-room-head-h'], 'Высота верхней строки, обычно 69px'],
  [['--vr-garland-height'], 'Высота новогодней гирлянды'],
  [['--vr-shadow-popover'], 'Тень меню и всплывающих панелей'],
  [['--vr-shadow-modal'], 'Тень окон'],
  [['--vr-shadow-dock'], 'Тень панели звонка'],
  [['--vr-shadow-toast'], 'Тень уведомлений'],
  [
    ['--vr-layer-sidebar-peek', '--vr-layer-dialog', '--vr-layer-popover', '--vr-layer-floating', '--vr-layer-toast'],
    'Порядок слоёв: выдвинутая левая панель, окна, меню, плавающие элементы, уведомления'
  ],
  [['--ease-out'], 'Плавность анимаций']
];
