/**
 * Fixes episodes that freeze shortly before their end (usually ~1 second) instead of firing the
 * `ended` event, which prevents Crunchyroll from autoplaying the next episode.
 *
 * Detection: while the video is within the last few seconds, a watchdog checks whether playback
 * still progresses. If the time stops advancing (stall or unexpected pause) the fix:
 *  1. seeks to the very end so the player can fire `ended` and handle autoplay itself;
 *  2. if `ended` still doesn't happen, opens the next episode via the "next episode" link.
 */
class EndStallFix extends PlayerChild {
  static END_WINDOW = 3; // seconds before the end in which the watchdog is active
  static STALL_TIMEOUT = 1500; // ms without progress before the video counts as stuck
  static FALLBACK_TIMEOUT = 2000; // ms to wait for `ended` after seeking before clicking "next"
  static USER_INPUT_GRACE = 1000; // ms after a user input during which a pause is considered intentional

  #intervalId;
  #lastTime = -1;
  #lastProgressAt = 0;
  #lastUserInputAt = 0;
  #pausedByUser = false;
  #fixed = false;
  #fallbackTimeoutId;

  initMediaId(mediaId) {
    super.initMediaId(mediaId);
    this.#reset();
  }

  initPlayer(player) {
    super.initPlayer(player);

    const userInput = () => (this.#lastUserInputAt = Date.now());
    ['pointerdown', 'keydown'].forEach((type) => {
      document.addEventListener(type, userInput, true);
      this.onDestroy(() => document.removeEventListener(type, userInput, true));
    });

    const listeners = {
      loadstart: () => this.#reset(),
      ended: () => this.#clearFallback(),
      pause: () => {
        this.#pausedByUser = Date.now() - this.#lastUserInputAt < EndStallFix.USER_INPUT_GRACE;
      },
      play: () => (this.#pausedByUser = false),
    };
    Object.entries(listeners).forEach(([type, listener]) => {
      player.addEventListener(type, listener);
      this.onDestroy(() => player.removeEventListener(type, listener));
    });

    this.#intervalId = setInterval(() => this.#check(player), 250);
    this.onDestroy(() => clearInterval(this.#intervalId));
    this.onDestroy(() => this.#clearFallback());
  }

  #reset() {
    this.#lastTime = -1;
    this.#lastProgressAt = Date.now();
    this.#pausedByUser = false;
    this.#fixed = false;
    this.#clearFallback();
  }

  #clearFallback() {
    clearTimeout(this.#fallbackTimeoutId);
    this.#fallbackTimeoutId = undefined;
  }

  #check(player) {
    if (!chromeStorage.fix_end_stall || this.#fixed) return;

    const { currentTime, duration } = player;
    if (!Number.isFinite(duration) || duration <= 0 || player.ended) return;

    const now = Date.now();
    if (currentTime !== this.#lastTime) {
      this.#lastTime = currentTime;
      this.#lastProgressAt = now;
      return;
    }

    if (duration - currentTime > EndStallFix.END_WINDOW) return;
    if (player.seeking || (player.paused && this.#pausedByUser)) return;
    if (now - this.#lastProgressAt < EndStallFix.STALL_TIMEOUT) return;

    this.#fix(player);
  }

  #fix(player) {
    this.#fixed = true;
    try {
      player.currentTime = player.duration;
      if (player.paused) {
        player.play()?.catch(() => {});
      }
    } catch {
      // ignore, fallback below takes over
    }
    this.#fallbackTimeoutId = setTimeout(() => {
      if (!player.ended) {
        document.querySelector('[data-t=next-episode] a')?.click();
      }
    }, EndStallFix.FALLBACK_TIMEOUT);
  }
}
