import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { AppError } from '../../lib/errors';
import {
  dataEnvelope,
  errorResponses,
  jsonContent,
  pageEnvelope,
  sendCreated,
  sendNoContent,
  sendOk,
} from '../../lib/http';
import { registry } from '../../lib/openapi';
import { securedDocs } from '../../lib/openapi-crud';
import { doctorChatUpload, patientChatUpload } from '../../lib/upload';
import { actorFrom } from '../../lib/actor';
import { authenticate } from '../../middleware/auth';
import { requireRole } from '../../middleware/requireRole';
import { MAX_PAGE_SIZE, pageMeta } from '../../lib/pagination';
import { validate, validBody, validParams, validQuery } from '../../middleware/validate';
import { authenticatePatient, patientOf } from '../patient-app/patient-auth';
import { chatMeetings, MEETING_DURATIONS } from './chat-meetings.service';
import { adminChat, doctorChat, MAX_PINNED_CHATS, patientChat } from './chat.service';
import { limiter } from '../../lib/rate-limit';

const doctorParams = z.object({ doctorId: z.uuid() });
const conversationParams = z.object({ conversationId: z.uuid() });
const doctorFileParams = doctorParams.extend({ messageId: z.uuid() });
const conversationFileParams = conversationParams.extend({ messageId: z.uuid() });
const doctorMeetingParams = doctorParams.extend({ meetingId: z.uuid() });
const conversationMeetingParams = conversationParams.extend({ meetingId: z.uuid() });
const appointmentParams = z.object({ appointmentId: z.uuid() });
const meetingTimeBody = registry.register(
  'ChatMeetingTime',
  z.object({
    startsAt: z.iso
      .datetime({ offset: true })
      .openapi({ description: 'Start time with its offset, e.g. 2026-12-24T17:00:00+05:00' }),
    durationMinutes: z
      .number()
      .int()
      .refine((m) => (MEETING_DURATIONS as readonly number[]).includes(m), 'Choose 15, 30, 45 or 60 minutes')
      .openapi({ description: 'Length of the consultation: 15, 30, 45 or 60 minutes', example: 30 }),
  }),
);
const meetingLink = registry.register(
  'ChatMeetingLink',
  z.object({
    url: z
      .string()
      .openapi({ description: 'Google Meet link. Open it right away; do not store or share it.' }),
    startsAt: z.string(),
    endsAt: z.string(),
    joinClosesAt: z.string(),
  }),
);
const pageQuery = z.object({ before: z.iso.datetime({ offset: true }).optional() });
const messageBody = z.object({
  body: z.string().trim().max(4000).optional(),
  replyToId: z.uuid().optional().openapi({ description: 'The message this one replies to (same chat)' }),
  durationMs: z.coerce
    .number()
    .int()
    .min(0)
    .max(600_000)
    .optional()
    .openapi({ description: 'Length of a voice note in milliseconds, as recorded' }),
});
const pushTokenBody = registry.register(
  'PatientPushToken',
  z.object({
    token: z.string().trim().min(10).max(255),
    platform: z.enum(['ios', 'android', 'web']).nullable().optional(),
  }),
);

const message = registry.register(
  'ChatMessage',
  z.object({
    id: z.uuid(),
    sender: z.enum(['patient', 'doctor']),
    body: z.string().nullable(),
    file: z
      .object({
        name: z.string(),
        type: z.string(),
        size: z.number().int(),
        durationMs: z.number().int().nullable().openapi({ description: 'Voice note length, when known' }),
      })
      .nullable(),
    replyTo: z
      .object({
        id: z.uuid(),
        sender: z.enum(['patient', 'doctor']),
        body: z.string().nullable(),
        file: z.object({ name: z.string(), type: z.string() }).nullable(),
        deleted: z
          .boolean()
          .openapi({ description: 'The quoted message was deleted; show "This message was deleted"' }),
      })
      .nullable()
      .openapi({ description: 'The quoted message when this one is a reply' }),
    planId: z.uuid().nullable().openapi({
      description: 'Set when the doctor app added or changed a plan of treatment; open it in My plan',
    }),
    kind: z.enum(['record_upload', 'meeting']).nullable().openapi({
      description:
        'record_upload: the patient uploaded medical records (opens their records). meeting: a video consultation card (see meeting).',
    }),
    meeting: z
      .object({
        id: z.uuid(),
        startsAt: z.string(),
        endsAt: z.string(),
        status: z.enum(['scheduled', 'cancelled']),
        joinOpensAt: z.string().openapi({ description: '15 minutes before the start' }),
        joinClosesAt: z.string().openapi({ description: '30 minutes after the end' }),
      })
      .nullable()
      .openapi({
        description:
          'The video consultation as it is now (a later change shows on every card of it). Join through the join endpoint; the link is never in the message.',
      }),
    fromAdmin: z.boolean().optional().openapi({
      description:
        'Staff views only: the Super Admin sent it on behalf of the doctor (the patient sees it as the doctor)',
    }),
    mine: z.boolean().optional().openapi({ description: 'Super Admin view only: you sent it (show "You")' }),
    deleted: z.boolean().openapi({
      description:
        'The doctor deleted this message for everyone. Body, file, reply, plan and meeting are null; show "This message was deleted".',
    }),
    createdAt: z.string(),
  }),
);
const page = z.object({ items: z.array(message), hasMore: z.boolean() });
const conversation = registry.register(
  'ChatConversation',
  z.object({
    id: z.uuid(),
    patient: z.object({ id: z.uuid(), patientNo: z.number().int(), name: z.string(), phone: z.string() }),
    lastMessage: z.string().nullable(),
    lastMessageMine: z.boolean().openapi({ description: 'The doctor sent the last message (show "You:")' }),
    lastMessageAt: z.string(),
    unread: z.number().int(),
    pinned: z.boolean().openapi({ description: 'Pinned to the top of the list (newest pin first)' }),
    archived: z.boolean().openapi({ description: 'Shown only in Archived; a new message keeps it there' }),
    markedUnread: z
      .boolean()
      .openapi({ description: 'The doctor marked it unread (show a dot); opening the chat clears it' }),
  }),
);
const organizeBody = registry.register(
  'ChatOrganize',
  z
    .object({
      pinned: z.boolean().optional(),
      archived: z.boolean().optional(),
      unread: z.boolean().optional().openapi({ description: 'true marks it unread, false marks it read' }),
    })
    .refine((v) => v.pinned !== undefined || v.archived !== undefined || v.unread !== undefined, {
      message: 'Send pinned, archived or unread',
    }),
);
const signed = z.object({ url: z.string(), expiresIn: z.number() });
const realtimeConfig = registry.register(
  'ChatRealtime',
  z.object({ url: z.string(), key: z.string(), topic: z.string() }).nullable().openapi({
    description:
      'Supabase Realtime broadcast channel that pings when a new message arrives (no message content). Null when realtime is off; then poll slowly.',
  }),
);
const adminChatOverviewQuery = z.object({ doctorId: z.uuid().optional() });
const adminChatQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(MAX_PAGE_SIZE).default(30),
  search: z
    .string()
    .trim()
    .max(100)
    .optional()
    .openapi({ description: 'Patient name, phone, patient number or doctor name' }),
  doctorId: z.uuid().optional(),
  tag: z.string().trim().min(1).max(100).optional().openapi({
    description: 'Tag key from the overview: chats of patients with an appointment that has this tag',
  }),
  status: z
    .enum(['all', 'awaiting_reply'])
    .default('all')
    .openapi({ description: 'awaiting_reply: the patient sent the last message' }),
});
const adminConversation = registry.register(
  'AdminChatConversation',
  z.object({
    id: z.uuid(),
    patient: z.object({ id: z.uuid(), patientNo: z.number().int(), name: z.string(), phone: z.string() }),
    doctor: z.object({ id: z.uuid(), name: z.string(), branchName: z.string().nullable() }),
    lastMessage: z.string().nullable(),
    lastMessageAt: z.string(),
    lastSender: z.enum(['patient', 'doctor']).nullable(),
    awaitingReply: z.boolean().openapi({ description: 'The patient sent the last message' }),
    doctorUnread: z.number().int().openapi({ description: 'Patient messages the doctor has not opened yet' }),
    messageCount: z.number().int(),
  }),
);
const adminChatOverview = registry.register(
  'AdminChatOverview',
  z.object({
    conversations: z.number().int(),
    awaitingReply: z.number().int(),
    patients: z.number().int(),
    doctors: z.array(
      z.object({
        id: z.uuid(),
        name: z.string(),
        branchName: z.string().nullable(),
        conversations: z.number().int(),
        awaitingReply: z.number().int(),
      }),
    ),
    tags: z
      .array(
        z.object({
          key: z
            .string()
            .openapi({ description: 'Tag name in lower case; same-named tags of every doctor and branch' }),
          name: z.string(),
          color: z.string(),
          conversations: z.number().int(),
        }),
      )
      .openapi({
        description: 'Appointment tags of patients who have a chat, with the number of those chats',
      }),
  }),
);
const adminDocs = securedDocs('Admin chats');
const patientDocs = { tags: ['Patient app'], security: [{ bearerAuth: [] }] };
const doctorDocs = securedDocs('Doctor chat');
const ok = (description: string, schema: z.ZodType) => ({
  200: { description, ...jsonContent(dataEnvelope(schema)) },
  ...errorResponses,
});
const upload =
  'Send text in "body" and/or one PDF, photo (JPG, PNG, WebP) or voice note (M4A, AAC, MP3, WebM, OGG) up to 10 MB in "file" (multipart).';
const patientUpload =
  'Send text in "body" and/or one photo (JPG, PNG, WebP) or voice note (M4A, AAC, MP3, WebM, OGG) up to 10 MB in "file" (multipart).';

registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/chats',
  summary: 'Every doctor the patient has seen, with the last message and unread count',
  responses: ok('Doctors', z.array(z.unknown())),
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/chats/{doctorId}/messages',
  summary: 'Messages with one doctor, oldest first (50 per page; ?before= for older). Marks them read.',
  request: { params: doctorParams, query: pageQuery },
  responses: ok('Messages', page),
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/chats/{doctorId}/messages',
  summary: `Message a doctor the patient has seen. ${patientUpload}`,
  request: { params: doctorParams },
  responses: { 201: { description: 'Sent', ...jsonContent(dataEnvelope(message)) }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/chats/{doctorId}/messages/{messageId}/file',
  summary: 'Ten-minute link to a file or voice note in the chat',
  request: { params: doctorFileParams },
  responses: ok('Signed URL', signed),
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/chats/{doctorId}/files',
  summary: 'Files shared with one doctor, newest first (both sides, without voice notes)',
  request: { params: doctorParams },
  responses: ok('Files', z.array(message)),
});
registry.registerPath({
  ...patientDocs,
  method: 'get',
  path: '/patient/chats/realtime',
  summary: 'Realtime channel for new-message pings to this patient',
  responses: ok('Realtime channel', realtimeConfig),
});
registry.registerPath({
  ...doctorDocs,
  method: 'get',
  path: '/branch/chats/realtime',
  summary: 'Doctor only: realtime channel for new-message pings to this doctor',
  responses: ok('Realtime channel', realtimeConfig),
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/push-token',
  summary: 'Save the Expo push token of this phone for message notifications',
  request: { body: { content: { 'application/json': { schema: pushTokenBody } } } },
  responses: { 204: { description: 'Saved' }, ...errorResponses },
});
registry.registerPath({
  ...doctorDocs,
  method: 'get',
  path: '/branch/chats',
  summary: 'Doctor only: conversations with patients, newest first',
  responses: ok('Conversations', z.array(conversation)),
});
registry.registerPath({
  ...doctorDocs,
  method: 'get',
  path: '/branch/chats/{conversationId}/messages',
  summary: 'Doctor only: messages of one conversation (marks them read)',
  request: { params: conversationParams, query: pageQuery },
  responses: ok('Messages', page),
});
registry.registerPath({
  ...doctorDocs,
  method: 'post',
  path: '/branch/chats/{conversationId}/messages',
  summary: `Doctor only: reply to the patient, who gets a push notification. ${upload}`,
  request: { params: conversationParams },
  responses: { 201: { description: 'Sent', ...jsonContent(dataEnvelope(message)) }, ...errorResponses },
});
registry.registerPath({
  ...doctorDocs,
  method: 'delete',
  path: '/branch/chats/{conversationId}/messages/{messageId}',
  summary:
    'Doctor only: delete one of your own messages for everyone (like WhatsApp). The patient sees "This message was deleted". 403 for a patient message, 409 for a meeting card (cancel the meeting instead). Deleting again returns the same result.',
  request: { params: conversationFileParams },
  responses: ok('The deleted message', message),
});
registry.registerPath({
  ...doctorDocs,
  method: 'patch',
  path: '/branch/chats/{conversationId}',
  summary: `Doctor only: pin, archive or mark a chat unread/read (like WhatsApp). Up to ${MAX_PINNED_CHATS} pins (409 beyond). Archiving unpins; pinning unarchives.`,
  request: {
    params: conversationParams,
    body: { content: { 'application/json': { schema: organizeBody } } },
  },
  responses: { 204: { description: 'Saved' }, ...errorResponses },
});
registry.registerPath({
  ...patientDocs,
  method: 'post',
  path: '/patient/chats/{doctorId}/meetings/{meetingId}/join',
  summary:
    'Google Meet link of a video consultation in this chat. Open from 15 minutes before the start until 30 minutes after the end; 409 before, after or when cancelled.',
  request: { params: doctorMeetingParams },
  responses: ok('Meeting link', meetingLink),
});
registry.registerPath({
  ...doctorDocs,
  method: 'post',
  path: '/branch/chats/{conversationId}/meetings',
  summary:
    'Doctor only: schedule a video consultation. Creates a Google Meet link, posts a meeting card in the chat and notifies the patient. 422 when Google Meet is not set up, 502 when Google fails.',
  request: {
    params: conversationParams,
    body: { content: { 'application/json': { schema: meetingTimeBody } } },
  },
  responses: {
    201: { description: 'Meeting card', ...jsonContent(dataEnvelope(message)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...doctorDocs,
  method: 'put',
  path: '/branch/chats/{conversationId}/meetings/{meetingId}',
  summary:
    'Doctor only: move a video consultation to another time. Same link; posts a new card and notifies the patient. 409 when cancelled or ended.',
  request: {
    params: conversationMeetingParams,
    body: { content: { 'application/json': { schema: meetingTimeBody } } },
  },
  responses: ok('New meeting card', message),
});
registry.registerPath({
  ...doctorDocs,
  method: 'delete',
  path: '/branch/chats/{conversationId}/meetings/{meetingId}',
  summary:
    'Doctor only: cancel a video consultation. Nobody can get the link afterwards; posts a card and notifies the patient. 409 when already cancelled or ended.',
  request: { params: conversationMeetingParams },
  responses: ok('Cancellation card', message),
});
registry.registerPath({
  ...doctorDocs,
  method: 'post',
  path: '/branch/chats/{conversationId}/meetings/{meetingId}/join',
  summary: 'Doctor only: Google Meet link of a video consultation, in the same time window as the patient.',
  request: { params: conversationMeetingParams },
  responses: ok('Meeting link', meetingLink),
});
registry.registerPath({
  ...doctorDocs,
  method: 'post',
  path: '/branch/chats/appointments/{appointmentId}/join',
  summary:
    'Doctor only: join the video meeting of an online appointment on its day. The first join creates a Google Meet link, posts a meeting card in the patient chat and notifies the patient; later joins return the same link while it is open. 409 for a physical, cancelled or not-today appointment.',
  request: { params: appointmentParams },
  responses: ok('Meeting link', meetingLink),
});
registry.registerPath({
  ...doctorDocs,
  method: 'get',
  path: '/branch/chats/{conversationId}/messages/{messageId}/file',
  summary: 'Doctor only: ten-minute link to a file or voice note in the chat',
  request: { params: conversationFileParams },
  responses: ok('Signed URL', signed),
});

registry.registerPath({
  ...adminDocs,
  method: 'get',
  path: '/admin/chats/overview',
  summary:
    "Super Admin only: totals of every patient chat, the doctors who have chats and the patient tags. With doctorId the tags are only that doctor's own tags on their chats.",
  request: { query: adminChatOverviewQuery },
  responses: ok('Overview', adminChatOverview),
});
registry.registerPath({
  ...adminDocs,
  method: 'get',
  path: '/admin/chats',
  summary: 'Super Admin only: every patient chat with every doctor, newest first.',
  request: { query: adminChatQuery },
  responses: {
    200: { description: 'Conversations', ...jsonContent(pageEnvelope(adminConversation)) },
    ...errorResponses,
  },
});
registry.registerPath({
  ...adminDocs,
  method: 'get',
  path: '/admin/chats/{conversationId}/messages',
  summary:
    'Super Admin only: messages of one chat, oldest first (50 per page; ?before= for older). Does not mark anything read for the doctor; messages carry fromAdmin and mine. Opening a chat is written to the audit log.',
  request: { params: conversationParams, query: pageQuery },
  responses: ok('Messages', page),
});
registry.registerPath({
  ...adminDocs,
  method: 'post',
  path: '/admin/chats/{conversationId}/messages',
  summary: `Super Admin only: reply in a patient chat. The patient sees it from the doctor and gets a push notification; the doctor sees it marked as sent by the Super Admin. Written to the audit log. ${upload}`,
  request: { params: conversationParams },
  responses: { 201: { description: 'Sent', ...jsonContent(dataEnvelope(message)) }, ...errorResponses },
});
registry.registerPath({
  ...adminDocs,
  method: 'get',
  path: '/admin/chats/{conversationId}/messages/{messageId}/file',
  summary: 'Super Admin only: ten-minute link to a file or voice note in the chat',
  request: { params: conversationFileParams },
  responses: ok('Signed URL', signed),
});

const messageLimiter = limiter('chat-messages', {
  windowMs: 15 * 60_000,
  limit: 60,
  message: 'Too many messages. Try again later.',
});

const meetingLimiter = limiter('chat-meetings', {
  windowMs: 15 * 60_000,
  limit: 30,
  message: 'Too many meeting requests. Try again later.',
});

const doctorOnly: RequestHandler = (req, _res, next) =>
  req.auth?.role === 'doctor' ? next() : next(AppError.forbidden('Only doctors use patient messages'));

export const chatRouter = Router();

chatRouter.get('/patient/chats', authenticatePatient, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await patientChat.doctors(patientOf(req).patientId));
});

chatRouter.get('/patient/chats/realtime', authenticatePatient, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, patientChat.realtime(patientOf(req).patientId));
});

chatRouter.get('/patient/chats/unread', authenticatePatient, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await patientChat.unread(patientOf(req).patientId));
});

chatRouter.get(
  '/patient/chats/:doctorId/messages',
  authenticatePatient,
  validate({ params: doctorParams, query: pageQuery }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { doctorId } = validParams(req, doctorParams);
    sendOk(
      res,
      await patientChat.messages(patientOf(req).patientId, doctorId, validQuery(req, pageQuery).before),
    );
  },
);

chatRouter.post(
  '/patient/chats/:doctorId/messages',
  authenticatePatient,
  messageLimiter,
  patientChatUpload('file'),
  validate({ params: doctorParams, body: messageBody }),
  async (req, res) => {
    const { doctorId } = validParams(req, doctorParams);
    sendCreated(
      res,
      await patientChat.send(
        patientOf(req).patientId,
        doctorId,
        validBody(req, messageBody).body ?? null,
        req.file,
        validBody(req, messageBody).replyToId ?? null,
        validBody(req, messageBody).durationMs ?? null,
      ),
    );
  },
);

chatRouter.get(
  '/patient/chats/:doctorId/files',
  authenticatePatient,
  validate({ params: doctorParams }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    sendOk(res, await patientChat.files(patientOf(req).patientId, validParams(req, doctorParams).doctorId));
  },
);

chatRouter.get(
  '/patient/chats/:doctorId/messages/:messageId/file',
  authenticatePatient,
  validate({ params: doctorFileParams }),
  async (req, res) => {
    const { doctorId, messageId } = validParams(req, doctorFileParams);
    sendOk(res, await patientChat.fileUrl(patientOf(req).patientId, doctorId, messageId));
  },
);

chatRouter.post(
  '/patient/chats/:doctorId/meetings/:meetingId/join',
  authenticatePatient,
  meetingLimiter,
  validate({ params: doctorMeetingParams }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { doctorId, meetingId } = validParams(req, doctorMeetingParams);
    sendOk(
      res,
      await chatMeetings.patientJoin(patientOf(req).patientId, doctorId, meetingId, req.ip ?? null),
    );
  },
);

chatRouter.post(
  '/patient/push-token',
  authenticatePatient,
  validate({ body: pushTokenBody }),
  async (req, res) => {
    const { token, platform } = validBody(req, pushTokenBody);
    const session = patientOf(req);
    await patientChat.savePushToken(session.patientId, session.sessionId, token, platform ?? null);
    sendNoContent(res);
  },
);

chatRouter.get('/branch/chats/realtime', authenticate, doctorOnly, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await doctorChat.realtime(req.auth!.userId));
});

chatRouter.get('/branch/chats', authenticate, doctorOnly, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await doctorChat.conversations(req.auth!.userId));
});

chatRouter.get(
  '/branch/chats/:conversationId/messages',
  authenticate,
  doctorOnly,
  validate({ params: conversationParams, query: pageQuery }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { conversationId } = validParams(req, conversationParams);
    sendOk(
      res,
      await doctorChat.messages(req.auth!.userId, conversationId, validQuery(req, pageQuery).before),
    );
  },
);

chatRouter.post(
  '/branch/chats/:conversationId/messages',
  authenticate,
  doctorOnly,
  doctorChatUpload('file'),
  validate({ params: conversationParams, body: messageBody }),
  async (req, res) => {
    const { conversationId } = validParams(req, conversationParams);
    sendCreated(
      res,
      await doctorChat.send(
        req.auth!.userId,
        conversationId,
        validBody(req, messageBody).body ?? null,
        req.file,
        validBody(req, messageBody).replyToId ?? null,
        validBody(req, messageBody).durationMs ?? null,
      ),
    );
  },
);

chatRouter.delete(
  '/branch/chats/:conversationId/messages/:messageId',
  authenticate,
  doctorOnly,
  messageLimiter,
  validate({ params: conversationFileParams }),
  async (req, res) => {
    const { conversationId, messageId } = validParams(req, conversationFileParams);
    sendOk(res, await doctorChat.deleteMessage(actorFrom(req), conversationId, messageId));
  },
);

chatRouter.patch(
  '/branch/chats/:conversationId',
  authenticate,
  doctorOnly,
  validate({ params: conversationParams, body: organizeBody }),
  async (req, res) => {
    const { conversationId } = validParams(req, conversationParams);
    await doctorChat.organize(req.auth!.userId, conversationId, validBody(req, organizeBody));
    sendNoContent(res);
  },
);

chatRouter.post(
  '/branch/chats/:conversationId/meetings',
  authenticate,
  doctorOnly,
  meetingLimiter,
  validate({ params: conversationParams, body: meetingTimeBody }),
  async (req, res) => {
    const { conversationId } = validParams(req, conversationParams);
    sendCreated(
      res,
      await chatMeetings.schedule(actorFrom(req), conversationId, validBody(req, meetingTimeBody)),
    );
  },
);

chatRouter.put(
  '/branch/chats/:conversationId/meetings/:meetingId',
  authenticate,
  doctorOnly,
  meetingLimiter,
  validate({ params: conversationMeetingParams, body: meetingTimeBody }),
  async (req, res) => {
    const { conversationId, meetingId } = validParams(req, conversationMeetingParams);
    sendOk(
      res,
      await chatMeetings.reschedule(
        actorFrom(req),
        conversationId,
        meetingId,
        validBody(req, meetingTimeBody),
      ),
    );
  },
);

chatRouter.delete(
  '/branch/chats/:conversationId/meetings/:meetingId',
  authenticate,
  doctorOnly,
  meetingLimiter,
  validate({ params: conversationMeetingParams }),
  async (req, res) => {
    const { conversationId, meetingId } = validParams(req, conversationMeetingParams);
    sendOk(res, await chatMeetings.cancel(actorFrom(req), conversationId, meetingId));
  },
);

chatRouter.post(
  '/branch/chats/appointments/:appointmentId/join',
  authenticate,
  doctorOnly,
  meetingLimiter,
  validate({ params: appointmentParams }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { appointmentId } = validParams(req, appointmentParams);
    sendOk(res, await chatMeetings.appointmentJoin(actorFrom(req), appointmentId));
  },
);

chatRouter.post(
  '/branch/chats/:conversationId/meetings/:meetingId/join',
  authenticate,
  doctorOnly,
  meetingLimiter,
  validate({ params: conversationMeetingParams }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { conversationId, meetingId } = validParams(req, conversationMeetingParams);
    sendOk(res, await chatMeetings.doctorJoin(actorFrom(req), conversationId, meetingId));
  },
);

chatRouter.get(
  '/branch/chats/:conversationId/messages/:messageId/file',
  authenticate,
  doctorOnly,
  validate({ params: conversationFileParams }),
  async (req, res) => {
    const { conversationId, messageId } = validParams(req, conversationFileParams);
    sendOk(res, await doctorChat.fileUrl(req.auth!.userId, conversationId, messageId));
  },
);

chatRouter.use('/admin/chats', authenticate, requireRole('super_admin'));

chatRouter.get('/admin/chats/overview', validate({ query: adminChatOverviewQuery }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  sendOk(res, await adminChat.overview(validQuery(req, adminChatOverviewQuery).doctorId));
});

chatRouter.get('/admin/chats', validate({ query: adminChatQuery }), async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const query = validQuery(req, adminChatQuery);
  const { items, total } = await adminChat.conversations(query);
  sendOk(res, items, pageMeta(query, total));
});

chatRouter.get(
  '/admin/chats/:conversationId/messages',
  validate({ params: conversationParams, query: pageQuery }),
  async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const { conversationId } = validParams(req, conversationParams);
    sendOk(res, await adminChat.messages(actorFrom(req), conversationId, validQuery(req, pageQuery).before));
  },
);

chatRouter.post(
  '/admin/chats/:conversationId/messages',
  messageLimiter,
  doctorChatUpload('file'),
  validate({ params: conversationParams, body: messageBody }),
  async (req, res) => {
    const { conversationId } = validParams(req, conversationParams);
    const input = validBody(req, messageBody);
    sendCreated(
      res,
      await adminChat.send(
        actorFrom(req),
        conversationId,
        input.body ?? null,
        req.file,
        input.replyToId ?? null,
        input.durationMs ?? null,
      ),
    );
  },
);

chatRouter.get(
  '/admin/chats/:conversationId/messages/:messageId/file',
  validate({ params: conversationFileParams }),
  async (req, res) => {
    const { conversationId, messageId } = validParams(req, conversationFileParams);
    sendOk(res, await adminChat.fileUrl(conversationId, messageId));
  },
);
