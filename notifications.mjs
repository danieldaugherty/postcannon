const kinds = { ready:'Ready for review', verify:'Check whether it published', failed:'Delivery failed' };

function pending(state) {
  const rows = [];
  for (const post of state.posts) for (const target of post.targets) {
    if (!Object.hasOwn(kinds, target.status)) continue;
    const id = [post.id, target.network, target.version ?? 0, target.status].join('.');
    rows.push({ post, target, id });
  }
  return rows;
}

export function alertsFor(state) {
  return pending(state).map(({ id, post, target }) => ({
    id, postId:post.id, title:post.title, network:target.network, status:target.status,
    text:target.authentication ? 'Check sign-in' : kinds[target.status],
    at: target.updatedAt || post.due, read:target.readAlert === id, claimed:target.notifiedAlert === id,
  })).sort((a,b) => Date.parse(b.at) - Date.parse(a.at));
}

export async function route(req, res, path, ctx) {
  if (req.method !== 'POST' || !['/api/alerts/read','/api/alerts/claim'].includes(path)) return false;
  const { ids } = await ctx.readJson(req);
  if (!Array.isArray(ids) || ids.length > 500 || ids.some(id=>typeof id !== 'string')) ctx.fail(400,'Choose valid alerts.');
  const selected = new Set(ids);
  const changed = [];
  for (const { id, target } of pending(ctx.state)) {
    if (!selected.has(id) || target.readAlert === id) continue;
    if (path === '/api/alerts/claim') {
      if (target.notifiedAlert === id) continue;
      target.notifiedAlert = id;
    } else target.readAlert = id;
    changed.push(id);
  }
  if (changed.length) ctx.save();
  ctx.send(res, 200, { ids:changed });
  return true;
}
