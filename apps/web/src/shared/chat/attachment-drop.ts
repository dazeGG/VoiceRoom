// Dropping files onto a chat: the surface counts nested drag enters so the
// overlay stays up while the pointer crosses child elements, and a drop hands
// the files to the conversation's compose store.

import { t } from '@/shared/i18n';
import { markRaw, ref } from 'vue';
import { dataTransferHasFiles, filesFromDataTransfer, type AttachmentComposeStore } from './attachment-compose';

export class AttachmentDrop {
  /** Nested drag enters over the surface; above zero the overlay shows. */
  readonly #depth = ref(0);

  #media: () => AttachmentComposeStore | null;
  #onError: (message: string) => void;

  constructor(options: { media: () => AttachmentComposeStore | null; onError: (message: string) => void }) {
    markRaw(this);
    this.#media = options.media;
    this.#onError = options.onError;
  }

  get depth(): number {
    return this.#depth.value;
  }

  set depth(value: number) {
    this.#depth.value = value;
  }

  get active(): boolean {
    return this.depth > 0;
  }

  #accepts(event: DragEvent): boolean {
    const media = this.#media();
    return !!media && dataTransferHasFiles(event.dataTransfer, media.chatFiles);
  }

  enter = (event: DragEvent): void => {
    if (!this.#accepts(event)) return;
    event.preventDefault();
    this.depth += 1;
  };

  over = (event: DragEvent): void => {
    if (!this.#accepts(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  };

  leave = (event: DragEvent): void => {
    if (!this.depth) return;
    event.preventDefault();
    this.depth = Math.max(0, this.depth - 1);
  };

  drop = async (event: DragEvent): Promise<void> => {
    this.depth = 0;
    const media = this.#media();
    if (!media) return;
    const files = filesFromDataTransfer(event.dataTransfer, media.chatFiles);
    if (!files.length) return;
    event.preventDefault();
    try {
      await media.addFiles(files);
    } catch (cause) {
      this.#onError(
        cause instanceof Error
          ? cause.message
          : t(media.chatFiles ? 'Не удалось загрузить файл' : 'Не удалось загрузить изображение')
      );
    }
  };
}
