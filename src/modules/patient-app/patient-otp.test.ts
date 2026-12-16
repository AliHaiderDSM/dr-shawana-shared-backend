import request from 'supertest';
import { bearer, createBranch, createStaff } from '../../../tests/helpers/fixtures';
import { installFakeSupabase } from '../../../tests/helpers/supabase-fake';
import { createApp } from '../../app';
import { env } from '../../config/env';
import { AppDataSource } from '../../database/data-source';

const fake = installFakeSupabase();
const app = createApp();

describe('patient login codes on WhatsApp', () => {
  const saved = { id: env.WHATSAPP_PHONE_NUMBER_ID, token: env.WHATSAPP_ACCESS_TOKEN };
  const sent: { url: string; to: string; code: string; template: string }[] = [];
  let accept = true;
  let frontDesk: { id: string };
  let patientId: string;

  const post = (path: string, body: object) => request(app).post(`/api/v1/patient/auth/${path}`).send(body);
  const ask = (phone = '03005556677') => post('otp', { phone });
  const login = (code: string) => post('login', { phone: '03005556677', code });
  const access = (action: string) =>
    request(app).post(`/api/v1/branch/patients/${patientId}/app-access/${action}`).set(bearer(frontDesk));
  const age = (minutes: number) =>
    AppDataSource.query(
      `UPDATE patient_activation_codes SET created_at = created_at - make_interval(mins => $2) WHERE patient_id = $1`,
      [patientId, minutes],
    );

  beforeAll(async () => {
    Object.assign(env, { WHATSAPP_PHONE_NUMBER_ID: '123', WHATSAPP_ACCESS_TOKEN: 'token' });
    const original = global.fetch;
    jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (!url.startsWith('https://graph.facebook.com/')) return original(input, init);
      const body = JSON.parse(String(init?.body));
      if (!accept) return new Response(JSON.stringify({ error: { code: 131000 } }), { status: 500 });
      sent.push({
        url,
        to: body.to,
        code: body.template.components[0].parameters[0].text,
        template: body.template.name,
      });
      return new Response(JSON.stringify({ messages: [{ id: 'wamid' }] }), { status: 200 });
    });
    const branchId = (await createBranch({ code: 'LHO' })).id;
    frontDesk = await createStaff(fake, { role: 'front_desk', branchId });
    patientId = (
      await request(app)
        .post('/api/v1/branch/patients')
        .set(bearer(frontDesk))
        .send({ name: 'Hina', phone: '923005556677', city: 'Lahore' })
    ).body.data.id;
  });

  afterAll(() => {
    jest.restoreAllMocks();
    Object.assign(env, { WHATSAPP_PHONE_NUMBER_ID: saved.id, WHATSAPP_ACCESS_TOKEN: saved.token });
  });

  it('says when the number is not registered and sends nothing', async () => {
    const res = await ask('03119998877');
    expect(res.status).toBe(404);
    expect(res.body.error.message).toContain('not registered');
    expect(sent).toHaveLength(0);
  });

  it('sends the code to the saved number and logs in with it once', async () => {
    const res = await ask('0300 5556677');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({ phoneEnding: '6677', expiresInSeconds: 300, resendInSeconds: 60 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: '923005556677', template: 'login_otp' });
    expect(sent[0]!.url).toContain('/123/messages');
    const { code } = sent[0]!;
    expect((await login(code === '000000' ? '111111' : '000000')).status).toBe(401);
    const ok = await login(code);
    expect(ok.status).toBe(200);
    expect(ok.body.data.accessToken).toEqual(expect.any(String));
    expect((await login(code)).status).toBe(401);
  });

  it('waits a minute between codes and stops after five in an hour', async () => {
    expect((await ask()).status).toBe(429);
    for (let i = 0; i < 4; i += 1) {
      await age(2);
      expect((await ask()).status).toBe(200);
    }
    await age(2);
    const blocked = await ask();
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.message).toContain('an hour');
    await age(60);
  });

  it('keeps the clinic code working beside a WhatsApp code and ends old codes', async () => {
    const clinic = (await access('code')).body.data.code as string;
    expect((await ask()).status).toBe(200);
    const first = sent.at(-1)!.code;
    expect((await login(clinic)).status).toBe(200);
    await AppDataSource.query(
      `UPDATE patient_activation_codes SET expires_at = now() - interval '1 second' WHERE patient_id = $1`,
      [patientId],
    );
    expect((await login(first)).status).toBe(401);
    await age(60);
  });

  it('can be asked again at once when WhatsApp refuses the message', async () => {
    accept = false;
    expect((await ask()).status).toBe(422);
    accept = true;
    expect((await ask()).status).toBe(200);
    await age(60);
  });

  it('sends nothing when the clinic turned the app access off', async () => {
    const pending = sent.at(-1)!.code;
    await access('disable');
    const before = sent.length;
    expect((await ask()).status).toBe(403);
    expect(sent).toHaveLength(before);
    expect((await login(pending)).status).toBe(401);
    const clinic = (await access('code')).body.data.code as string;
    expect((await login(clinic)).status).toBe(200);
  });

  it('still allows clinic codes when WhatsApp is not set up', async () => {
    Object.assign(env, { WHATSAPP_ACCESS_TOKEN: undefined });
    expect((await ask()).status).toBe(422);
    const clinic = (await access('code')).body.data.code as string;
    expect((await login(clinic)).status).toBe(200);
  });
});
