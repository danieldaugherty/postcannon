// datetime-local is a wall-clock reading, not an instant. Try the offsets
// on both sides of the date and keep only instants that round-trip exactly.
const minute = 60_000;

export function localInput(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * minute).toISOString().slice(0, 16);
}

export function formatLocal(iso) {
  return new Date(iso).toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
}

export function localTime(value, occurrence = '') {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const result = { zone, iso: null, warning: '', choices: [] };
  const wall = Date.parse(value + 'Z');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value) || !Number.isFinite(wall) ||
      new Date(wall).toISOString().slice(0, 16) !== value) {
    return { ...result, warning: 'Choose a valid local date and time.' };
  }
  const offsets = new Set([-36, 0, 36].map(hours => new Date(wall + hours * 3600000).getTimezoneOffset()));
  const instants = [...offsets].map(offset => new Date(wall + offset * minute))
    .filter(date => localInput(date) === value).sort((a, b) => a - b);
  if (!instants.length) {
    result.warning = 'Clocks move forward in ' + zone + '. This time does not exist. Choose another time.';
  } else if (instants.length === 1) {
    result.iso = instants[0].toISOString();
  } else {
    result.warning = 'Clocks move back in ' + zone + '. This time occurs twice. Choose which occurrence to use.';
    result.choices = instants.map((date, index) => ({
      value: index ? 'later' : 'earlier',
      label: (index ? 'Later' : 'Earlier') + ' · ' + date.toLocaleTimeString(undefined, {
        hour: 'numeric', minute: '2-digit', timeZoneName: 'shortOffset',
      }),
    }));
    const index = result.choices.findIndex(choice => choice.value === occurrence);
    if (index >= 0) result.iso = instants[index].toISOString();
  }
  return result;
}
