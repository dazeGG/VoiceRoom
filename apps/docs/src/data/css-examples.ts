// The recipes of «Примеры CSS». Check a new or changed one in the running app: the e2e
// suite (apps/web/e2e/theme-css.spec.ts) only proves that the app keeps all its rules.

export interface CssExample {
  title: string;
  css: string;
  note?: string;
}

export interface ExampleGroup {
  id: string;
  examples: readonly CssExample[];
}

export const EXAMPLE_GROUPS: readonly ExampleGroup[] = [
  {
    id: 'colors',
    examples: [
      {
        title: 'Другой акцент только в чате',
        css: `[data-vr-part="chat"] {
  --vr-accent: #ff8fc0;
  --vr-accent-ink: #2b0a1a;
}`,
        note: 'Переменную можно поменять для одной части, остальные её не заметят.'
      },
      {
        title: 'Чёрный фон для OLED-экрана',
        css: `:root {
  --vr-bg: #000;
  --vr-surface: #000;
  --vr-surface-2: #0b0b0c;
  --vr-surface-3: #161618;
}`
      },
      {
        title: 'Зелёная рамка говорящего',
        css: `:root {
  --vr-speaking: #4ade80;
}`
      },
      {
        title: 'Заметные линии',
        css: `:root {
  --vr-line: rgb(255 255 255 / 0.18);
  --vr-line-strong: rgb(255 255 255 / 0.3);
}`
      }
    ]
  },
  {
    id: 'shape',
    examples: [
      {
        title: 'Без скруглений',
        css: `:root {
  --radius-4: 0;
  --radius-6: 0;
  --radius-8: 0;
  --radius-10: 0;
  --radius-12: 0;
  --radius-16: 0;
  --radius-20: 0;
  --radius-24: 0;
}`,
        note: 'Аватары, счётчики и переключатели остаются круглыми.'
      },
      {
        title: 'Плотный интерфейс',
        css: `:root {
  --space-8: 6px;
  --space-12: 8px;
  --space-16: 10px;
  --space-20: 14px;
}`
      },
      {
        title: 'Без теней',
        css: `:root {
  --vr-shadow-popover: none;
  --vr-shadow-modal: none;
  --vr-shadow-dock: none;
  --vr-shadow-toast: none;
}`
      }
    ]
  },
  {
    id: 'fonts',
    examples: [
      {
        title: 'Свой шрифт во всём приложении',
        css: `:root {
  --font-ui: "Comic Sans MS", "Segoe UI", sans-serif;
}`,
        note: 'Шрифт должен быть установлен на вашем компьютере.'
      },
      {
        title: 'Моноширинный чат',
        css: `[data-vr-part="chat"] {
  --font-ui: Consolas, Menlo, monospace;
}

[data-vr-part="message"] {
  font-family: Consolas, Menlo, monospace;
}`
      },
      {
        title: 'Крупный текст сообщений',
        css: `[data-vr-part="message"] {
  font-size: 17px;
  line-height: 1.5;
}`
      }
    ]
  },
  {
    id: 'participants',
    examples: [
      {
        title: 'Свечение вокруг говорящего',
        css: `[data-vr-part="participant"][data-vr-state~="speaking"] {
  box-shadow:
    inset 0 0 0 2px var(--vr-speaking),
    0 0 20px var(--vr-speaking);
}`
      },
      {
        title: 'Пульсирующая рамка',
        css: `@keyframes speaking-pulse {
  50% {
    outline-width: 5px;
  }
}

[data-vr-part="participant"][data-vr-state~="speaking"] {
  outline: 1px solid var(--vr-speaking);
  animation: speaking-pulse 1.2s ease-in-out infinite;
}`
      },
      {
        title: 'Приглушить тех, у кого выключен микрофон',
        css: `[data-vr-part="participant"][data-vr-state~="muted"] {
  opacity: 0.55;
}`
      },
      {
        title: 'Одинаковые серые плитки',
        css: `[data-vr-part="participant"] {
  background: var(--vr-surface-3);
}`
      },
      {
        title: 'Квадратные аватары',
        css: `[data-vr-part="participant-avatar"],
[data-vr-part="message-avatar"] {
  border-radius: 22%;
}`,
        note: 'Меняет аватары на плитках и в чате.'
      },
      {
        title: 'Имя по центру плитки снизу',
        css: `[data-vr-part="participant-name"] {
  inset-inline: 0;
  justify-items: center;
  max-width: none;
}`
      },
      {
        title: 'Имена только при наведении',
        css: `[data-vr-part="participant-name"] {
  opacity: 0;
  transition: opacity 150ms;
}

[data-vr-part="participant"]:hover [data-vr-part="participant-name"],
[data-vr-part="participant"]:focus-visible [data-vr-part="participant-name"] {
  opacity: 1;
}`
      },
      {
        title: 'Видео без чёрных полос',
        css: `[data-vr-part="participant-video"] {
  object-fit: cover;
}`,
        note: 'Края кадра обрежутся.'
      },
      {
        title: 'Выделить себя',
        css: `[data-vr-part="participant"][data-vr-state~="self"] {
  border: 2px dashed var(--vr-text);
}`,
        note: 'Пунктирная рамка вокруг вашей плитки.'
      }
    ]
  },
  {
    id: 'dock',
    examples: [
      {
        title: 'Круглая панель и кнопки',
        css: `[data-vr-part="dock"],
[data-vr-part="dock-button"],
[data-vr-part="dock-leave"] {
  border-radius: 999px;
}`
      },
      {
        title: 'Панель слева, столбиком',
        css: `/* Только в широком окне: в узком чат закрыл бы панель */
@media (min-width: 1101px) {
  /* Даём панели всю высоту области участников и место слева от плиток */
  [data-vr-part="stage"] :has(> [data-vr-part="dock-area"]) {
    position: static;
  }

  [data-vr-part="stage"]:has([data-vr-part="dock-area"]) {
    padding: 20px 20px 20px 96px;
  }

  [data-vr-part="dock-area"] {
    inset: 0 auto 0 16px;
    align-items: center;
    padding: 0;
  }

  [data-vr-part="dock-area"] [data-vr-part="dock"] {
    flex-direction: column;
    flex-wrap: nowrap;
  }
}`,
        note: 'Действует в окне шире 1100 пикселей.'
      },
      {
        title: 'Кнопки без подложки',
        css: `[data-vr-part="dock"] {
  border-color: transparent;
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
}`
      },
      {
        title: 'Полупрозрачная, пока не наведёшь',
        css: `[data-vr-part="dock"] {
  opacity: 0.35;
  transition: opacity 150ms;
}

[data-vr-part="dock"]:hover,
[data-vr-part="dock"]:focus-within {
  opacity: 1;
}`
      },
      {
        title: 'Выключенные кнопки ярко-красные',
        css: `[data-vr-part="dock-button"][data-vr-state~="muted"] {
  background: var(--vr-danger);
  color: #fff;
}`,
        note: 'Микрофон, звук и камера в панели звонка.'
      }
    ]
  },
  {
    id: 'stage',
    examples: [
      {
        title: 'Точки',
        css: `[data-vr-part="stage"] {
  background-image: radial-gradient(var(--vr-line-strong) 1px, transparent 1px);
  background-size: 22px 22px;
}`
      },
      {
        title: 'Сетка',
        css: `[data-vr-part="stage"] {
  background-image:
    linear-gradient(var(--vr-line) 1px, transparent 1px),
    linear-gradient(90deg, var(--vr-line) 1px, transparent 1px);
  background-size: 32px 32px;
}`
      },
      {
        title: 'Своя картинка',
        css: `[data-vr-part="stage"] {
  background: url("data:image/webp;base64,…") center / cover;
}`,
        note: 'Как вставить картинку, написано на странице «Свой CSS».'
      }
    ]
  },
  {
    id: 'chat',
    examples: [
      {
        title: 'Сообщения в пузырях',
        css: `[data-vr-part="message"] {
  width: fit-content;
  max-width: 100%;
  margin: 4px 0 0;
  padding: 8px 12px;
  border-radius: 14px;
  background: var(--vr-surface-3);
}

[data-vr-part="message"]::before {
  display: none;
}`
      },
      {
        title: 'Свои сообщения другим цветом',
        css: `[data-vr-part="message-group"][data-vr-state~="self"] [data-vr-part="message"] {
  color: var(--vr-accent);
}`
      },
      {
        title: 'Без аватаров',
        css: `[data-vr-part="message-avatar"] {
  display: none;
}`
      },
      {
        title: 'Время только при наведении',
        css: `[data-vr-part="message-time"] {
  opacity: 0;
}

[data-vr-part="message-group"]:hover [data-vr-part="message-time"] {
  opacity: 1;
}`
      },
      {
        title: 'Заметные упоминания',
        css: `[data-vr-part="message"][data-vr-state~="mention"]::before {
  background: var(--vr-accent-soft-hover);
}`
      },
      {
        title: 'Широкий чат',
        css: `:root {
  --room-panel-width: 460px;
}`,
        note: 'Меняет ширину чата в комнате на компьютере.'
      },
      {
        title: 'Круглое поле ввода',
        css: `[data-vr-part="composer"] div:has([data-vr-part="composer-input"]) {
  border-radius: 24px;
}

[data-vr-part="composer-send"] {
  border-radius: 999px;
}`
      },
      {
        title: 'Размыть картинки, пока не наведёшь',
        css: `[data-vr-part="attachment"] {
  filter: blur(18px);
}

[data-vr-part="attachment"]:hover,
[data-vr-part="attachment"]:focus-within {
  filter: none;
}`
      }
    ]
  },
  {
    id: 'sidebar',
    examples: [
      {
        title: 'Открытый чат заливкой акцента',
        css: `[data-vr-part="sidebar-chat"][data-vr-state~="current"] {
  --vr-text: var(--vr-accent-ink);
  --vr-text-2: var(--vr-accent-ink);
  --vr-text-muted: var(--vr-accent-ink);
  background: var(--vr-accent);
  color: var(--vr-accent-ink);
}`
      },
      {
        title: 'Полоска у непрочитанных',
        css: `[data-vr-part="sidebar-chat"][data-vr-state~="unread"] {
  box-shadow: inset 3px 0 0 var(--vr-accent);
}`
      },
      {
        title: 'Без логотипа',
        css: `[data-vr-part="sidebar-head"] {
  visibility: hidden;
}`
      }
    ]
  },
  {
    id: 'overlays',
    examples: [
      {
        title: 'Полупрозрачные меню',
        css: `[data-vr-part="menu"],
[data-vr-part="popover"] {
  background: rgb(20 21 23 / 0.7);
  backdrop-filter: blur(20px);
}`
      },
      {
        title: 'Размыть экран под окном',
        css: `[data-vr-part="dialog-overlay"] {
  backdrop-filter: blur(14px);
}`
      },
      {
        title: 'Уведомления цветом акцента',
        css: `[data-vr-part="toast"] {
  --vr-info: var(--vr-accent-ink);
  --vr-success: var(--vr-accent-ink);
  --vr-warning: var(--vr-accent-ink);
  --vr-danger: var(--vr-accent-ink);
  --vr-text-2: var(--vr-accent-ink);
  --vr-text-muted: var(--vr-accent-ink);
  background: var(--vr-accent);
  color: var(--vr-accent-ink);
}`
      }
    ]
  },
  {
    id: 'behaviour',
    examples: [
      {
        title: 'Без анимаций',
        css: `*,
*::before,
*::after {
  animation: none !important;
  transition: none !important;
}`
      },
      {
        title: 'Узкий чат в небольшом окне',
        css: `@media (max-width: 1100px) {
  :root {
    --room-panel-width: 280px;
  }
}`,
        note: 'Действует, когда окно не шире 1100 пикселей.'
      },
      {
        title: 'Курсор-прицел',
        css: `[data-vr-part="stage"] {
  cursor: crosshair;
}`
      }
    ]
  }
];

export const FULL_EXAMPLE = `:root {
  --vr-speaking: #4ade80;
  --radius-16: 6px;
  --radius-20: 10px;
}

[data-vr-part="stage"] {
  background-image: radial-gradient(var(--vr-line-strong) 1px, transparent 1px);
  background-size: 22px 22px;
}

[data-vr-part="participant"] {
  background: var(--vr-surface-3);
}

[data-vr-part="participant"][data-vr-state~="muted"] {
  opacity: 0.55;
}

/* Только в широком окне: в узком чат закрыл бы панель */
@media (min-width: 1101px) {
  /* Даём панели всю высоту области участников и место слева от плиток */
  [data-vr-part="stage"] :has(> [data-vr-part="dock-area"]) {
    position: static;
  }

  [data-vr-part="stage"]:has([data-vr-part="dock-area"]) {
    padding: 20px 20px 20px 96px;
  }

  [data-vr-part="dock-area"] {
    inset: 0 auto 0 16px;
    align-items: center;
    padding: 0;
  }

  [data-vr-part="dock-area"] [data-vr-part="dock"] {
    flex-direction: column;
    flex-wrap: nowrap;
  }
}

[data-vr-part="message"] {
  width: fit-content;
  max-width: 100%;
  margin: 4px 0 0;
  padding: 8px 12px;
  border-radius: 6px;
  background: var(--vr-surface-3);
}

[data-vr-part="message"]::before {
  display: none;
}`;
