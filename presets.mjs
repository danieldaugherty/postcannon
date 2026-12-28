import { randomUUID } from 'node:crypto';

const networks = ['instagram', 'tiktok', 'x', 'bluesky', 'reddit'];
const defaults = [
  { id: 'all', name: 'All platforms', networks, version: 1 },
  { id: 'short-video', name: 'Short-form video', networks: ['instagram', 'tiktok'], version: 1 },
  { id: 'text', name: 'Text only', networks: ['x', 'bluesky', 'reddit'], version: 1 },
];

export function presetsFor(state) {
  return structuredClone(state.presets ?? defaults);
}

// Presets seed destinations only. Copy, schedule and per-post overrides stay
// on the draft, even when the preset is later renamed or edited.
export function presetFields(preset) {
  return preset.networks.map(network => ['network', network]);
}

export async function route(req, res, path, ctx) {
  if (path !== '/api/presets' || req.method !== 'POST') return false;
  const { state, readJson, fail, send, save } = ctx;
  const input = await readJson(req);
  const list = presetsFor(state);
  const existing = list.find(item => item.id === input.id);
  if (input.id != null && !existing) fail(404, 'Preset not found.');
  if (existing && input.version !== undefined && existing.version !== input.version) {
    fail(409, 'This preset changed in another tab. Reopen the preset editor to review it.');
  }
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 64) fail(400, 'Enter a preset name up to 64 characters.');
  if (list.some(item => item !== existing && item.name.toLowerCase() === name.toLowerCase())) {
    fail(409, 'That preset name is in use. Choose a different name or edit the existing preset.');
  }
  const chosen = input.networks;
  if (!Array.isArray(chosen) || !chosen.length || chosen.length > networks.length ||
      new Set(chosen).size !== chosen.length || !chosen.every(network => networks.includes(network))) {
    fail(400, 'Choose at least one destination and include each network only once.');
  }
  const preset = {
    id: existing?.id ?? randomUUID(), name, networks: [...chosen],
    version: (existing?.version ?? 0) + 1,
  };
  if (existing) list[list.indexOf(existing)] = preset;
  else list.push(preset);
  const previous = state.presets;
  state.presets = list;
  try {
    save();
  } catch (error) {
    if (previous === undefined) delete state.presets;
    else state.presets = previous;
    throw error;
  }
  send(res, existing ? 200 : 201, preset);
  return true;
}
