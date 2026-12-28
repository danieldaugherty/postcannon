import { indexDeliveries } from './public/duplicates.js';

// The candidate comes from createPost, after resolving accounts and exports.
// Only inspect existing deliveries, never other targets in the candidate.
export function findDuplicates(state, post) {
  // Replaying a consumed draft is never intentional reuse. Let consumeDraft
  // reject it, even if other prior deliveries would also match this content.
  if (post.draftId && state.posts.some(prior => prior.draftId === post.draftId)) return [];
  return indexDeliveries(state.posts, state.assets)(post);
}
