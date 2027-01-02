import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { AppDataSource } from '../../database/data-source';
import { realtime, realtimeTopic } from '../../lib/realtime';

const fake = installFakeSupabase();
const app = createApp();

describe('patient and doctor chat', () => {
  let admin: { id: string };
  let frontDesk: { id: string };
  let doctorUser: { id: string };
  let otherDoctorUser: { id: string };
  let doctorId: string;
  let otherDoctorId: string;
  let patientId: string;
  let token: string;
  let conversationId: string;

  const staff = (method: 'get' | 'post' | 'delete', path: string, who: { id: string }) =>
    request(app)[method](`/api/v1${path}`).set(bearer(who));
  const patient = (method: 'get' | 'post', path: string) =>
    request(app)
      [method](`/api/v1${path}`)
      .set({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const branchId = (await createBranch({ code: 'LHC' })).id;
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
    patientId = (
      await staff('post', '/branch/patients', frontDesk).send({
        name: 'Hina',
        phone: '923005550001',
        city: 'Lahore',
      })
    ).body.data.id;
    await staff('post', '/branch/appointments', frontDesk).send({
      patientId,
      doctorId,
      date: '2026-09-01',
      timeFrom: '10:00',
      timeTo: '10:30',
      mode: 'physical',
      visitType: 'new',
    });
    const { code } = (await staff('post', `/branch/patients/${patientId}/app-access/code`, frontDesk)).body
      .data;
    token = (await request(app).post('/api/v1/patient/auth/login').send({ phone: '03005550001', code })).body
      .data.accessToken;
  });

  it('lists only the doctors the patient has seen and refuses others', async () => {
    const doctors = await patient('get', '/patient/chats');
    expect(doctors.status).toBe(200);
    expect(doctors.body.data).toEqual([
      expect.objectContaining({ doctorId, name: 'Dr. Shawana', unread: 0, lastMessage: null }),
    ]);
    expect(
      (await patient('post', `/patient/chats/${otherDoctorId}/messages`).send({ body: 'Hi' })).status,
    ).toBe(404);
    expect((await patient('get', `/patient/chats/${otherDoctorId}/messages`)).status).toBe(404);
  });

  it('lets the patient write, send a photo and a voice note, but not a PDF', async () => {
    expect((await patient('post', `/patient/chats/${doctorId}/messages`).send({ body: '  ' })).status).toBe(
      400,
    );
    const text = await patient('post', `/patient/chats/${doctorId}/messages`).send({
      body: 'My hot flushes are better',
    });
    expect(text.status).toBe(201);
    expect(text.body.data).toMatchObject({
      sender: 'patient',
      body: 'My hot flushes are better',
      file: null,
    });
    const pdf = await patient('post', `/patient/chats/${doctorId}/messages`).attach(
      'file',
      Buffer.from('%PDF-1.4'),
      { filename: 'tsh.pdf', contentType: 'application/pdf' },
    );
    expect(pdf.status).toBe(400);
    const withFile = await patient('post', `/patient/chats/${doctorId}/messages`)
      .field('body', 'New report')
      .attach('file', Buffer.from('fakejpeg'), { filename: 'tsh.jpg', contentType: 'image/jpeg' });
    expect(withFile.status).toBe(201);
    expect(withFile.body.data.file).toEqual({
      name: 'tsh.jpg',
      type: 'image/jpeg',
      size: 8,
      durationMs: null,
    });
    const voice = await patient('post', `/patient/chats/${doctorId}/messages`).attach(
      'file',
      Buffer.from('fakeaudio'),
      { filename: 'voice.m4a', contentType: 'audio/mp4' },
    );
    expect(voice.status).toBe(201);
    expect(voice.body.data).toMatchObject({
      body: null,
      file: { name: 'voice.m4a', type: 'audio/mp4', size: 9 },
    });
    const voiceUrl = await patient('get', `/patient/chats/${doctorId}/messages/${voice.body.data.id}/file`);
    expect(voiceUrl.status).toBe(200);
    const files = await patient('get', `/patient/chats/${doctorId}/files`);
    expect(files.body.data).toEqual([
      expect.objectContaining({ id: withFile.body.data.id, sender: 'patient' }),
    ]);
    expect((await patient('get', `/patient/chats/${otherDoctorId}/files`)).status).toBe(404);
    const url = await patient('get', `/patient/chats/${doctorId}/messages/${withFile.body.data.id}/file`);
    expect(url.status).toBe(200);
  });

  it('shows the messages to that doctor only, and only a doctor can open them', async () => {
    for (const who of [admin, frontDesk]) {
      expect((await staff('get', '/branch/chats', who)).status).toBe(403);
    }
    expect((await staff('get', '/branch/chats', otherDoctorUser)).body.data).toEqual([]);
    expect((await staff('get', '/branch/badges', doctorUser)).body.data.patientMessages).toBe(3);

    const list = await staff('get', '/branch/chats', doctorUser);
    expect(list.body.data).toEqual([
      expect.objectContaining({
        patient: expect.objectContaining({ id: patientId }),
        unread: 3,
        lastMessage: 'Voice message',
        lastMessageMine: false,
      }),
    ]);
    conversationId = list.body.data[0].id;
    expect((await staff('get', `/branch/chats/${conversationId}/messages`, otherDoctorUser)).status).toBe(
      404,
    );

    const thread = await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser);
    expect(thread.body.data.items.map((m: { body: string }) => m.body)).toEqual([
      'My hot flushes are better',
      'New report',
      null,
    ]);
    expect((await staff('get', '/branch/badges', doctorUser)).body.data.patientMessages).toBe(0);
  });

  it('sends the doctor reply to the patient with a push notification', async () => {
    expect(
      (
        await patient('post', '/patient/push-token').send({
          token: 'ExponentPushToken[abc123]',
          platform: 'android',
        })
      ).status,
    ).toBe(204);
    const pushed = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    const pinged = jest.spyOn(realtime, 'publish');
    try {
      const reply = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
        body: 'Good. Continue the same dose.',
      });
      expect(reply.status).toBe(201);
      expect(reply.body.data).toMatchObject({ sender: 'doctor' });
      expect(pinged).toHaveBeenCalledWith('patient', patientId, 'message', { doctorId });
      const toDoctor = await patient('post', `/patient/chats/${doctorId}/messages`).send({
        body: 'Thank you',
      });
      expect(toDoctor.status).toBe(201);
      expect(pinged).toHaveBeenCalledWith('doctor', doctorId, 'message', { conversationId });
      const patientChannel = await patient('get', '/patient/chats/realtime');
      expect(patientChannel.status).toBe(200);
      if (patientChannel.body.data) {
        expect(patientChannel.body.data.topic).toBe(realtimeTopic('patient', patientId));
        expect(JSON.stringify(patientChannel.body.data)).not.toContain(patientId);
      }
      const doctorChannel = await staff('get', '/branch/chats/realtime', doctorUser);
      expect(doctorChannel.status).toBe(200);
      if (doctorChannel.body.data) {
        expect(doctorChannel.body.data.topic).toBe(realtimeTopic('doctor', doctorId));
      }
      expect((await staff('get', '/branch/chats/realtime', admin)).status).toBe(403);
      expect(pushed).toHaveBeenCalledTimes(1);
      const [url, init] = pushed.mock.calls[0]!;
      expect(String(url)).toContain('exp.host');
      expect(String(init?.body)).toContain('ExponentPushToken[abc123]');
      expect(String(init?.body)).not.toContain('Continue the same dose');
      expect(JSON.parse(String(init?.body))[0]).toMatchObject({
        title: 'Dr. Shawana',
        priority: 'high',
        channelId: 'messages',
        data: { type: 'chat', doctorId },
      });
    } finally {
      pushed.mockRestore();
      pinged.mockRestore();
    }
    expect(
      (await staff('post', `/branch/chats/${conversationId}/messages`, otherDoctorUser).send({ body: 'x' }))
        .status,
    ).toBe(404);

    expect((await patient('get', '/patient/chats')).body.data[0]).toMatchObject({ unread: 1 });
    expect((await patient('get', '/patient/chats/unread')).body.data).toEqual({ unread: 1 });
    const seen = await patient('get', `/patient/chats/${doctorId}/messages`);
    expect(seen.body.data.items.find((m: { sender: string }) => m.sender === 'doctor')).toMatchObject({
      sender: 'doctor',
      body: 'Good. Continue the same dose.',
    });
    expect((await patient('get', '/patient/chats/unread')).body.data).toEqual({ unread: 0 });
  });

  it('lets the doctor send a voice note that the patient can play', async () => {
    await AppDataSource.query(
      `INSERT INTO patient_push_tokens (patient_id, token, platform) VALUES ($1, 'ExponentPushToken[old]', 'android')`,
      [patientId],
    );
    const pushed = jest.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
      const sent = JSON.parse(String(init?.body)) as { to: string; body: string }[];
      return new Response(
        JSON.stringify({
          data: sent.map((m) =>
            m.to === 'ExponentPushToken[old]'
              ? { status: 'error', details: { error: 'DeviceNotRegistered' } }
              : { status: 'ok', id: 'x' },
          ),
        }),
        { status: 200 },
      );
    });
    try {
      const voice = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser)
        .attach('file', Buffer.from('fakeopus'), { filename: 'voice.webm', contentType: 'audio/webm' })
        .field('durationMs', '7300');
      expect(voice.status).toBe(201);
      expect(voice.body.data).toMatchObject({
        sender: 'doctor',
        file: { name: 'voice.webm', type: 'audio/webm', size: 8, durationMs: 7300 },
      });
      const played = await patient('get', `/patient/chats/${doctorId}/messages/${voice.body.data.id}/file`);
      expect(played.status).toBe(200);
      expect((await patient('get', '/patient/chats')).body.data[0]).toMatchObject({
        lastMessage: 'Voice message',
      });
      expect(String(pushed.mock.calls[0]?.[1]?.body)).toContain('Sent you a voice message.');
      const left = (await AppDataSource.query(
        `SELECT token FROM patient_push_tokens WHERE patient_id = $1 ORDER BY token`,
        [patientId],
      )) as { token: string }[];
      expect(left.map((r) => r.token)).toEqual(['ExponentPushToken[abc123]']);
    } finally {
      pushed.mockRestore();
    }
  });

  it('keeps the quoted message when either side replies', async () => {
    const pushed = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    try {
      const thread = (await patient('get', `/patient/chats/${doctorId}/messages`)).body.data.items as {
        id: string;
        sender: string;
        body: string | null;
      }[];
      const fromDoctor = thread.find((m) => m.sender === 'doctor' && m.body)!;
      const reply = await patient('post', `/patient/chats/${doctorId}/messages`).send({
        body: 'Yes, twice a day?',
        replyToId: fromDoctor.id,
      });
      expect(reply.status).toBe(201);
      expect(reply.body.data.replyTo).toMatchObject({
        id: fromDoctor.id,
        sender: 'doctor',
        body: fromDoctor.body,
      });
      const back = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
        body: 'Yes',
        replyToId: reply.body.data.id,
      });
      expect(back.body.data.replyTo).toMatchObject({ sender: 'patient', body: 'Yes, twice a day?' });
      const seen = (await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser)).body.data
        .items;
      expect(seen.at(-1)).toMatchObject({ body: 'Yes', replyTo: { id: reply.body.data.id } });
      const elsewhere = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
        body: 'x',
        replyToId: '00000000-0000-4000-8000-000000000000',
      });
      expect(elsewhere.status).toBe(400);
    } finally {
      pushed.mockRestore();
    }
  });

  it('does not let anyone delete a chat', async () => {
    const before = (await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser)).body.data
      .items.length;
    expect(before).toBeGreaterThan(0);
    for (const who of [doctorUser, admin, frontDesk])
      expect((await staff('delete', `/branch/chats/${conversationId}`, who)).status).toBe(404);
    expect(
      (await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser)).body.data.items,
    ).toHaveLength(before);
  });

  it('lets the doctor delete only their own messages, for the patient too', async () => {
    const remove = (messageId: string, who = doctorUser) =>
      staff('delete', `/branch/chats/${conversationId}/messages/${messageId}`, who);
    const fromPatient = await patient('post', `/patient/chats/${doctorId}/messages`).send({
      body: 'Patient words',
    });
    const quoted = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
      body: 'Take 2 tablets',
    });
    const reply = await patient('post', `/patient/chats/${doctorId}/messages`).send({
      body: 'Okay',
      replyToId: quoted.body.data.id,
    });
    const wrong = await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
      body: 'Wrong patient note',
    });
    const id = wrong.body.data.id as string;

    expect((await remove(fromPatient.body.data.id)).status).toBe(403);
    expect((await remove(id, admin)).status).toBe(403);
    expect((await remove(id, otherDoctorUser)).status).toBe(404);
    expect((await remove('00000000-0000-4000-8000-000000000000')).status).toBe(404);

    const deleted = await remove(id);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data).toMatchObject({ id, deleted: true, body: null, file: null });
    expect((await remove(id)).body.data).toMatchObject({ id, deleted: true });

    const patientSees = (await patient('get', `/patient/chats/${doctorId}/messages`)).body.data.items;
    expect(patientSees.find((m: { id: string }) => m.id === id)).toMatchObject({ deleted: true, body: null });
    expect(JSON.stringify(patientSees)).not.toContain('Wrong patient note');
    const list = (await patient('get', '/patient/chats')).body.data[0];
    expect(list.lastMessage).toBe('This message was deleted');
    expect(list.lastMessageMine).toBe(false);
    const doctorList = (await staff('get', '/branch/chats', doctorUser)).body.data.find(
      (c: { id: string }) => c.id === conversationId,
    );
    expect(doctorList).toMatchObject({ lastMessage: 'This message was deleted', lastMessageMine: true });
    const home = (await staff('get', '/doctor/home', doctorUser)).body.data.chats.find(
      (c: { conversationId: string }) => c.conversationId === conversationId,
    );
    expect(home.lastMessageMine).toBe(true);

    expect((await remove(quoted.body.data.id)).status).toBe(200);
    const thread = (await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser)).body.data
      .items;
    expect(thread.find((m: { id: string }) => m.id === reply.body.data.id).replyTo).toMatchObject({
      deleted: true,
      body: null,
    });
    expect(thread.find((m: { id: string }) => m.id === fromPatient.body.data.id)).toMatchObject({
      deleted: false,
      body: 'Patient words',
    });
    expect(
      (
        await staff('post', `/branch/chats/${conversationId}/messages`, doctorUser).send({
          body: 'x',
          replyToId: id,
        })
      ).status,
    ).toBe(400);
    const [audit] = (await AppDataSource.query(
      `SELECT before FROM audit_logs WHERE entity = 'chat_message' AND entity_id = $1`,
      [id],
    )) as { before: { body: string } }[];
    expect(audit!.before.body).toBe('Wrong patient note');
  });

  it('lets the doctor pin, archive and mark a chat unread like WhatsApp', async () => {
    const organize = (body: object, who = doctorUser, id = conversationId) =>
      request(app).patch(`/api/v1/branch/chats/${id}`).set(bearer(who)).send(body);
    const mine = async () =>
      (await staff('get', '/branch/chats', doctorUser)).body.data.find(
        (c: { id: string }) => c.id === conversationId,
      );
    const homeUnread = async () =>
      (await staff('get', '/doctor/home', doctorUser)).body.data.counts.unread as number;

    expect((await organize({ pinned: true }, frontDesk)).status).toBe(403);
    expect((await organize({ pinned: true }, otherDoctorUser)).status).toBe(404);
    expect((await organize({})).status).toBe(400);

    await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser);
    expect(await mine()).toMatchObject({ unread: 0, markedUnread: false, pinned: false, archived: false });
    expect((await organize({ unread: true })).status).toBe(204);
    expect(await mine()).toMatchObject({ unread: 0, markedUnread: true });
    expect(await homeUnread()).toBe(1);
    await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser);
    expect((await mine()).markedUnread).toBe(false);

    expect((await organize({ pinned: true })).status).toBe(204);
    expect((await mine()).pinned).toBe(true);
    expect((await organize({ archived: true })).status).toBe(204);
    expect(await mine()).toMatchObject({ archived: true, pinned: false });

    await patient('post', `/patient/chats/${doctorId}/messages`).send({ body: 'Still archived?' });
    expect(await mine()).toMatchObject({ archived: true, unread: 1 });
    expect(await homeUnread()).toBe(0);
    const home = (await staff('get', '/doctor/home', doctorUser)).body.data;
    expect(JSON.stringify(home.chats)).not.toContain(conversationId);
    const listed = (await staff('get', '/doctor/patients', doctorUser)).body.data.find(
      (p: { id: string }) => p.id === patientId,
    );
    expect(listed).toMatchObject({ archived: true, pinnedAt: null, unread: 1 });

    expect((await organize({ unread: false })).status).toBe(204);
    expect((await mine()).unread).toBe(0);
    expect((await organize({ archived: false })).status).toBe(204);
    expect((await mine()).archived).toBe(false);

    const others: string[] = [];
    for (const n of [1, 2, 3]) {
      const otherPatient = (
        await staff('post', '/branch/patients', frontDesk).send({
          name: `Pin ${n}`,
          phone: `92300555010${n}`,
          city: 'Lahore',
        })
      ).body.data.id as string;
      const [row] = (await AppDataSource.query(
        `INSERT INTO chat_conversations (patient_id, doctor_id, last_message_at, last_message_preview)
         VALUES ($1, $2, now(), 'Hi') RETURNING id`,
        [otherPatient, doctorId],
      )) as { id: string }[];
      others.push(row!.id);
    }
    expect((await organize({ pinned: true })).status).toBe(204);
    expect((await organize({ pinned: true }, doctorUser, others[0])).status).toBe(204);
    expect((await organize({ pinned: true }, doctorUser, others[1])).status).toBe(204);
    const fourth = await organize({ pinned: true }, doctorUser, others[2]);
    expect(fourth.status).toBe(409);
    expect(fourth.body.error.message).toMatch(/up to 3/);
    const list = (await staff('get', '/branch/chats', doctorUser)).body.data as {
      id: string;
      pinned: boolean;
    }[];
    expect(list.slice(0, 3).every((c) => c.pinned)).toBe(true);
    expect(list[0]!.id).toBe(others[1]);

    expect((await organize({ pinned: false })).status).toBe(204);
    expect((await organize({ pinned: true }, doctorUser, others[2])).status).toBe(204);
  });

  it('forgets the push token when the patient logs out', async () => {
    expect((await patient('post', '/patient/auth/logout')).status).toBe(204);
    const rows = (await AppDataSource.query(`SELECT 1 FROM patient_push_tokens WHERE patient_id = $1`, [
      patientId,
    ])) as unknown[];
    expect(rows).toHaveLength(0);
    expect((await patient('get', '/patient/chats')).status).toBe(401);
  });

  it('lets only the Super Admin read every patient chat without marking it read', async () => {
    const owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    for (const who of [admin, doctorUser]) {
      expect((await staff('get', '/admin/chats', who)).status).toBe(403);
      expect((await staff('get', `/admin/chats/${conversationId}/messages`, who)).status).toBe(403);
    }

    const [counted] = (await AppDataSource.query(
      `SELECT COUNT(*)::int AS total FROM chat_conversations WHERE last_message_at IS NOT NULL`,
    )) as { total: number }[];
    const total = counted!.total;
    const overview = await staff('get', '/admin/chats/overview', owner);
    expect(overview.status).toBe(200);
    expect(overview.body.data.conversations).toBe(total);
    expect(overview.body.data.doctors).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: doctorId, name: 'Dr. Shawana' })]),
    );

    const list = await staff('get', '/admin/chats', owner);
    expect(list.status).toBe(200);
    expect(list.body.meta).toMatchObject({ page: 1, total });
    const hina = (await staff('get', '/admin/chats?search=hina', owner)).body.data;
    expect(hina).toEqual([
      expect.objectContaining({
        id: conversationId,
        patient: expect.objectContaining({ id: patientId, name: 'Hina' }),
        doctor: expect.objectContaining({ id: doctorId, name: 'Dr. Shawana' }),
      }),
    ]);
    expect(hina[0].messageCount).toBeGreaterThan(0);
    const byDoctor = (await staff('get', `/admin/chats?doctorId=${doctorId}`, owner)).body.data as {
      doctor: { id: string };
    }[];
    expect(byDoctor.length).toBeGreaterThan(0);
    expect(byDoctor.every((c) => c.doctor.id === doctorId)).toBe(true);
    expect((await staff('get', '/admin/chats?search=nobody', owner)).body.data).toHaveLength(0);
    expect((await staff('get', '/admin/chats?pageSize=1', owner)).body.data).toHaveLength(1);
    const awaiting = await staff('get', '/admin/chats?status=awaiting_reply', owner);
    expect(awaiting.body.data).toHaveLength(overview.body.data.awaitingReply);
    expect((await staff('get', '/admin/chats?status=other', owner)).status).toBe(400);

    await AppDataSource.query(`UPDATE chat_conversations SET doctor_unread = 2 WHERE id = $1`, [
      conversationId,
    ]);

    const thread = await staff('get', `/admin/chats/${conversationId}/messages`, owner);
    expect(thread.status).toBe(200);
    expect(thread.body.data.items.length).toBeGreaterThan(0);
    const unreadAfter = (
      (await AppDataSource.query(`SELECT doctor_unread AS n FROM chat_conversations WHERE id = $1`, [
        conversationId,
      ])) as { n: number }[]
    )[0]!.n;
    expect(unreadAfter).toBe(2);
    const audit = (await AppDataSource.query(
      `SELECT actor_id AS "actorId" FROM audit_logs WHERE action = 'view' AND entity = 'chat_conversation' AND entity_id = $1`,
      [conversationId],
    )) as { actorId: string }[];
    expect(audit).toEqual([{ actorId: owner.id }]);

    const withFile = (thread.body.data.items as { id: string; file: { type: string } | null }[]).find(
      (m) => m.file?.type === 'image/jpeg',
    );
    expect(withFile).toBeDefined();
    expect(
      (await staff('get', `/admin/chats/${conversationId}/messages/${withFile!.id}/file`, owner)).status,
    ).toBe(200);
    expect(
      (await staff('get', '/admin/chats/00000000-0000-4000-8000-000000000000/messages', owner)).status,
    ).toBe(404);
  });

  it('lets the Super Admin reply as the doctor and filter chats by appointment tag', async () => {
    const owner = await createStaff(fake, { role: 'super_admin', branchId: null });
    expect(
      (await staff('post', `/admin/chats/${conversationId}/messages`, doctorUser).send({ body: 'Hi' }))
        .status,
    ).toBe(403);
    const reply = await staff('post', `/admin/chats/${conversationId}/messages`, owner).send({
      body: 'Please book a follow up',
    });
    expect(reply.status).toBe(201);
    expect(reply.body.data).toMatchObject({
      sender: 'doctor',
      body: 'Please book a follow up',
      fromAdmin: true,
      mine: true,
    });

    const { code } = (await staff('post', `/branch/patients/${patientId}/app-access/code`, frontDesk)).body
      .data;
    token = (await request(app).post('/api/v1/patient/auth/login').send({ phone: '03005550001', code })).body
      .data.accessToken;
    const forPatient = (await patient('get', `/patient/chats/${doctorId}/messages`)).body.data
      .items as Record<string, unknown>[];
    const seen = forPatient.find((m) => m.id === reply.body.data.id)!;
    expect(seen).toMatchObject({ sender: 'doctor', body: 'Please book a follow up' });
    expect(seen).not.toHaveProperty('fromAdmin');
    expect(seen).not.toHaveProperty('mine');

    const forDoctor = (await staff('get', `/branch/chats/${conversationId}/messages`, doctorUser)).body.data
      .items as { id: string; fromAdmin: boolean }[];
    expect(forDoctor.find((m) => m.id === reply.body.data.id)?.fromAdmin).toBe(true);
    expect(forDoctor.find((m) => m.id !== reply.body.data.id && !m.fromAdmin)).toBeDefined();

    const forAdmin = (await staff('get', `/admin/chats/${conversationId}/messages`, owner)).body.data
      .items as { id: string; mine: boolean }[];
    expect(forAdmin.find((m) => m.id === reply.body.data.id)?.mine).toBe(true);
    expect(forAdmin.filter((m) => m.mine)).toHaveLength(1);
    const otherOwner = await createStaff(fake, { role: 'super_admin', branchId: null });
    const forOther = (await staff('get', `/admin/chats/${conversationId}/messages`, otherOwner)).body.data
      .items as { id: string; mine: boolean; fromAdmin: boolean }[];
    expect(forOther.find((m) => m.id === reply.body.data.id)).toMatchObject({ mine: false, fromAdmin: true });

    const [branch] = (await AppDataSource.query(`SELECT branch_id AS id FROM doctors WHERE id = $1`, [
      doctorId,
    ])) as { id: string }[];
    const [tag] = (await AppDataSource.query(
      `INSERT INTO appointment_tags (branch_id, name, name_key, color) VALUES ($1, 'VIP Care', 'vip care', '#7c3aed')
       RETURNING id`,
      [branch!.id],
    )) as { id: string }[];
    await AppDataSource.query(`INSERT INTO appointment_tag_links (tag_id, patient_id) VALUES ($1, $2)`, [
      tag!.id,
      patientId,
    ]);
    const overview = await staff('get', '/admin/chats/overview', owner);
    expect(overview.body.data.tags).toEqual([
      { key: 'vip care', name: 'VIP Care', color: '#7c3aed', conversations: 1 },
    ]);
    const tagged = await staff('get', '/admin/chats?tag=VIP%20care', owner);
    expect(tagged.body.data.map((c: { id: string }) => c.id)).toEqual([conversationId]);
    expect((await staff('get', '/admin/chats?tag=nothing', owner)).body.data).toHaveLength(0);

    const byDoctor = `doctorId=${doctorId}`;
    expect((await staff('get', `/admin/chats/overview?${byDoctor}`, owner)).body.data.tags).toEqual([]);
    expect((await staff('get', `/admin/chats?tag=VIP%20care&${byDoctor}`, owner)).body.data).toHaveLength(0);
    await AppDataSource.query(
      `UPDATE appointment_tags SET created_by = (SELECT staff_id FROM doctors WHERE id = $2) WHERE id = $1`,
      [tag!.id, doctorId],
    );
    expect((await staff('get', `/admin/chats/overview?${byDoctor}`, owner)).body.data.tags).toEqual([
      { key: 'vip care', name: 'VIP Care', color: '#7c3aed', conversations: 1 },
    ]);
    const doctorTagged = await staff('get', `/admin/chats?tag=VIP%20care&${byDoctor}`, owner);
    expect(doctorTagged.body.data.map((c: { id: string }) => c.id)).toEqual([conversationId]);
  });
});

describe('chat push to a signed-out doctor account', () => {
  it('sends no patient push to a doctor whose account is inactive or deleted', async () => {
    const branchId = (await createBranch({ code: 'PSH' })).id;
    const admin = await createStaff(fake, { role: 'branch_admin', branchId });
    const frontDesk = await createStaff(fake, { role: 'front_desk', branchId });
    const doctorUser = await createStaff(fake, { role: 'doctor', branchId });
    const staff = (method: 'get' | 'post', path: string, who: { id: string }) =>
      request(app)[method](`/api/v1${path}`).set(bearer(who));
    const doctorId = (
      await staff('post', '/branch/doctors', admin).send({ staffId: doctorUser.id, displayName: 'Dr. Push' })
    ).body.data.id;
    const patientId = (
      await staff('post', '/branch/patients', frontDesk).send({
        name: 'Sana',
        phone: '923005550077',
        city: 'Lahore',
      })
    ).body.data.id;
    await staff('post', '/branch/appointments', frontDesk).send({
      patientId,
      doctorId,
      date: '2026-09-02',
      timeFrom: '11:00',
      timeTo: '11:30',
      mode: 'physical',
      visitType: 'new',
    });
    const { code } = (await staff('post', `/branch/patients/${patientId}/app-access/code`, frontDesk)).body
      .data;
    const token = (await request(app).post('/api/v1/patient/auth/login').send({ phone: '03005550077', code }))
      .body.data.accessToken;
    await AppDataSource.query(
      `INSERT INTO staff_push_tokens (staff_id, token, platform) VALUES ($1, 'ExponentPushToken[doctor-push]', 'android')`,
      [doctorUser.id],
    );
    const pushed = jest
      .spyOn(global, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }));
    const send = (body: string) =>
      request(app)
        .post(`/api/v1/patient/chats/${doctorId}/messages`)
        .set({ Authorization: `Bearer ${token}` })
        .send({ body });
    const pushedToDoctor = () =>
      pushed.mock.calls.filter(([, init]) => String(init?.body).includes('ExponentPushToken[doctor-push]'))
        .length;
    const pinged = jest.spyOn(realtime, 'publish');
    try {
      expect((await send('Salam doctor')).status).toBe(201);
      await new Promise((resolve) => setImmediate(resolve));
      expect(pinged).toHaveBeenCalledWith('doctor', doctorId, 'message', expect.any(Object));
      expect(pinged.mock.calls.some(([audience]) => audience === 'staff')).toBe(false);
      expect(pushedToDoctor()).toBe(1);

      await AppDataSource.query(`UPDATE staff_profiles SET status = 'inactive' WHERE id = $1`, [
        doctorUser.id,
      ]);
      expect((await send('Are you there?')).status).toBe(201);
      expect(pushedToDoctor()).toBe(1);

      await AppDataSource.query(
        `UPDATE staff_profiles SET status = 'active', deleted_at = now() WHERE id = $1`,
        [doctorUser.id],
      );
      expect((await send('Hello?')).status).toBe(201);
      expect(pushedToDoctor()).toBe(1);

      await AppDataSource.query(`UPDATE staff_profiles SET deleted_at = NULL WHERE id = $1`, [doctorUser.id]);
      expect((await send('Thank you')).status).toBe(201);
      expect(pushedToDoctor()).toBe(2);

      const kept = (await AppDataSource.query(`SELECT token FROM staff_push_tokens WHERE staff_id = $1`, [
        doctorUser.id,
      ])) as { token: string }[];
      expect(kept.map((r) => r.token)).toEqual(['ExponentPushToken[doctor-push]']);
    } finally {
      pushed.mockRestore();
      pinged.mockRestore();
    }
  });
});
