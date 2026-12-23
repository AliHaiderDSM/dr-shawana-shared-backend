import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { googleMeet } from '../../lib/google-meet';

const fake = installFakeSupabase();
const app = createApp();

const MEET_URL = 'https://meet.google.com/abc-defg-hij';
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

describe('video consultations in the chat', () => {
  let admin: { id: string };
  let frontDesk: { id: string };
  let doctorUser: { id: string };
  let otherDoctorUser: { id: string };
  let doctorId: string;
  let otherDoctorId: string;
  let token: string;
  let conversationId: string;

  const staff = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const patient = (method: 'get' | 'post', path: string) =>
    request(app)
      [method](`/api/v1${path}`)
      .set({ Authorization: `Bearer ${token}` });
  const meetings = `/branch/chats/:id/meetings`;
  const doctorPath = (suffix = '') => `${meetings.replace(':id', conversationId)}${suffix}`;

  beforeAll(async () => {
    const branchId = (await createBranch({ code: 'LHV' })).id;
    admin = await createStaff(fake, { role: 'branch_admin', branchId });
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId });
    doctorUser = await createStaff(fake, { role: 'doctor', branchId });
    otherDoctorUser = await createStaff(fake, { role: 'doctor', branchId });
    doctorId = (
      await staff('post', '/branch/doctors', admin).send({
        staffId: doctorUser.id,
        displayName: 'Dr. Shawana',
      })
    ).body.data.id;
    otherDoctorId = (
      await staff('post', '/branch/doctors', admin).send({
        staffId: otherDoctorUser.id,
        displayName: 'Dr. Other',
      })
    ).body.data.id;
    const patientId = (
      await staff('post', '/branch/patients', frontDesk).send({
        name: 'Najla',
        phone: '923005550091',
        city: 'Lahore',
      })
    ).body.data.id;
    await staff('post', '/branch/appointments', frontDesk).send({
      patientId,
      doctorId,
      date: '2026-09-01',
      timeFrom: '10:00',
      timeTo: '10:30',
      mode: 'online',
      visitType: 'new',
    });
    const { code } = (await staff('post', `/branch/patients/${patientId}/app-access/code`, frontDesk)).body
      .data;
    token = (await request(app).post('/api/v1/patient/auth/login').send({ phone: '03005550091', code })).body
      .data.accessToken;
    await patient('post', `/patient/chats/${doctorId}/messages`).send({ body: 'Can we talk online?' });
    conversationId = (await staff('get', '/branch/chats', doctorUser)).body.data[0].id;
  });

  afterEach(() => jest.restoreAllMocks());

  it('answers that video meetings are not set up while Google is not connected', async () => {
    const res = await staff('post', doctorPath(), doctorUser).send({
      startsAt: inMinutes(60),
      durationMinutes: 30,
    });
    expect(res.status).toBe(422);
    expect(res.body.error.message).toMatch(/not set up/);
    const rows = (await AppDataSource.query(`SELECT count(*)::int AS count FROM chat_meetings`)) as {
      count: number;
    }[];
    expect(rows[0]?.count).toBe(0);
  });

  it('lets only the doctor of the chat schedule, with a valid time and length', async () => {
    const create = jest
      .spyOn(googleMeet, 'createSpace')
      .mockResolvedValue({ name: 'spaces/abc', meetingUri: MEET_URL });
    const body = { startsAt: inMinutes(60), durationMinutes: 30 };
    expect((await staff('post', doctorPath(), frontDesk).send(body)).status).toBe(403);
    expect((await staff('post', doctorPath(), otherDoctorUser).send(body)).status).toBe(404);
    expect(
      (await staff('post', doctorPath(), doctorUser).send({ ...body, startsAt: inMinutes(-60) })).status,
    ).toBe(400);
    expect(
      (await staff('post', doctorPath(), doctorUser).send({ ...body, durationMinutes: 20 })).status,
    ).toBe(400);
    expect(
      (await staff('post', doctorPath(), doctorUser).send({ ...body, startsAt: '2026-12-24 17:00' })).status,
    ).toBe(400);
    expect(create).not.toHaveBeenCalled();

    const res = await staff('post', doctorPath(), doctorUser).send(body);
    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledTimes(1);
    expect(res.body.data).toMatchObject({
      sender: 'doctor',
      kind: 'meeting',
      body: expect.stringMatching(/^Video consultation on /),
      meeting: { status: 'scheduled', startsAt: expect.any(String), endsAt: expect.any(String) },
    });
    const meeting = res.body.data.meeting;
    expect(new Date(meeting.endsAt).getTime() - new Date(meeting.startsAt).getTime()).toBe(30 * 60_000);
    expect(JSON.stringify(res.body)).not.toContain('meet.google.com');

    const thread = await patient('get', `/patient/chats/${doctorId}/messages`);
    const card = thread.body.data.items.find((m: { id: string }) => m.id === res.body.data.id);
    expect(card).toMatchObject({ kind: 'meeting', meeting: { id: meeting.id, status: 'scheduled' } });
    expect(JSON.stringify(thread.body)).not.toContain('meet.google.com');
  });

  it('gives the link only to this patient and doctor, inside the time window', async () => {
    jest.spyOn(googleMeet, 'createSpace').mockResolvedValue({ name: 'spaces/soon', meetingUri: MEET_URL });
    const soon = (
      await staff('post', doctorPath(), doctorUser).send({ startsAt: inMinutes(10), durationMinutes: 15 })
    ).body.data.meeting.id;
    const later = (
      await staff('post', doctorPath(), doctorUser).send({
        startsAt: inMinutes(2 * 24 * 60),
        durationMinutes: 30,
      })
    ).body.data.meeting.id;

    const joined = await patient('post', `/patient/chats/${doctorId}/meetings/${soon}/join`);
    expect(joined.status).toBe(200);
    expect(joined.body.data.url).toBe(MEET_URL);
    expect((await patient('post', `/patient/chats/${otherDoctorId}/meetings/${soon}/join`)).status).toBe(404);
    expect((await staff('post', doctorPath(`/${soon}/join`), doctorUser)).body.data.url).toBe(MEET_URL);
    expect((await staff('post', doctorPath(`/${soon}/join`), otherDoctorUser)).status).toBe(404);
    expect((await staff('post', doctorPath(`/${soon}/join`), frontDesk)).status).toBe(403);

    const early = await patient('post', `/patient/chats/${doctorId}/meetings/${later}/join`);
    expect(early.status).toBe(409);
    expect(early.body.error.details.joinOpensAt).toEqual(expect.any(String));

    const audit = (await AppDataSource.query(
      `SELECT after->>'side' AS side FROM audit_logs WHERE entity = 'chat_meeting' AND action = 'join' AND entity_id = $1`,
      [soon],
    )) as { side: string }[];
    expect(audit.map((a) => a.side).sort()).toEqual(['doctor', 'patient']);
  });

  it('moves a meeting to another time and cancels it for good', async () => {
    jest.spyOn(googleMeet, 'createSpace').mockResolvedValue({ name: 'spaces/move', meetingUri: MEET_URL });
    const end = jest.spyOn(googleMeet, 'endConference').mockResolvedValue();
    const first = (
      await staff('post', doctorPath(), doctorUser).send({
        startsAt: inMinutes(3 * 24 * 60),
        durationMinutes: 45,
      })
    ).body.data;
    const id = first.meeting.id;

    expect(
      (
        await staff('put', doctorPath(`/${id}`), otherDoctorUser).send({
          startsAt: inMinutes(5),
          durationMinutes: 30,
        })
      ).status,
    ).toBe(404);
    const moved = await staff('put', doctorPath(`/${id}`), doctorUser).send({
      startsAt: inMinutes(5),
      durationMinutes: 30,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.data).toMatchObject({
      kind: 'meeting',
      body: expect.stringMatching(/^Video consultation moved to /),
    });
    expect((await patient('post', `/patient/chats/${doctorId}/meetings/${id}/join`)).status).toBe(200);

    const cancelled = await staff('delete', doctorPath(`/${id}`), doctorUser);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data).toMatchObject({ meeting: { id, status: 'cancelled' } });
    expect(end).toHaveBeenCalledWith('spaces/move');

    expect((await patient('post', `/patient/chats/${doctorId}/meetings/${id}/join`)).status).toBe(409);
    expect((await staff('post', doctorPath(`/${id}/join`), doctorUser)).status).toBe(409);
    expect((await staff('delete', doctorPath(`/${id}`), doctorUser)).status).toBe(409);
    expect(
      (
        await staff('put', doctorPath(`/${id}`), doctorUser).send({
          startsAt: inMinutes(30),
          durationMinutes: 30,
        })
      ).status,
    ).toBe(409);

    const thread = await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser);
    const original = thread.body.data.items.find((m: { id: string }) => m.id === first.id);
    expect(original.meeting.status).toBe('cancelled');
    const actions = (await AppDataSource.query(
      `SELECT action FROM audit_logs WHERE entity = 'chat_meeting' AND entity_id = $1 ORDER BY created_at`,
      [id],
    )) as { action: string }[];
    expect(actions.map((a) => a.action)).toEqual(['create', 'update', 'join', 'cancel']);
  });

  it('lets the doctor join an online appointment today, and posts one card to the patient', async () => {
    const create = jest
      .spyOn(googleMeet, 'createSpace')
      .mockResolvedValue({ name: 'spaces/appt', meetingUri: MEET_URL });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const [row] = (await AppDataSource.query(
      `SELECT patient_id AS "patientId" FROM chat_conversations WHERE id = $1`,
      [conversationId],
    )) as { patientId: string }[];
    const book = async (mode: string, date: string, timeFrom: string, timeTo: string) =>
      (
        await staff('post', '/branch/appointments', frontDesk).send({
          patientId: row!.patientId,
          doctorId,
          date,
          timeFrom,
          timeTo,
          mode,
          visitType: 'followup',
        })
      ).body.data.id as string;
    const online = await book('online', today, '23:00', '23:45');
    const physical = await book('physical', today, '22:00', '22:30');
    const otherDay = await book('online', '2026-09-02', '10:00', '10:30');
    const join = (id: string, who: { id: string }) =>
      staff('post', `/branch/chats/appointments/${id}/join`, who);

    expect((await join(online, frontDesk)).status).toBe(403);
    expect((await join(online, otherDoctorUser)).status).toBe(404);
    expect((await join(physical, doctorUser)).status).toBe(409);
    expect((await join(otherDay, doctorUser)).status).toBe(409);
    expect(create).not.toHaveBeenCalled();

    const first = await join(online, doctorUser);
    expect(first.status).toBe(200);
    expect(first.body.data.url).toBe(MEET_URL);
    const again = await join(online, doctorUser);
    expect(again.body.data.url).toBe(MEET_URL);
    expect(create).toHaveBeenCalledTimes(1);

    const [meeting] = (await AppDataSource.query(
      `SELECT id, ends_at - starts_at AS length FROM chat_meetings WHERE appointment_id = $1`,
      [online],
    )) as { id: string; length: { minutes: number } }[];
    expect(meeting!.length.minutes).toBe(45);
    const thread = await patient('get', `/patient/chats/${doctorId}/messages`);
    const cards = thread.body.data.items.filter(
      (m: { meeting?: { id: string } }) => m.meeting?.id === meeting!.id,
    );
    expect(cards).toHaveLength(1);
    expect(cards[0].body).toMatch(/started the video consultation/);
    expect((await patient('post', `/patient/chats/${doctorId}/meetings/${meeting!.id}/join`)).status).toBe(
      200,
    );
  });

  it('creates one meeting for joins at the same moment and closes it when the appointment changes', async () => {
    const create = jest
      .spyOn(googleMeet, 'createSpace')
      .mockResolvedValue({ name: 'spaces/race', meetingUri: MEET_URL });
    const end = jest.spyOn(googleMeet, 'endConference').mockResolvedValue();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const [row] = (await AppDataSource.query(
      `SELECT patient_id AS "patientId" FROM chat_conversations WHERE id = $1`,
      [conversationId],
    )) as { patientId: string }[];
    const book = async (timeFrom: string, timeTo: string) =>
      (
        await staff('post', '/branch/appointments', frontDesk).send({
          patientId: row!.patientId,
          doctorId,
          date: today,
          timeFrom,
          timeTo,
          mode: 'online',
          visitType: 'followup',
        })
      ).body.data.id as string;
    const join = (id: string) => staff('post', `/branch/chats/appointments/${id}/join`, doctorUser);
    const meetingOf = async (appointmentId: string) =>
      (await AppDataSource.query(`SELECT id, status FROM chat_meetings WHERE appointment_id = $1`, [
        appointmentId,
      ])) as { id: string; status: string }[];

    const cancelled = await book('20:00', '20:30');
    const both = await Promise.all([join(cancelled), join(cancelled), join(cancelled)]);
    expect(both.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(create).toHaveBeenCalledTimes(1);
    const [meeting] = await meetingOf(cancelled);
    expect(await meetingOf(cancelled)).toHaveLength(1);

    expect(
      (await staff('post', `/branch/appointments/${cancelled}/status`, admin).send({ status: 'cancelled' }))
        .status,
    ).toBe(200);
    expect(end).toHaveBeenCalledWith('spaces/race');
    expect((await meetingOf(cancelled))[0]!.status).toBe('cancelled');
    expect((await patient('post', `/patient/chats/${doctorId}/meetings/${meeting!.id}/join`)).status).toBe(
      409,
    );
    expect((await join(cancelled)).status).toBe(409);

    const madePhysical = await book('19:00', '19:30');
    expect((await join(madePhysical)).status).toBe(200);
    expect(
      (await staff('patch', `/branch/appointments/${madePhysical}`, admin).send({ mode: 'physical' })).status,
    ).toBe(200);
    expect((await meetingOf(madePhysical))[0]!.status).toBe('cancelled');

    const deleted = await book('18:00', '18:30');
    expect((await join(deleted)).status).toBe(200);
    expect((await staff('delete', `/branch/appointments/${deleted}`, admin)).status).toBe(204);
    expect((await meetingOf(deleted))[0]!.status).toBe('cancelled');

    const closedAudit = (await AppDataSource.query(
      `SELECT count(*)::int AS count FROM audit_logs WHERE entity = 'chat_meeting' AND action = 'cancel'
         AND after->>'appointmentId' IN ($1, $2, $3)`,
      [cancelled, madePhysical, deleted],
    )) as { count: number }[];
    expect(closedAudit[0]!.count).toBe(3);
  });
});
