# Incident: 9 AM IST digest misses leads after UTC midnight

The daily digest compared SQLite's UTC `created_at` values against a window whose start was constructed as a timezone-less local date and whose end used an IST offset. When the process timezone was UTC rather than IST, `00:00:00` meant UTC midnight, so leads submitted during the first IST morning/first hours after midnight could fall outside the query. The end boundary and IST date calculation were also coupled to process timezone behavior instead of the requested IST calendar day.

The digest now converts the scheduler instant explicitly to Asia/Kolkata (+05:30), derives the previous IST calendar date, and constructs both query bounds as absolute UTC instants. SQLite continues to store ISO timestamps in UTC.

# Incident: "Leads today" drops across Lambda instances

The dashboard counter was held in module-level process memory. Each Lambda instance initialized `leadsToday` independently and incremented only requests routed to that instance, so a dashboard request routed to a fresh or different instance could report zero even when leads had been submitted. The reset logic also used `toDateString()`, which depends on process-local timezone and mixed the UTC system clock with the IST reporting day.

"Leads today" is now calculated from the shared SQLite database for the explicit current IST calendar day. Lead inserts record their UTC ISO timestamp and `/api/stats` counts `created_at` within the IST-derived UTC bounds on every request. This removes per-instance cache state and prevents UTC/IST midnight mismatches.

# Incident: Leads list performs N+1 lookups and full scans

`GET /api/leads` loaded all matching leads in one query, then issued one owner lookup and one notes count query for every lead. At roughly 10 ms per production database round trip, a long list caused substantial latency and a 2N+1 query pattern. The list had no leading indexes for team/owner filtering or created-at ordering, and notes had no index for `lead_id` counts.

The endpoint now joins owner names and calculates note counts in the single leads query. A new migration adds indexes covering lead team/owner filtering and created-at ordering, a created-at index for admin/digest queries, and a lead-id index for note counts. Manager access now also follows the documented team scope instead of exposing leads from every team.

# Incident: Cross-team lead detail and note authorization

The leads list used a team-aware scope, but direct lead detail and note creation routes looked up a lead only by ID. This allowed a sales manager or member to read or add notes to an accounts lead by requesting `/api/leads/:id` or `/api/leads/:id/notes` directly, bypassing the list endpoint's team filtering.

Both direct routes now apply the same `leadScope` authorization predicate used by the list route. An unauthorized lead returns 404, and note creation is rejected before the insert occurs. Admin, manager, and member scopes remain role and team based, with member access restricted to their team and assigned or unassigned leads.

# Incident: Lead notes appear empty after the content migration

Migration 003 added `notes.content` but its backfill used `WHERE content IS NOT NULL`. At that point the added column is populated with `NULL`, so existing note text in `notes.body` was never copied. Seed and any legacy insert paths that stored only `body` could therefore leave `content` null, while the detail route returned `notes.content` directly.

Migration 005 backfills missing or whitespace-only `content` from `body` without editing migrations 001–004. The detail route now reads `COALESCE(content, body)` as a defensive fallback, and the seed inserts both columns for consistency. Existing applied migration history remains unchanged.

# Incident: Rapid double-taps create duplicate leads and emails

The enquiry form generated a `submission_id`, but `POST /api/leads` ignored it. A slow mobile double-tap could therefore send two concurrent requests: each wrote an outbox thank-you email and then a lead, so the database and inbox both received duplicates.

Migration 006 removes already duplicated non-null `submission_id` rows (keeping the oldest lead ID) and adds a partial unique index on `leads.submission_id`. The submission route inserts the lead first and checks the submission ID before sending mail. Repeated or concurrent requests return the existing lead ID with HTTP 200 and do not enqueue a second thank-you email. The web form also adds an in-flight guard so rapid taps are ignored while the first request is pending.
