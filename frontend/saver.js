// Autosave for one document. Only one save travels at a time, so a person never conflicts with themselves.
export function createSaver({ version, read, send, onState, delay = 1000, retryDelay = 5000 }) {
  let dirty = false;
  let running = null; // the promise of the save in progress
  let blocked = false; // conflict or lost access, the person has to choose
  let stopped = false;
  let unsure = null; // text sent without an answer, the server may have it or not
  let timer = null;

  const report = (state, error) => {
    if (!stopped) onState(state, error);
  };

  async function run() {
    while (dirty && !blocked && !stopped) {
      const newest = read();
      // the same text goes first, so the server can tell a retry from the change of another person
      const content = unsure ?? newest;
      dirty = content !== newest;
      report("saving");
      try {
        version = (await send(content, version)).version;
        unsure = null;
      } catch (error) {
        dirty = true;
        unsure = error.status === 0 ? content : null;
        blocked = [403, 404, 409].includes(error.status);
        report(blocked ? "blocked" : "failed", error);
        // sending the same text again cannot help when the server refused it
        const refused = error.status >= 400 && error.status < 500 && error.status !== 429;
        if (!blocked && !refused && !stopped) timer = setTimeout(flush, retryDelay);
        return false;
      }
    }
    if (!dirty) report("saved");
    return !dirty;
  }

  function flush() {
    clearTimeout(timer);
    if (stopped) return Promise.resolve(true); // the person already decided what to do with the text
    if (blocked) return Promise.resolve(false);
    if (!dirty && !running) return Promise.resolve(true);
    running ??= run().finally(() => (running = null));
    return running;
  }

  return {
    changed() {
      dirty = true;
      if (blocked || stopped) return;
      if (!running) report("waiting");
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
    },
    flush,
    isPending: () => !stopped && (dirty || running !== null),
    version: () => version,
    accept(newVersion) {
      version = newVersion;
    },
    stop() {
      stopped = true;
      dirty = false;
      clearTimeout(timer);
    },
  };
}
