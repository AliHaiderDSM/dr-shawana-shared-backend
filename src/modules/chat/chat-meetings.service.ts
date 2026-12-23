import { type EntityManager } from 'typeorm';
import { AppDataSource } from '../../database/data-source';
import { withTransaction } from '../../database/transaction';
import { region } from '../../config/region';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { googleMeet } from '../../lib/google-meet';
import { realtime } from '../../lib/realtime';
import { auditService } from '../audit/audit.service';
import {
  conversationFor,
  doctorConversation,
  doctorOf,
  MEETING_CLOSES_AFTER_MS,
  meetingWindow,
  notifyPatient,
  patientHasDoctor,
  send,
} from './chat.service';

export const MEETING_DURATIONS = [15, 30, 45, 60] as const;
const LATEST_START_DAYS = 180;
const START_GRACE_MS = 5 * 60_000;

export interface MeetingTimeInput {
  startsAt: string;
  durationMinutes: number;
}

interface MeetingRow {
  id: string;
  conversationId: string;
  startsAt: Date;
  endsAt: Date;
  status: 'scheduled' | 'cancelled';
  spaceName: string;
  meetingUri: string;
}

const MEETING_SELECT = `SELECT id, conversation_id AS "conversationId", starts_at AS "startsAt", ends_at AS "endsAt",
  status, space_name AS "spaceName", meeting_uri AS "meetingUri" FROM chat_meetings`;

const clinicTime = new Intl.DateTimeFormat(region.locale, {
  timeZone: region.timeZone,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
  timeZoneName: 'short',
});

const when = (date: Date) => clinicTime.format(date);

function times(input: MeetingTimeInput) {
  const startsAt = new Date(input.startsAt);
  const now = Date.now();
  if (startsAt.getTime() < now - START_GRACE_MS)
    throw AppError.badRequest('Choose a time that has not passed yet');
  if (startsAt.getTime() > now + LATEST_START_DAYS * 86_400_000)
    throw AppError.badRequest(`Choose a time within the next ${LATEST_START_DAYS} days`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + input.durationMinutes * 60_000) };
}

async function meetingIn(conversationId: string, meetingId: string) {
  const [row] = (await AppDataSource.query(`${MEETING_SELECT} WHERE id = $1 AND conversation_id = $2`, [
    meetingId,
    conversationId,
  ])) as MeetingRow[];
  if (!row) throw AppError.notFound('Meeting');
  return row;
}

function assertOpenForChanges(meeting: MeetingRow) {
  if (meeting.status === 'cancelled') throw AppError.conflict('This video consultation was cancelled');
  if (meetingWindow(meeting.startsAt, meeting.endsAt).closesAt.getTime() < Date.now())
    throw AppError.conflict('This video consultation has already ended');
}

function joinable(meeting: MeetingRow) {
  assertOpenForChanges(meeting);
  const { opensAt, closesAt } = meetingWindow(meeting.startsAt, meeting.endsAt);
  if (opensAt.getTime() > Date.now())
    throw AppError.conflict(`You can join from ${when(opensAt)}, 15 minutes before the start.`, {
      joinOpensAt: opensAt.toISOString(),
    });
  return {
    url: meeting.meetingUri,
    startsAt: meeting.startsAt.toISOString(),
    endsAt: meeting.endsAt.toISOString(),
    joinClosesAt: closesAt.toISOString(),
  };
}

async function branchOf(doctorId: string) {
  const [row] = (await AppDataSource.query(`SELECT branch_id AS "branchId" FROM doctors WHERE id = $1`, [
    doctorId,
  ])) as { branchId: string }[];
  return row?.branchId ?? null;
}

async function announce(
  conversation: { id: string; patientId: string; doctorId: string },
  staffId: string,
  meetingId: string,
  text: string,
) {
  const message = await send(
    conversation.id,
    'doctor',
    staffId,
    text,
    undefined,
    null,
    null,
    null,
    'meeting',
    meetingId,
  );
  await realtime.publish('patient', conversation.patientId, 'message', { doctorId: conversation.doctorId });
  await notifyPatient(conversation.patientId, conversation.doctorId, text);
  return message;
}

const SHORTEST_APPOINTMENT_MINUTES = 30;

interface AppointmentRow {
  id: string;
  patientId: string;
  doctorId: string;
  branchId: string;
  mode: string;
  status: string;
  isToday: boolean;
  minutes: number;
}

async function onlineAppointment(doctorId: string, appointmentId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT a.id, a.patient_id AS "patientId", a.doctor_id AS "doctorId", a.branch_id AS "branchId", a.mode,
            a.status, a.date = (now() AT TIME ZONE $3)::date AS "isToday",
            GREATEST(EXTRACT(EPOCH FROM (a.time_to - a.time_from)) / 60, 0)::int AS minutes
       FROM appointments a
      WHERE a.id = $1 AND a.doctor_id = $2 AND a.deleted_at IS NULL`,
    [appointmentId, doctorId, region.timeZone],
  )) as AppointmentRow[];
  if (!row) throw AppError.notFound('Appointment');
  if (row.mode !== 'online') throw AppError.conflict('Only an online appointment has a video meeting');
  if (row.status === 'cancelled') throw AppError.conflict('This appointment was cancelled');
  if (!row.isToday) throw AppError.conflict('You can join the video meeting on the day of the appointment');
  return row;
}

async function liveAppointmentMeeting(em: EntityManager, appointmentId: string, conversationId: string) {
  const rows = (await em.query(
    `${MEETING_SELECT} WHERE appointment_id = $1 AND conversation_id = $2 AND status = 'scheduled'
      ORDER BY created_at DESC LIMIT 1`,
    [appointmentId, conversationId],
  )) as MeetingRow[];
  const meeting = rows[0];
  if (!meeting) return null;
  return meetingWindow(meeting.startsAt, meeting.endsAt).closesAt.getTime() > Date.now() ? meeting : null;
}

function linkOf(meeting: MeetingRow) {
  return {
    url: meeting.meetingUri,
    startsAt: meeting.startsAt.toISOString(),
    endsAt: meeting.endsAt.toISOString(),
    joinClosesAt: meetingWindow(meeting.startsAt, meeting.endsAt).closesAt.toISOString(),
  };
}

export const chatMeetings = {
  async appointmentJoin(actor: Actor, appointmentId: string) {
    const doctorId = await doctorOf(actor.userId);
    const appointment = await onlineAppointment(doctorId, appointmentId);
    const conversation = {
      id: await conversationFor(appointment.patientId, doctorId),
      patientId: appointment.patientId,
      doctorId,
    };
    const { meeting, created } = await withTransaction(async (em) => {
      await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`chat_meeting:${appointment.id}`]);
      const live = await liveAppointmentMeeting(em, appointment.id, conversation.id);
      if (live) return { meeting: live, created: false };
      const startsAt = new Date();
      const endsAt = new Date(
        startsAt.getTime() + Math.max(appointment.minutes, SHORTEST_APPOINTMENT_MINUTES) * 60_000,
      );
      const space = await googleMeet.createSpace();
      const [row] = (await em.query(
        `INSERT INTO chat_meetings (conversation_id, appointment_id, starts_at, ends_at, space_name, meeting_uri, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [conversation.id, appointment.id, startsAt, endsAt, space.name, space.meetingUri, actor.userId],
      )) as { id: string }[];
      const fresh: MeetingRow = {
        id: row!.id,
        conversationId: conversation.id,
        startsAt,
        endsAt,
        status: 'scheduled',
        spaceName: space.name,
        meetingUri: space.meetingUri,
      };
      await auditService.record(
        {
          actor,
          branchId: appointment.branchId,
          action: 'create',
          entity: 'chat_meeting',
          entityId: fresh.id,
          after: { conversationId: conversation.id, appointmentId: appointment.id, startsAt, endsAt },
        },
        em,
      );
      return { meeting: fresh, created: true };
    });
    if (created)
      await announce(
        conversation,
        actor.userId,
        meeting.id,
        'Your doctor has started the video consultation. Tap Join to enter.',
      );
    await auditService.record({
      actor,
      branchId: appointment.branchId,
      action: 'join',
      entity: 'chat_meeting',
      entityId: meeting.id,
      after: { side: 'doctor', appointmentId: appointment.id },
    });
    return linkOf(meeting);
  },

  async closeForAppointment(em: EntityManager, actor: Actor, branchId: string, appointmentId: string) {
    const closed = (await em.query(
      `WITH closed AS (
         UPDATE chat_meetings SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, updated_at = now()
          WHERE appointment_id = $1 AND status = 'scheduled' AND ends_at > now() - $3 * interval '1 millisecond'
          RETURNING id, space_name AS "spaceName")
       SELECT id, "spaceName" FROM closed`,
      [appointmentId, actor.userId, MEETING_CLOSES_AFTER_MS],
    )) as { id: string; spaceName: string }[];
    for (const meeting of closed)
      await auditService.record(
        {
          actor,
          branchId,
          action: 'cancel',
          entity: 'chat_meeting',
          entityId: meeting.id,
          before: { status: 'scheduled' },
          after: { status: 'cancelled', appointmentId },
        },
        em,
      );
    return closed.map((meeting) => meeting.spaceName);
  },

  async endSpaces(spaceNames: string[]) {
    await Promise.all(spaceNames.map((name) => googleMeet.endConference(name)));
  },

  async schedule(actor: Actor, conversationId: string, input: MeetingTimeInput) {
    const conversation = await doctorConversation(actor.userId, conversationId);
    const { startsAt, endsAt } = times(input);
    const space = await googleMeet.createSpace();
    const [created] = (await AppDataSource.query(
      `INSERT INTO chat_meetings (conversation_id, starts_at, ends_at, space_name, meeting_uri, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [conversation.id, startsAt, endsAt, space.name, space.meetingUri, actor.userId],
    )) as { id: string }[];
    const meetingId = created!.id;
    await auditService.record({
      actor,
      branchId: await branchOf(conversation.doctorId),
      action: 'create',
      entity: 'chat_meeting',
      entityId: meetingId,
      after: { conversationId: conversation.id, startsAt, endsAt },
    });
    return announce(conversation, actor.userId, meetingId, `Video consultation on ${when(startsAt)}`);
  },

  async reschedule(actor: Actor, conversationId: string, meetingId: string, input: MeetingTimeInput) {
    const conversation = await doctorConversation(actor.userId, conversationId);
    const meeting = await meetingIn(conversation.id, meetingId);
    assertOpenForChanges(meeting);
    const { startsAt, endsAt } = times(input);
    await AppDataSource.query(
      `UPDATE chat_meetings SET starts_at = $2, ends_at = $3, updated_at = now() WHERE id = $1`,
      [meeting.id, startsAt, endsAt],
    );
    await auditService.record({
      actor,
      branchId: await branchOf(conversation.doctorId),
      action: 'update',
      entity: 'chat_meeting',
      entityId: meeting.id,
      before: { startsAt: meeting.startsAt, endsAt: meeting.endsAt },
      after: { startsAt, endsAt },
    });
    return announce(conversation, actor.userId, meeting.id, `Video consultation moved to ${when(startsAt)}`);
  },

  async cancel(actor: Actor, conversationId: string, meetingId: string) {
    const conversation = await doctorConversation(actor.userId, conversationId);
    const meeting = await meetingIn(conversation.id, meetingId);
    assertOpenForChanges(meeting);
    await AppDataSource.query(
      `UPDATE chat_meetings SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, updated_at = now()
        WHERE id = $1`,
      [meeting.id, actor.userId],
    );
    await googleMeet.endConference(meeting.spaceName);
    await auditService.record({
      actor,
      branchId: await branchOf(conversation.doctorId),
      action: 'cancel',
      entity: 'chat_meeting',
      entityId: meeting.id,
      before: { status: 'scheduled' },
      after: { status: 'cancelled' },
    });
    return announce(
      conversation,
      actor.userId,
      meeting.id,
      `Video consultation on ${when(meeting.startsAt)} was cancelled`,
    );
  },

  async doctorJoin(actor: Actor, conversationId: string, meetingId: string) {
    const conversation = await doctorConversation(actor.userId, conversationId);
    const meeting = await meetingIn(conversation.id, meetingId);
    const link = joinable(meeting);
    await auditService.record({
      actor,
      branchId: await branchOf(conversation.doctorId),
      action: 'join',
      entity: 'chat_meeting',
      entityId: meeting.id,
      after: { side: 'doctor' },
    });
    return link;
  },

  async patientJoin(patientId: string, doctorId: string, meetingId: string, ip: string | null) {
    if (!(await patientHasDoctor(patientId, doctorId))) throw AppError.notFound('Meeting');
    const [conversation] = (await AppDataSource.query(
      `SELECT id FROM chat_conversations WHERE patient_id = $1 AND doctor_id = $2`,
      [patientId, doctorId],
    )) as { id: string }[];
    if (!conversation) throw AppError.notFound('Meeting');
    const meeting = await meetingIn(conversation.id, meetingId);
    const link = joinable(meeting);
    await auditService.record({
      actor: null,
      branchId: await branchOf(doctorId),
      action: 'join',
      entity: 'chat_meeting',
      entityId: meeting.id,
      after: { side: 'patient', patientId, ip },
    });
    return link;
  },
};
