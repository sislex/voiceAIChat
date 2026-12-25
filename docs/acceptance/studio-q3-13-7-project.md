# Studio 13.7 — project experience search

1. Start a fresh minimal native dev stand with `--studio-dev=true --studio-demo=knowledge`
   and the default `VC_USER_MEMORY=1`. Sign in as `user` (developer) and select
   `[Demo] Studio`. Use authenticated requests in that team for every step.
2. GET `/api/projects` and copy the IDs of `[Demo] Alpha` and `[Demo] Beta`.
   POST JSON to `/api/studio/search` with
   `{"q":"cart","type":"scenario","minQuality":1}`. Repeat with each ID as
   `projectId`. Expect HTTP 200 and `scenario:builtin:cart` first, quality 1,
   and `personal checks: N` in reasons. Both stats.attempts and stats.verified
   should equal 1 without a project, 2 in Alpha and 3 in Beta. Repeat as
   `admin`. Reseeding the same stand must not double the counts.
3. As `user`, search for `{"q":"skill:mode:demo-review-alpha:check","type":"skill"}`
   with Alpha. The project skill should appear even with zero attempts.
   With Beta the Alpha skill must be absent. With Alpha and only
   `q=zzzznomatch` expect HTTP 200 and an empty items array.
4. Sign in as `demo-outsider` in the same team. Repeat step 2 with the saved
   project IDs. Both must return HTTP 404 and `{"error":"item_not_found"}`.
   The personal query must not return another user's verified cart history.
