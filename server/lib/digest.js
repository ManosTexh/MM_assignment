const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const SALES_HEAD = 'sales-head@leaddesk.example';

export function istTodayWindow(now = new Date()) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const istTodayStartUtcMs = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate(),
  );
  return {
    start: new Date(istTodayStartUtcMs - IST_OFFSET_MS),
    end: new Date(istTodayStartUtcMs + 24 * 60 * 60 * 1000 - IST_OFFSET_MS - 1),
  };
}

// The daily summary covers "yesterday" in India (IST).
export function digestWindow(now = new Date()) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const istTodayStartUtcMs = Date.UTC(
    istNow.getUTCFullYear(),
    istNow.getUTCMonth(),
    istNow.getUTCDate(),
  );
  const istYesterdayStartUtcMs = istTodayStartUtcMs - 24 * 60 * 60 * 1000;
  const ymd = new Date(istYesterdayStartUtcMs).toISOString().slice(0, 10);
  const start = new Date(istYesterdayStartUtcMs - IST_OFFSET_MS);
  const end = new Date(istYesterdayStartUtcMs + 24 * 60 * 60 * 1000 - IST_OFFSET_MS - 1);
  return { ymd, start, end };
}

export async function runDigest(db, mailer, now = new Date()) {
  const { ymd, start, end } = digestWindow(now);
  const leads = db
    .prepare('SELECT id, name, email, team, created_at FROM leads WHERE created_at >= ? AND created_at <= ? ORDER BY created_at')
    .all(start.toISOString(), end.toISOString());

  const lines = leads.map((l) => `- ${l.name} (${l.email}), ${l.team}`);
  const body = leads.length ? `${leads.length} new leads on ${ymd}:\n${lines.join('\n')}` : `No new leads on ${ymd}.`;
  await mailer.send({ to: SALES_HEAD, subject: `Lead summary for ${ymd}`, body });

  return { date: ymd, count: leads.length, leads };
}
