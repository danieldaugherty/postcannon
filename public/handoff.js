// Existing direct Instagram deliveries keep their original method. A saved
// review delivery must never become automatic when credentials are added.
export function isHandoff({ network, delivery }) {
  return ['x', 'reddit', 'tiktok'].includes(network) || (network === 'instagram' && delivery === 'dia');
}

// Open the platform's own composer. These URLs have no submission action.
export function reviewLink({ network, caption = '', subreddit, redditTitle }, hasMedia = false) {
  if (network === 'instagram') return 'https://www.instagram.com/';
  if (network === 'x') {
    const url = new URL('https://twitter.com/intent/tweet');
    if (caption) url.searchParams.set('text', caption);
    return url.href.length < 4000 ? url.href : 'https://x.com/compose/post';
  }
  if (network === 'tiktok') return 'https://www.tiktok.com/tiktokstudio/upload';
  if (network === 'reddit') {
    const base = /^[a-z0-9_]{2,21}$/i.test(subreddit ?? '') ? 'https://www.reddit.com/r/' + subreddit + '/submit'
      : 'https://www.reddit.com/submit';
    const url = new URL(base);
    if (redditTitle) url.searchParams.set('title', redditTitle);
    if (!hasMedia && caption) {
      url.searchParams.set('type', 'TEXT');
      url.searchParams.set('text', caption);
    }
    if (url.href.length > 4000) url.searchParams.delete('text');
    return url.href;
  }
  throw new Error('This network uses direct publishing.');
}
