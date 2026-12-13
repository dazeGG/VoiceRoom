import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import type { HatId, MyHats } from '@voiceroom/shared/contracts/hats';
import { fetchMyHats, postClaimHat, postHatPromoHidden, postRedeemPromo, putHeartHat, putWornHat } from '@/api/hats';
import { ApiError } from '@/api/client';
import { getAppRealtime } from '@/api/realtime';
import { t } from '@/shared/i18n';

/** What an account can wear, what it wears and what carries the heart; the picker and every own avatar read it. */
export const useMyHatsStore = defineStore('my-hats', () => {
  const hats = ref<MyHats | null>(null);
  const saving = ref(false);
  const failure = ref('');
  const loading = ref(false);
  const promoDismissed = ref(false);
  // Bumped by every change from the server so an older answer never overwrites a newer one.
  let version = 0;
  let sessionVersion = 0;
  let stopRealtime: (() => void) | undefined;
  let loadController: AbortController | undefined;

  /** The hat other people see on me: the worn one, only while the server says it is the season. */
  const shownHat = computed<HatId | null>(() => (hats.value?.season ? hats.value.worn : null));
  const heartHat = computed<HatId | null>(() => hats.value?.heart ?? null);

  /** In the season and no hat chosen yet: the profile menu offers hats and shows a dot. */
  const unchosen = computed(() => Boolean(hats.value?.season && hats.value.worn === null));
  /** The sidebar card: the same, until it is dismissed (or a hat is chosen, which the server counts as an answer). */
  const promoVisible = computed(() => unchosen.value && !hats.value?.promoHidden);

  /**
   * The hat card owns the sidebar's card slot: while it shows, while the first answer about hats is on its way
   * (so another card does not flash first), and until the next visit once it was dismissed (so closing one card
   * does not bring up another).
   */
  const promoHoldsSlot = computed(
    () => promoVisible.value || promoDismissed.value || (loading.value && hats.value === null)
  );

  function apply(next: MyHats): void {
    version += 1;
    hats.value = next;
  }

  function messageOf(error: unknown): string {
    return error instanceof ApiError ? error.message : t('Не удалось сохранить шапку');
  }

  async function load(): Promise<void> {
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    const seen = version;
    loading.value = true;
    try {
      const loaded = await fetchMyHats(controller.signal);
      if (!controller.signal.aborted && seen === version) apply(loaded);
    } catch {
      // The picker simply stays hidden until a change from the server or the next sign-in brings the hats.
    } finally {
      if (loadController === controller) loading.value = false;
    }
  }

  async function save(action: () => Promise<MyHats>): Promise<boolean> {
    if (saving.value) return false;
    saving.value = true;
    failure.value = '';
    try {
      apply(await action());
      return true;
    } catch (error) {
      failure.value = messageOf(error);
      return false;
    } finally {
      saving.value = false;
    }
  }

  const wear = (hat: HatId | null) => save(() => putWornHat(hat));
  const setHeart = (hat: HatId | null) => save(() => putHeartHat(hat));
  const hidePromo = () =>
    save(async () => {
      const hidden = await postHatPromoHidden();
      promoDismissed.value = true;
      return hidden;
    });
  /** The hat a guest tried on, after registering; the server falls back to «Красная» for one not earned. */
  const claim = (hat: HatId) => save(() => postClaimHat(hat));

  async function redeemPromo(code: string): Promise<void> {
    const session = sessionVersion;
    const seen = version;
    const { hats: updated } = await postRedeemPromo(code);
    if (session !== sessionVersion) return;
    if (seen === version) apply(updated);
    else await load();
  }

  /** Loads the hats and follows `account.hats.updated`; `stop` undoes it at sign-out. */
  function start(): void {
    stop();
    stopRealtime = getAppRealtime().subscribe((event) => {
      if (event.type === 'account.hats.updated') apply(event.payload.hats);
    });
    void load();
  }

  function stop(): void {
    sessionVersion += 1;
    stopRealtime?.();
    stopRealtime = undefined;
    loadController?.abort();
    loadController = undefined;
    loading.value = false;
    promoDismissed.value = false;
    version += 1;
    hats.value = null;
    failure.value = '';
  }

  return {
    hats,
    saving,
    failure,
    shownHat,
    heartHat,
    unchosen,
    promoVisible,
    promoHoldsSlot,
    refresh: load,
    wear,
    setHeart,
    hidePromo,
    claim,
    redeemPromo,
    start,
    stop
  };
});
