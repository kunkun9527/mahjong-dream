import { PlayAction, Result } from './proto_enum.mjs';

/** Extra seconds the server waits past the player's own clock (base + bank). The client counts `defaultMinTimeout +
 *  leftTimer` and then sends its own timeout; without this allowance the server discards (or passes) at the same instant
 *  the client's clock ends, so a click at the visible deadline always arrives after the window closed.
 *  This allowance stays server-side only: the client renders `defaultMinTimeout − ServerRedundantTimeOut` as the base
 *  countdown but switches to the bank when the *announced* base ends, so announcing it would leave a visible stall. */
export var SERVER_REDUNDANT_TIMEOUT = 3;

/** Single writer for the decision slots and human clock. The engine supplies
 * legality, decision policy, player bank, and existing effect callbacks.
 */
export class DecisionWindow {
  constructor(port, humanPresent) {
    this.port = port;
    this.humanPresent = humanPresent;
    this._pending = null;
    this._humanClock = null;
    this._windowId = 0;
    this._expectedDraw = null;
    this._expectedClaim = null;
    this._bufferedDraw = null;
    this._bufferedClaim = null;
    this._timedOut = null;
    this._acceptedClaim = false;
  }
  startHand() {
    this._acceptedClaim = false;
    this._expectedDraw = null;
    this._expectedClaim = null;
    this._timedOut = null;
  }
  clearExpectedDraw() { this._expectedDraw = null; }
  clearExpectedClaim() { this._expectedClaim = null; }
  clearBuffered() {
    this._bufferedDraw = null;
    this._bufferedClaim = null;
  }
  finishHand() {
    // Hand-ending flows discard timers and waits without recording a choice.
    if (this._pending?.timer) clearTimeout(this._pending.timer);
    if (this._humanClock) this.port.note("clock", JSON.stringify({ event: "hand-end", ...this.humanTime() }));
    this._humanClock = null;
    this._publishHumanClock();
    this._pending = null;
    this.clearBuffered();
    this.clearExpectedDraw();
    this.clearExpectedClaim();
  }
  restoreElapsed(saved, kindMismatch) {
    const clock = this._humanClock;
    if (!kindMismatch && clock && saved?.id === clock.id && saved.kind === clock.kind &&
        Number.isFinite(saved.elapsedMs) && saved.elapsedMs > 0) {
      clock.elapsedMs = Math.min(saved.elapsedMs, (clock.base + clock.bank + SERVER_REDUNDANT_TIMEOUT) * 1000);
    }
  }

  setHumanPresent(present) {
    present = !!present;
    if (this.humanPresent === present) return;
    this.humanPresent = present;
    const pending = this._pending;
    if (!present) {
      this._freezeHumanClock();
      if (pending?.timer) { clearTimeout(pending.timer); pending.timer = null; }
    } else {
      if (this._humanClock?.ready && this._humanClock.runningSince == null && !this._bufferedDraw && !this._bufferedClaim) {
        this._humanClock.runningSince = performance.now();
      }
      if (pending && !pending.timer && !this.port.autoHuman) {
        this._armHumanTimer(pending);
        this._queueAutomatic(pending);
      }
    }
    this._publishHumanClock();
    this.port.note("clock", JSON.stringify({ event: present ? "resume" : "pause", ...this.humanTime() }));
  }
  _openHumanClock(kind, base = this.port.baseTime) {
    this._humanClock = {
      id: ++this._windowId, kind, base,
      bank: Number.isFinite(this.port.seat(0).timeBank) ? this.port.seat(0).timeBank : this.port.extraTime,
      ready: !this.port.deferHumanClock || this.port.autoHuman,
      elapsedMs: 0, runningSince: this.humanPresent && (!this.port.deferHumanClock || this.port.autoHuman) ? performance.now() : null,
    };
    this._publishHumanClock();
    this.port.note("clock", JSON.stringify({ event: "open", ...this.humanTime() }), true);
  }
  markHumanReady(id) {
    const clock = this._humanClock;
    if (!clock || clock.id !== id || clock.ready || !this.humanPresent || this.port.finished || this.port.replaying) return false;
    // A request can reach us before the HUD-ready bridge. The action receipt
    // already froze this clock; do not restart it before the engine consumes it.
    if (this._bufferedDraw || this._bufferedClaim) return false;
    clock.ready = true;
    clock.runningSince = performance.now();
    this._publishHumanClock();
    if (this._pending && !this._pending.timer) this._armHumanTimer(this._pending);
    this.port.note("clock", JSON.stringify({ event: "playable", ...this.humanTime() }), true);
    return true;
  }
  _freezeHumanClock() {
    const clock = this._humanClock;
    if (clock?.runningSince != null) {
      clock.elapsedMs += performance.now() - clock.runningSince;
      clock.runningSince = null;
      this._publishHumanClock();
    }
  }
  humanClockState() {
    const clock = this._humanClock;
    if (!clock) return null;
    const time = this.humanTime();
    const baseMs = Math.max(0, clock.base * 1000 - time.elapsedMs);
    const totalMs = Math.max(0, (clock.base + clock.bank) * 1000 - time.elapsedMs);
    return { id: clock.id, baseMs, extraMs: totalMs - baseMs, running: clock.runningSince != null };
  }
  _publishHumanClock() {
    if (this.port.hasClockListener) this.port.publishClock(this.humanClockState());
  }
  humanTime() {
    const c = this._humanClock;
    if (!c) return { defaultMinTimeout: this.port.baseTime, leftTimer: Math.ceil(this.port.seat(0)?.timeBank ?? this.port.extraTime) };
    const elapsedMs = c.elapsedMs + (c.runningSince == null ? 0 : performance.now() - c.runningSince);
    const elapsed = elapsedMs / 1000;
    const baseLeft = Math.max(0, c.base - elapsed);
    const bankLeft = Math.max(0, c.bank - Math.max(0, elapsed - c.base));
    return { id: c.id, kind: c.kind, elapsedMs, bankLeft,
      defaultMinTimeout: Math.ceil(baseLeft), leftTimer: Math.ceil(bankLeft),
      timeoutMs: Math.max(0, (c.base + c.bank + SERVER_REDUNDANT_TIMEOUT) * 1000 - elapsedMs) };
  }
  expectDraw(seat, drew, actions, cantPlays = [], base = this.port.baseTime) {
    this._acceptedClaim = false;
    if (this.port.autoHuman || !this.port.seat(seat)?.isHuman) {
      this._expectedDraw = null;
      return;
    }
    this.port.setProcessing(false);
    if (this._timedOut?.kind === "draw") this._timedOut = null;
    this._expectedDraw = { seat, drew, actions: actions.slice(), cantPlays: cantPlays.slice() };
    this._openHumanClock("draw", base);
  }
  expectClaim(seat, discarderSeat, card, actions) {
    this._acceptedClaim = false;
    if (this.port.autoHuman || !this.port.seat(seat)?.isHuman || !actions?.length) {
      this._expectedClaim = null;
      return;
    }
    this.port.setProcessing(false);
    if (this._timedOut?.kind === "claim") this._timedOut = null;
    this._expectedClaim = { seat, discarderSeat, card, actions: actions.slice() };
    this._openHumanClock("claim");
    this.port.note("claim", `open call window P${seat} can call[${actions.map((act) => this.port.claimName(act)).join("/")}] from P${discarderSeat}'s ${this.port.cardName(card)}`);
  }
  resolveHumanPending(pending, payload, source = "client") {
    if (this._pending !== pending) return;
    if (pending.timer) clearTimeout(pending.timer);
    this._freezeHumanClock();
    const time = this.humanTime();
    const player = this.port.seat(0);
    const bankBefore = player.timeBank;
    player.timeBank = time.bankLeft;
    if (source === "client" && payload?.isTimeout) source = "client-timeout";
    this.port.note("clock", JSON.stringify({ event: "resolve", ...time, source, bankBefore, bankAfter: player.timeBank }));
    this._humanClock = null;
    this._publishHumanClock();
    if (pending.kind === "draw") this._expectedDraw = null;
    else this._expectedClaim = null;
    this._pending = null;
    const applied = {};
    for (const key of ["action", "card", "otherCards"]) if (payload?.[key] != null) applied[key] = payload[key];
    const act = pending.kind === "claim" ? this.port.claimName(applied.action) : this.port.drawName(applied.action);
    const cards = [applied.card, ...(applied.otherCards || [])].filter((value) => value != null).map((value) => this.port.cardName(value)).join(" ");
    this.port.note("human", act + (cards ? " " + cards : "") + " time used " + (time.elapsedMs / 1000).toFixed(1) + "s time bank " + Math.round(player.timeBank * 10) / 10 + "s");
    this.port.record([pending.kind === "draw" ? "d" : "c", applied, player.timeBank]);
    pending.resolve(payload || {});
  }
  _armHumanTimer(pending) {
    if (!this._humanClock?.ready) return;
    const time = this.humanTime();
    this.port.note("clock", JSON.stringify({ event: "arm", ...time, deadline: Date.now() + time.timeoutMs }), true);
    pending.timer = setTimeout(() => {
      if (this._pending !== pending || !this.humanPresent) return;
      const payload = this.port.timeoutHumanAction(pending.kind);
      this.port.note("timeout", "window#" + time.id + " server timeout, executing default action");
      this.resolveHumanPending(pending, payload, "server-timeout");
      this._timedOut = { kind: pending.kind, payload, id: time.id };
    }, time.timeoutMs);
  }
  waitHuman(kind) {
    if (!this._humanClock) this._openHumanClock(kind);
    const replayed = this.port.replayNext(kind === "draw" ? "d" : "c");
    if (replayed) {
      this._humanClock = null;
      this._publishHumanClock();
      if (kind === "draw") this._expectedDraw = null;
      else this._expectedClaim = null;
      this.port.seat(0).timeBank = replayed[2];
      this.port.record(replayed);
      return Promise.resolve({ ...replayed[1] });
    }
    return new Promise((resolve) => {
      const pending = { kind, resolve, timer: null };
      this._pending = pending;
      const buffered = kind === "draw" ? this._bufferedDraw : this._bufferedClaim;
      this.port.note("clock", JSON.stringify({ event: "wait", ...this.humanTime(), buffered: buffered != null }), true);
      if (buffered != null) {
        if (kind === "draw") this._bufferedDraw = null;
        else this._bufferedClaim = null;
        this.port.note("clock", JSON.stringify({ event: "consume-buffer", ...this.humanTime() }), true);
        this.resolveHumanPending(pending, buffered);
        return;
      }
      if (this.port.autoHuman) {
        const payload = this.port.automaticHumanAction(kind) || this.port.timeoutHumanAction(kind);
        queueMicrotask(() => this.resolveHumanPending(pending, payload, "autoplay"));
        return;
      }
      if (this.humanPresent) {
        this._armHumanTimer(pending);
        this._queueAutomatic(pending);
      }
    });
  }
  _queueAutomatic(pending) {
    if (!this.port.automaticHumanAction(pending.kind)) return;
    // The client may cancel the no-call before the microtask runs, or clear the old authorization after reconnecting.
    // In that case keep the original deadline and wait for the human; do not keep executing the captured stale auto-action.
    queueMicrotask(() => {
      if (this._pending !== pending || !this.humanPresent) return;
      const automatic = this.port.automaticHumanAction(pending.kind);
      if (automatic) this.resolveHumanPending(pending, automatic, "client-setting");
    });
  }
  /**
   * The client's countdown can still be running when the server times the window out (the two clocks start at
   * different moments). Its late request is then rejected and the client keeps the buttons up. A late request that
   * matches what the server already did (Pass, or the same auto discard) is acknowledged as a no-op: no state change,
   * no time charge, no humanLog entry. Anything else (a late Pon, Ron or a different discard) still fails.
   * The receipt lives until the next window of the same kind opens.
   */

  ackTimedOut(kind, payload) {
    const done = this._timedOut;
    if (!done || done.kind !== kind || (kind === "draw" ? this._expectedDraw : this._expectedClaim)) return false;
    if (Number(payload?.action ?? PlayAction.Normal) !== done.payload.action) return false;
    const accepted = kind === "claim" ? done.payload.action === PlayAction.Guo : Number(payload?.card) === done.payload.card;
    if (accepted) this.port.note("clock", JSON.stringify({ event: "late-ack", id: done.id, kind }));
    return accepted;
  }
  submitDraw(payload) {
    if (this.ackTimedOut("draw", payload)) return Result.Succ;
    if (!this.humanPresent) return Result.Fail_InvalidSequence;
    const result = this.port.validateTurnPayload(payload);
    if (result !== Result.Succ) return result;
    this._freezeHumanClock();
    this._expectedDraw = null;
    this.port.setProcessing(true);
    if (this._pending && this._pending.kind === "draw") {
      this.resolveHumanPending(this._pending, payload || {});
    } else {
      this._bufferedDraw = payload || {};
    }
    return Result.Succ;
  }
  submitClaim(payload) {
    if (this.ackTimedOut("claim", payload)) return Result.Succ;
    if (!this.humanPresent) return Result.Fail_InvalidSequence;
    const result = this.port.validateClaimPayload(payload);
    if (result !== Result.Succ) {
      // A claim arriving with no window open means the client still believes it is choosing: its button presses would
      // keep being swallowed there. Push the authoritative close (pass + empty end) so it drops them and resumes.
      if (!this._expectedClaim && !this._acceptedClaim && !this.port.handEnded && !this.port.matchOver) this.port.resyncClaimWindow();
      return result;
    }
    this._freezeHumanClock();
    this._expectedClaim = null;
    this.port.setProcessing(true);
    // An accepted claim is still in flight; a duplicate must not send an empty close before the actual result.
    this._acceptedClaim = true;
    if (this._pending && this._pending.kind === "claim") {
      this.resolveHumanPending(this._pending, payload || {});
    } else {
      this._bufferedClaim = payload || {};
    }
    return Result.Succ;
  }
  cancelPending() {
    this._acceptedClaim = false;
    if (this._humanClock) this.port.note("clock", JSON.stringify({ event: "cancel", ...this.humanTime() }));
    this._humanClock = null;
    this._publishHumanClock();
    this._expectedDraw = null;
    this._expectedClaim = null;
    this._timedOut = null;
    this._bufferedDraw = null;
    this._bufferedClaim = null;
    if (!this._pending) return;
    if (this._pending.timer) clearTimeout(this._pending.timer);
    const resolve = this._pending.resolve;
    this._pending = null;
    resolve({});
  }
}
