import { randomUUID } from 'node:crypto';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function checkVersion(draft, expected) {
  if (!draft) fail(409, 'This draft was already queued or removed.');
  // An older composer can still upgrade an unversioned draft once.
  if ((expected === undefined ? 0 : expected) !== (draft.version ?? 0)) {
    fail(409, 'Another tab saved a newer version of this draft.');
  }
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    fail(400, 'Invalid draft identifier.');
  }
}

export function saveDraft(state, input) {
  const drafts = state.drafts ?? [];
  const existing = input.id && drafts.find((draft) => draft.id === input.id);
  if (input.id) {
    checkVersion(existing, input.version);
  } else if (input.clientId !== undefined) {
    // The browser journals this ID before the first request. A lost response
    // must never create a second copy, even if another tab already queued it.
    checkId(input.clientId);
    if (drafts.some(({ id }) => id === input.clientId) ||
        state.posts?.some(({ draftId }) => draftId === input.clientId)) {
      fail(409, 'This draft was already saved or queued.');
    }
  }
  if (input.saveId !== undefined) checkId(input.saveId);
  if (!Array.isArray(input.fields) || input.fields.length > 30) fail(400, 'Invalid draft fields.');
  const fields = input.fields.map((pair) => {
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' ||
        pair[0].length > 40 || typeof pair[1] !== 'string' || pair[1].length > 3000) {
      fail(400, 'Invalid draft field.');
    }
    return [pair[0].trim(), pair[1]];
  });
  const assetId = input.assetId || null;
  if (assetId && (typeof assetId !== 'string' || !Object.hasOwn(state.assets, assetId))) {
    fail(400, 'Media file was not found.');
  }
  const draft = {
    ...existing, id: existing?.id ?? input.clientId ?? randomUUID(),
    fields, assetId, mediaType: assetId ? state.assets[assetId].type : null,
    version: (existing?.version ?? 0) + 1, updatedAt: new Date().toISOString(),
  };
  if (input.source !== undefined) draft.source = input.source;
  if (input.saveId) draft.saveId = input.saveId;
  else delete draft.saveId;
  state.drafts = [draft, ...drafts.filter(({ id }) => id !== draft.id)];
  return draft;
}

// Call after validating the post, immediately before committing both changes.
export function consumeDraft(state, input) {
  if (!input.draftId) return;
  const draft = state.drafts.find(({ id }) => id === input.draftId);
  checkVersion(draft, input.draftVersion);
  state.drafts = state.drafts.filter(({ id }) => id !== draft.id);
  return draft;
}
