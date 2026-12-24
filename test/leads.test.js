import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';
import { openDb, migrate } from '../server/db.js';

test('health check responds', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  await t.close();
});

test('enquiry form creates a lead and sends a thank-you email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'Test Person', email: 'test@mail.example', message: 'Hello' },
  });
  assert.equal(res.status, 201);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  await t.close();
});

test('enquiry form rejects a missing email', async () => {
  const t = await startTestServer();
  const res = await t.request('/api/leads', { method: 'POST', body: { name: 'A', message: 'Hi' } });
  assert.equal(res.status, 400);
  await t.close();
});

test('admin can list leads', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@mail.example', message: 'Hi' } });
  const res = await t.request('/api/leads', { userId: 1 });
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  await t.close();
});

test('digest includes leads submitted just after midnight IST', async () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const t = await startTestServer({
      clock: () => new Date('2026-01-02T03:30:00.000Z'), // 9:00 AM IST
    });
    t.db.prepare(
      'INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)',
    ).run('Late Lead', 'late@mail.example', 'Submitted at 00:30 IST', 'sales', '2025-12-31T19:00:00.000Z');

    const res = await t.request('/api/internal/digest', { method: 'POST' });

    assert.equal(res.status, 200);
    assert.equal(res.body.date, '2026-01-01');
    assert.equal(res.body.count, 1);
    assert.equal(res.body.leads[0].email, 'late@mail.example');
    await t.close();
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});

test('leads today is shared across Lambda instances', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const clock = () => new Date('2026-12-24T20:30:00.000Z'); // 2:00 AM IST

  const instanceA = await startTestServer({ clock, db });
  const instanceB = await startTestServer({ clock, db });

  const created = await instanceA.request('/api/leads', {
    method: 'POST',
    body: { name: 'Shared Lead', email: 'shared@mail.example', message: 'Cross-instance lead' },
  });
  assert.equal(created.status, 201);

  const stats = await instanceB.request('/api/stats');
  assert.equal(stats.status, 200);
  assert.equal(stats.body.leadsToday, 1);

  await instanceA.close();
  await instanceB.close();
});

test('leads list uses indexes and combines owner and note counts', async () => {
  const db = openDb(':memory:');
  migrate(db);

  addUser(db, { id: 1, role: 'manager', team: 'sales' });
  addUser(db, { id: 2, role: 'member', team: 'sales' });
  addUser(db, { id: 3, role: 'member', team: 'accounts' });

  db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('Sales Lead', 'sales@mail.example', 'Sales', 'sales', 2, '2026-12-24T20:30:00.000Z');
  db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('Accounts Lead', 'accounts@mail.example', 'Accounts', 'accounts', 3, '2026-12-24T21:30:00.000Z');

  db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)',
  ).run(1, 2, 'First note', 'First note');

  const t = await startTestServer({ db });
  const res = await t.request('/api/leads', { userId: 1 });

  assert.equal(res.status, 200);
  assert.equal(res.body.length, 1);
  assert.equal(res.body[0].owner_name, 'User 2');
  assert.equal(res.body[0].notes_count, 1);

  const indexNames = db.prepare("PRAGMA index_list('leads')").all().map((row) => row.name);
  assert.equal(indexNames.includes('idx_leads_team_owner_created_at'), true);
  assert.equal(indexNames.includes('idx_leads_created_at'), true);

  const noteIndexNames = db.prepare("PRAGMA index_list('notes')").all().map((row) => row.name);
  assert.equal(noteIndexNames.includes('idx_notes_lead_id'), true);

  await t.close();
});

test('sales manager cannot read or add notes to accounts leads', async () => {
  const db = openDb(':memory:');
  migrate(db);

  addUser(db, { id: 1, role: 'manager', team: 'sales' });
  addUser(db, { id: 2, role: 'manager', team: 'accounts' });
  addUser(db, { id: 3, role: 'member', team: 'accounts' });

  db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id) VALUES (?, ?, ?, ?, ?)',
  ).run('Accounts Lead', 'accounts@mail.example', 'Private', 'accounts', 3);

  const t = await startTestServer({ db });

  const detail = await t.request('/api/leads/1', { userId: 1 });
  assert.equal(detail.status, 404);

  const note = await t.request('/api/leads/1/notes', {
    method: 'POST',
    userId: 1,
    body: { text: 'Unauthorized note' },
  });
  assert.equal(note.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM notes').get().count, 0);

  await t.close();
});

test('lead detail restores legacy note body when content is null', async () => {
  const db = openDb(':memory:');
  migrate(db);

  addUser(db, { id: 1, role: 'admin', team: 'sales' });
  db.prepare(
    'INSERT INTO leads (name, email, message, team) VALUES (?, ?, ?, ?)',
  ).run('Legacy Lead', 'legacy@mail.example', 'Legacy', 'sales');
  db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, NULL)',
  ).run(1, 1, 'Legacy follow-up text');

  const t = await startTestServer({ db });
  const res = await t.request('/api/leads/1', { userId: 1 });

  assert.equal(res.status, 200);
  assert.equal(res.body.notes.length, 1);
  assert.equal(res.body.notes[0].text, 'Legacy follow-up text');

  await t.close();
});

test('duplicate submission id creates one lead and one thank-you email', async () => {
  const t = await startTestServer();

  const body = {
    name: 'Double Tap',
    email: 'doubletap@mail.example',
    message: 'One submission',
    team: 'sales',
    submission_id: 'double-tap-123',
  };
  const first = await t.request('/api/leads', { method: 'POST', body });
  const second = await t.request('/api/leads', { method: 'POST', body });

  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.id, first.body.id);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS count FROM leads').get().count, 1);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS count FROM outbox').get().count, 1);

  await t.close();
});
