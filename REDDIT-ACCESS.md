# PostCannon community lookup

[Open Reddit’s commercial access form](https://support.reddithelp.com/hc/en-us/requests/new?tf_42139884615700=api_request_type_enterprise_clone&ticket_form_id=14868593862164). This draft has not been submitted. Provide the business contact and expected usage requested by Reddit. Keep tokens and credentials out of the description.

## Proposed request

We request written approval for read-only access to help a single business user follow community rules when preparing Reddit posts. PostCannon is a local macOS dashboard. We want to check community-specific restrictions before queueing a post and before opening Reddit’s composer for human review.

For a selected community we would use OAuth to retrieve its posting rules and the first 25 hot submissions to identify stickied announcements. We would inspect rule descriptions and stickied titles and text locally using deterministic English pattern matching. We would discard the response text after parsing. Derived restrictions, source numbers and links to pinned announcements would be cached in memory for 15 minutes. On a failed refresh, we would keep previously detected restrictions as safety limits until the next successful lookup. The local delivery record would retain the review time, restriction categories and posting intervals. The operator’s own delivery history is used to flag scheduling conflicts.

The API lookup itself sends no Reddit content to a language model. A separate, user-initiated writing feature can send the community name, rules copied from the browser, user-entered pinned notices, derived restrictions and topic to Codex for drafting. Please clarify permitted uses and any additional authorization needed for that transfer. We collect no account histories and perform no audience targeting, voting, messaging or API posting. The operator reviews and submits each post on Reddit. Our dashboard can open either a blank submit page or a submit link with the operator’s draft title and text in the URL.

Please confirm which access method, registration, labeling, retention, rate limits and fees apply to this use. Please also clarify whether the user-initiated prefilled submit link requires any additional approval.
