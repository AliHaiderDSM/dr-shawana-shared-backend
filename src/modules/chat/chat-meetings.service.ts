import { AppDataSource } from '../../database/data-source';
import { region } from '../../config/region';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { googleMeet } from '../../lib/google-meet';
import { realtime } from '../../lib/realtime';
import { auditService } from '../audit/audit.service';
import { doctorConversation, meetingWindow, notifyPatient, patientHasDoctor, send } from './chat.service';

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

export const chatMeetings = {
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
