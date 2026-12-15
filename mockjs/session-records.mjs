import { RiichiMsg } from './proto_enum.mjs';

// Own record effects, not file/IndexedDB persistence or replay execution.
export function createSessionRecords({ encode, log, onRecord, now = () => Date.now() }) {
  const hands = [];
  let failed = false;
  let lastMs = 0;
  const recordsEvent = (ev) => ev >= RiichiMsg.ENtfToPrepare && ev <= RiichiMsg.ENtfGameStop;
  function discard() {
    hands.length = 0;
    failed = true;
  }
  return {
    get hands() { return hands; },
    get failed() { return failed; },
    get lastMs() { return lastMs; },
    discardLiveFailure(ev) {
      if (recordsEvent(ev)) discard();
    },
    capture(ev, name, bytes, full) {
      if (!recordsEvent(ev) || failed) return;
      try {
        // A failed private encoding invalidates the record; never substitute the masked live bytes.
        const recordBytes = full ? encode(name, full) : bytes;
        if (ev === RiichiMsg.ENtfToPrepare || !hands.length) hands.push([]);
        lastMs = Math.max(lastMs, now());
        hands[hands.length - 1].push([ev, recordBytes, lastMs]);
      } catch (error) {
        discard();
        log("[paipu] Encode failed " + name + ": " + error.message);
      }
    },
    checkpoint(engine, { force = false } = {}) {
      if (force || !engine.replaying) onRecord(engine.matchRecord());
    },
  };
}
