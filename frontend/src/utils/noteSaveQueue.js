// Keep writes for one editor in order and acknowledge content only after success.
export function createNoteSaveQueue(save, onStatus, initialContentJson = '') {
  let tail = Promise.resolve(true);
  let savedContentJson = initialContentJson;
  let pendingContentCount = 0;
  let queuedContentJson;
  let failedPatch = null;

  return {
    setInitialContent(value) {
      savedContentJson = value;
    },
    enqueue(id, patch) {
      const hasContent = patch.content_json !== undefined;
      if (!failedPatch && hasContent && (
        (pendingContentCount === 0 && patch.content_json === savedContentJson) ||
        (pendingContentCount > 0 && patch.content_json === queuedContentJson)
      )) return tail;

      if (hasContent) {
        pendingContentCount += 1;
        queuedContentJson = patch.content_json;
      }

      let attemptedPatch;
      const operation = tail.then(async () => {
        onStatus('saving');
        attemptedPatch = { ...failedPatch, ...patch };
        const result = await save(id, attemptedPatch);
        if (result == null || result === false) throw new Error('Note save failed');
        failedPatch = null;
        if (attemptedPatch.content_json !== undefined) savedContentJson = attemptedPatch.content_json;
        onStatus('saved');
        return true;
      }).catch(() => {
        failedPatch = attemptedPatch;
        onStatus('error');
        return false;
      }).finally(() => {
        if (hasContent) pendingContentCount -= 1;
      });
      tail = operation;
      return operation;
    }
  };
}
