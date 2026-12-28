import { doctorBranchFolder } from '../../lib/branch-folder';
import { AppDataSource } from '../../database/data-source';
import { withTransaction } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import { escapeLike } from '../../lib/pagination';
import { discardUploads, uploadMany } from '../../lib/file-uploads';
import { sendExpoPush } from '../../lib/push';
import { realtime } from '../../lib/realtime';
import { BUCKETS, createSignedUrl } from '../../lib/storage';
import { auditService } from '../audit/audit.service';

export type Sender = 'patient' | 'doctor';

const PAGE_SIZE = 50;

interface MessageRow {
  id: string;
  sender: Sender;
  body: string | null;
  fileName: string | null;
  fileType: string | null;
  fileSize: number | null;
  durationMs: number | null;
  createdAt: Date;
  replyId: string | null;
  replySender: Sender | null;
  replyBody: string | null;
  replyFileName: string | null;
  replyFileType: string | null;
  planId: string | null;
  kind: string | null;
  meetingId: string | null;
  meetingStartsAt: Date | null;
  meetingEndsAt: Date | null;
  meetingStatus: string | null;
  deletedAt: Date | null;
  replyDeletedAt: Date | null;
  staffId: string | null;
  fromAdmin: boolean | null;
}

export type MessageViewer = 'patient' | 'doctor' | { adminId: string };

export type MessageKind = 'record_upload' | 'meeting';

export const MEETING_OPENS_BEFORE_MS = 15 * 60_000;
export const MEETING_CLOSES_AFTER_MS = 30 * 60_000;
export const DELETED_PREVIEW = 'This message was deleted';

const MESSAGE_SELECT = `SELECT m.id, m.sender, m.body, m.file_name AS "fileName", m.file_type AS "fileType",
  m.file_size AS "fileSize", m.duration_ms AS "durationMs", m.created_at AS "createdAt", r.id AS "replyId", r.sender AS "replySender",
  LEFT(r.body, 200) AS "replyBody", r.file_name AS "replyFileName", r.file_type AS "replyFileType",
  m.treatment_plan_id AS "planId", m.kind AS "kind", mt.id AS "meetingId", mt.starts_at AS "meetingStartsAt",
  mt.ends_at AS "meetingEndsAt", mt.status AS "meetingStatus", m.deleted_at AS "deletedAt", r.deleted_at AS "replyDeletedAt",
  m.sender_staff_id AS "staffId", COALESCE(sp.role::text = 'super_admin', false) AS "fromAdmin"
  FROM chat_messages m LEFT JOIN chat_messages r ON r.id = m.reply_to_id
  LEFT JOIN chat_meetings mt ON mt.id = m.meeting_id
  LEFT JOIN staff_profiles sp ON sp.id = m.sender_staff_id`;

export function meetingWindow(startsAt: Date, endsAt: Date) {
  return {
    opensAt: new Date(startsAt.getTime() - MEETING_OPENS_BEFORE_MS),
    closesAt: new Date(endsAt.getTime() + MEETING_CLOSES_AFTER_MS),
  };
}

function toMeeting(m: MessageRow) {
  if (!m.meetingId || !m.meetingStartsAt || !m.meetingEndsAt) return null;
  const { opensAt, closesAt } = meetingWindow(m.meetingStartsAt, m.meetingEndsAt);
  return {
    id: m.meetingId,
    startsAt: m.meetingStartsAt.toISOString(),
    endsAt: m.meetingEndsAt.toISOString(),
    status: m.meetingStatus === 'cancelled' ? ('cancelled' as const) : ('scheduled' as const),
    joinOpensAt: opensAt.toISOString(),
    joinClosesAt: closesAt.toISOString(),
  };
}

const deletedMessage = (m: MessageRow) => ({
  id: m.id,
  sender: m.sender,
  body: null,
  file: null,
  replyTo: null,
  planId: null,
  kind: null,
  meeting: null,
  deleted: true,
  createdAt: m.createdAt.toISOString(),
});

function toMessage(m: MessageRow, viewer: MessageViewer = 'patient') {
  const message = m.deletedAt ? deletedMessage(m) : visibleMessage(m);
  if (viewer === 'patient') return message;
  const fromAdmin = Boolean(m.fromAdmin);
  if (viewer === 'doctor') return { ...message, fromAdmin };
  return { ...message, fromAdmin, mine: m.staffId === viewer.adminId };
}

const visibleMessage = (m: MessageRow) => ({
  id: m.id,
  sender: m.sender,
  body: m.body,
  file: m.fileName
    ? { name: m.fileName, type: m.fileType ?? '', size: m.fileSize ?? 0, durationMs: m.durationMs }
    : null,
  replyTo: m.replyId
    ? {
        id: m.replyId,
        sender: m.replySender as Sender,
        body: m.replyDeletedAt ? null : m.replyBody,
        file:
          !m.replyDeletedAt && m.replyFileName
            ? { name: m.replyFileName, type: m.replyFileType ?? '' }
            : null,
        deleted: Boolean(m.replyDeletedAt),
      }
    : null,
  planId: m.planId ?? null,
  kind: (m.kind as MessageKind | null) ?? null,
  meeting: toMeeting(m),
  deleted: false,
  createdAt: m.createdAt.toISOString(),
});

export const VISIBLE_TO_DOCTOR = '(c.doctor_cleared_at IS NULL OR c.last_message_at > c.doctor_cleared_at)';

export const DOCTOR_UNREAD_TOTAL = `COALESCE(SUM(CASE WHEN c.doctor_archived_at IS NULL
  THEN GREATEST(c.doctor_unread, CASE WHEN c.doctor_marked_unread THEN 1 ELSE 0 END) ELSE 0 END), 0)::int`;

export const MAX_PINNED_CHATS = 3;

export interface ChatOrganizeInput {
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
}

async function messages(
  conversationId: string,
  before?: string,
  after?: Date | null,
  viewer: MessageViewer = 'patient',
) {
  const params: unknown[] = [conversationId];
  let where = 'm.conversation_id = $1';
  if (after) {
    params.push(after);
    where += ` AND m.created_at > $${params.length}`;
  }
  if (before) {
    params.push(before);
    where += ` AND m.created_at < $${params.length}`;
  }
  const rows = (await AppDataSource.query(
    `${MESSAGE_SELECT} WHERE ${where} ORDER BY m.created_at DESC LIMIT ${PAGE_SIZE + 1}`,
    params,
  )) as MessageRow[];
  return {
    items: rows
      .slice(0, PAGE_SIZE)
      .reverse()
      .map((m) => toMessage(m, viewer)),
    hasMore: rows.length > PAGE_SIZE,
  };
}

export async function patientHasDoctor(patientId: string, doctorId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT 1 FROM appointments a JOIN doctors d ON d.id = a.doctor_id AND d.deleted_at IS NULL
      WHERE a.patient_id = $1 AND a.doctor_id = $2 AND a.deleted_at IS NULL LIMIT 1`,
    [patientId, doctorId],
  )) as unknown[];
  return Boolean(row);
}

export async function conversationFor(patientId: string, doctorId: string) {
  const [row] = (await AppDataSource.query(
    `INSERT INTO chat_conversations (patient_id, doctor_id) VALUES ($1, $2)
     ON CONFLICT (patient_id, doctor_id) DO UPDATE SET updated_at = chat_conversations.updated_at
     RETURNING id`,
    [patientId, doctorId],
  )) as { id: string }[];
  return row!.id;
}

export async function doctorOf(staffId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT id FROM doctors WHERE staff_id = $1 AND deleted_at IS NULL`,
    [staffId],
  )) as { id: string }[];
  if (!row) throw AppError.forbidden('No doctor profile is linked to your account');
  return row.id;
}

export async function doctorConversation(staffId: string, conversationId: string) {
  const doctorId = await doctorOf(staffId);
  const [row] = (await AppDataSource.query(
    `SELECT c.id, c.patient_id AS "patientId", c.doctor_cleared_at AS "clearedAt"
       FROM chat_conversations c WHERE c.id = $1 AND c.doctor_id = $2`,
    [conversationId, doctorId],
  )) as { id: string; patientId: string; clearedAt: Date | null }[];
  if (!row) throw AppError.notFound('Conversation');
  return { ...row, doctorId };
}

const isVoice = (type: string | null | undefined) => Boolean(type?.startsWith('audio/'));
const VOICE_PREFIX = 'voice/';

function preview(body: string | null, fileName: string | null, fileType: string | null) {
  const text = body?.trim();
  if (text) return text.slice(0, 200);
  if (isVoice(fileType)) return 'Voice message';
  return `📎 ${fileName ?? 'File'}`.slice(0, 200);
}

export async function send(
  conversationId: string,
  sender: Sender,
  staffId: string | null,
  body: string | null,
  file: Express.Multer.File | undefined,
  replyToId: string | null = null,
  durationMs: number | null = null,
  planId: string | null = null,
  kind: MessageKind | null = null,
  meetingId: string | null = null,
) {
  const text = body?.trim() || null;
  if (!text && !file) throw AppError.badRequest('Write a message or attach a file');
  if (replyToId) {
    const [quoted] = (await AppDataSource.query(
      `SELECT 1 FROM chat_messages WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL`,
      [replyToId, conversationId],
    )) as unknown[];
    if (!quoted) throw AppError.badRequest('The message you reply to is not in this chat');
  }
  const uploaded = !file
    ? []
    : isVoice(file.mimetype)
      ? await uploadMany(BUCKETS.chatVoice, `${await doctorBranchFolder(conversationId)}/${conversationId}`, [
          file,
        ])
      : await uploadMany(
          BUCKETS.medicalRecords,
          `${await doctorBranchFolder(conversationId)}/chat/${conversationId}`,
          [file],
        );
  const stored = uploaded[0];
  try {
    const row = await withTransaction(async (em) => {
      const [created] = (await em.query(
        `INSERT INTO chat_messages (conversation_id, sender, sender_staff_id, body, file_path, file_name, file_type, file_size, reply_to_id, duration_ms, treatment_plan_id, kind, meeting_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         RETURNING id`,
        [
          conversationId,
          sender,
          staffId,
          text,
          stored?.path ?? null,
          stored?.originalName ?? null,
          stored?.contentType ?? null,
          stored?.sizeBytes ?? null,
          replyToId,
          file && isVoice(file.mimetype) ? durationMs : null,
          planId,
          kind,
          meetingId,
        ],
      )) as { id: string }[];
      await em.query(
        `UPDATE chat_conversations SET last_message_at = now(), last_message_preview = $2, updated_at = now(),
           last_message_sender = $3,
           ${sender === 'patient' ? 'doctor_unread = doctor_unread + 1' : 'patient_unread = patient_unread + 1'}
         WHERE id = $1`,
        [conversationId, preview(text, stored?.originalName ?? null, stored?.contentType ?? null), sender],
      );
      const [full] = (await em.query(`${MESSAGE_SELECT} WHERE m.id = $1`, [created!.id])) as MessageRow[];
      return full!;
    });
    return toMessage(row);
  } catch (err) {
    await discardUploads(uploaded);
    throw err;
  }
}

async function fileUrl(conversationId: string, messageId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT file_path AS "filePath", file_type AS "fileType" FROM chat_messages
      WHERE id = $1 AND conversation_id = $2 AND deleted_at IS NULL`,
    [messageId, conversationId],
  )) as { filePath: string | null; fileType: string | null }[];
  if (!row?.filePath) throw AppError.notFound('File');
  const bucket =
    row.filePath.startsWith(VOICE_PREFIX) || isVoice(row.fileType)
      ? BUCKETS.chatVoice
      : BUCKETS.medicalRecords;
  return createSignedUrl(bucket, row.filePath, 600);
}

export const patientChat = {
  async doctors(patientId: string) {
    const rows = (await AppDataSource.query(
      `SELECT d.id AS "doctorId", d.display_name AS name, d.details,
              c.id AS "conversationId", c.last_message_at AS "lastMessageAt",
              c.last_message_preview AS "lastMessage", COALESCE(c.patient_unread, 0) AS unread,
              COALESCE(c.last_message_sender = 'patient', false) AS "lastMessageMine",
              MAX(a.date)::text AS "lastVisit"
         FROM appointments a
         JOIN doctors d ON d.id = a.doctor_id AND d.deleted_at IS NULL
         LEFT JOIN chat_conversations c ON c.patient_id = a.patient_id AND c.doctor_id = d.id
        WHERE a.patient_id = $1 AND a.deleted_at IS NULL
        GROUP BY d.id, d.display_name, d.details, c.id, c.last_message_at, c.last_message_preview, c.patient_unread,
                 c.last_message_sender
        ORDER BY c.last_message_at DESC NULLS LAST, d.display_name ASC`,
      [patientId],
    )) as {
      doctorId: string;
      name: string;
      details: string | null;
      conversationId: string | null;
      lastMessageAt: Date | null;
      lastMessage: string | null;
      unread: number;
      lastMessageMine: boolean;
      lastVisit: string | null;
    }[];
    return rows.map((r) => ({
      doctorId: r.doctorId,
      name: r.name,
      details: r.details,
      lastVisit: r.lastVisit,
      lastMessage: r.lastMessage,
      lastMessageAt: r.lastMessageAt?.toISOString() ?? null,
      lastMessageMine: r.lastMessageMine,
      unread: Number(r.unread),
    }));
  },

  async unread(patientId: string) {
    const [row] = (await AppDataSource.query(
      `SELECT COALESCE(SUM(patient_unread), 0)::int AS unread FROM chat_conversations WHERE patient_id = $1`,
      [patientId],
    )) as { unread: number }[];
    return { unread: row?.unread ?? 0 };
  },

  async messages(patientId: string, doctorId: string, before?: string) {
    if (!(await patientHasDoctor(patientId, doctorId))) throw AppError.notFound('Doctor');
    const [conversation] = (await AppDataSource.query(
      `SELECT id FROM chat_conversations WHERE patient_id = $1 AND doctor_id = $2`,
      [patientId, doctorId],
    )) as { id: string }[];
    if (!conversation) return { items: [], hasMore: false };
    if (!before) {
      await AppDataSource.query(`UPDATE chat_conversations SET patient_unread = 0 WHERE id = $1`, [
        conversation.id,
      ]);
    }
    return messages(conversation.id, before);
  },

  async send(
    patientId: string,
    doctorId: string,
    body: string | null,
    file?: Express.Multer.File,
    replyToId: string | null = null,
    durationMs: number | null = null,
  ) {
    if (!(await patientHasDoctor(patientId, doctorId))) throw AppError.notFound('Doctor');
    const conversationId = await conversationFor(patientId, doctorId);
    const message = await send(conversationId, 'patient', null, body, file, replyToId, durationMs);
    await realtime.publish('doctor', doctorId, 'message', { conversationId });
    const [who] = (await AppDataSource.query(`SELECT name FROM patients WHERE id = $1`, [patientId])) as {
      name: string;
    }[];
    const tokens = (await AppDataSource.query(
      `SELECT t.token FROM staff_push_tokens t JOIN doctors d ON d.staff_id = t.staff_id
        WHERE d.id = $1 AND d.deleted_at IS NULL`,
      [doctorId],
    )) as { token: string }[];
    const gone = await sendExpoPush(
      tokens.map((t) => t.token),
      {
        title: who?.name ?? 'Patient message',
        body: file?.mimetype.startsWith('audio/') ? 'Sent you a voice message.' : 'Sent you a new message.',
        data: { type: 'doctor_chat', conversationId, patientId },
      },
    );
    if (gone.length)
      await AppDataSource.query(`DELETE FROM staff_push_tokens WHERE token = ANY($1::text[])`, [gone]);
    return message;
  },

  realtime(patientId: string) {
    return realtime.config('patient', patientId);
  },

  async fileUrl(patientId: string, doctorId: string, messageId: string) {
    const [conversation] = (await AppDataSource.query(
      `SELECT id FROM chat_conversations WHERE patient_id = $1 AND doctor_id = $2`,
      [patientId, doctorId],
    )) as { id: string }[];
    if (!conversation) throw AppError.notFound('File');
    return fileUrl(conversation.id, messageId);
  },

  async files(patientId: string, doctorId: string) {
    if (!(await patientHasDoctor(patientId, doctorId))) throw AppError.notFound('Doctor');
    const rows = (await AppDataSource.query(
      `${MESSAGE_SELECT} JOIN chat_conversations c ON c.id = m.conversation_id
        WHERE c.patient_id = $1 AND c.doctor_id = $2 AND m.file_path IS NOT NULL
          AND m.deleted_at IS NULL AND m.file_type NOT LIKE 'audio/%'
        ORDER BY m.created_at DESC LIMIT 200`,
      [patientId, doctorId],
    )) as MessageRow[];
    return rows.map((m) => toMessage(m));
  },

  async savePushToken(patientId: string, sessionId: string, token: string, platform: string | null) {
    await AppDataSource.query(
      `INSERT INTO patient_push_tokens (patient_id, session_id, token, platform) VALUES ($1, $2, $3, $4)
       ON CONFLICT (token) DO UPDATE SET patient_id = EXCLUDED.patient_id, session_id = EXCLUDED.session_id,
         platform = EXCLUDED.platform, updated_at = now()`,
      [patientId, sessionId, token, platform],
    );
  },
};

export async function postPlanMessage(
  patientId: string,
  doctorId: string,
  staffId: string,
  planId: string,
  text: string,
) {
  const conversationId = await conversationFor(patientId, doctorId);
  const message = await send(conversationId, 'doctor', staffId, text, undefined, null, null, planId);
  await realtime.publish('patient', patientId, 'message', { doctorId });
  return message;
}

export async function postPatientNotice(patientId: string, text: string) {
  const doctors = (await AppDataSource.query(
    `SELECT DISTINCT a.doctor_id AS "doctorId"
       FROM appointments a
       JOIN doctors d ON d.id = a.doctor_id AND d.deleted_at IS NULL
      WHERE a.patient_id = $1 AND a.deleted_at IS NULL`,
    [patientId],
  )) as { doctorId: string }[];
  for (const { doctorId } of doctors) {
    const conversationId = await conversationFor(patientId, doctorId);
    await send(conversationId, 'patient', null, text, undefined, null, null, null, 'record_upload');
    await realtime.publish('doctor', doctorId, 'message', { conversationId });
  }
}

export async function notifyPatient(patientId: string, doctorId: string, body: string) {
  const tokens = (await AppDataSource.query(`SELECT token FROM patient_push_tokens WHERE patient_id = $1`, [
    patientId,
  ])) as { token: string }[];
  const [doctor] = (await AppDataSource.query(`SELECT display_name AS name FROM doctors WHERE id = $1`, [
    doctorId,
  ])) as { name: string }[];
  const gone = await sendExpoPush(
    tokens.map((t) => t.token),
    { title: doctor?.name ?? 'DSM Clinic', body, data: { type: 'chat', doctorId } },
  );
  if (gone.length)
    await AppDataSource.query(`DELETE FROM patient_push_tokens WHERE token = ANY($1::text[])`, [gone]);
}

export const doctorChat = {
  async conversations(staffId: string) {
    const doctorId = await doctorOf(staffId);
    const rows = (await AppDataSource.query(
      `SELECT c.id, p.id AS "patientId", p.patient_no AS "patientNo", p.name AS "patientName", p.phone AS "patientPhone",
              c.last_message_at AS "lastMessageAt", c.last_message_preview AS "lastMessage", c.doctor_unread AS unread,
              COALESCE(c.last_message_sender = 'doctor', false) AS "lastMessageMine",
              c.doctor_pinned_at AS "pinnedAt", c.doctor_archived_at IS NOT NULL AS archived,
              c.doctor_marked_unread AS "markedUnread"
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
        WHERE c.doctor_id = $1 AND c.last_message_at IS NOT NULL AND ${VISIBLE_TO_DOCTOR}
        ORDER BY c.doctor_pinned_at DESC NULLS LAST, c.last_message_at DESC`,
      [doctorId],
    )) as {
      id: string;
      patientId: string;
      patientNo: number;
      patientName: string;
      patientPhone: string;
      lastMessageAt: Date;
      lastMessage: string | null;
      unread: number;
      lastMessageMine: boolean;
      pinnedAt: Date | null;
      archived: boolean;
      markedUnread: boolean;
    }[];
    return rows.map((r) => ({
      id: r.id,
      patient: { id: r.patientId, patientNo: r.patientNo, name: r.patientName, phone: r.patientPhone },
      lastMessage: r.lastMessage,
      lastMessageAt: r.lastMessageAt.toISOString(),
      lastMessageMine: r.lastMessageMine,
      unread: Number(r.unread),
      pinned: r.pinnedAt !== null,
      archived: r.archived,
      markedUnread: r.markedUnread && Number(r.unread) === 0,
    }));
  },

  async organize(staffId: string, conversationId: string, input: ChatOrganizeInput) {
    const conversation = await doctorConversation(staffId, conversationId);
    await withTransaction(async (em) => {
      const [current] = (await em.query(
        `SELECT doctor_pinned_at AS "pinnedAt", doctor_archived_at AS "archivedAt"
           FROM chat_conversations WHERE id = $1 FOR UPDATE`,
        [conversation.id],
      )) as { pinnedAt: Date | null; archivedAt: Date | null }[];
      if (input.pinned && !current!.pinnedAt) {
        await em.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`chat_pins:${conversation.doctorId}`]);
        const [pins] = (await em.query(
          `SELECT COUNT(*)::int AS count FROM chat_conversations c
            WHERE c.doctor_id = $1 AND c.doctor_pinned_at IS NOT NULL AND c.doctor_archived_at IS NULL
              AND ${VISIBLE_TO_DOCTOR}`,
          [conversation.doctorId],
        )) as { count: number }[];
        if ((pins?.count ?? 0) >= MAX_PINNED_CHATS)
          throw AppError.conflict(`You can pin up to ${MAX_PINNED_CHATS} chats`);
      }
      const sets: string[] = [];
      if (input.archived === true)
        sets.push('doctor_archived_at = COALESCE(doctor_archived_at, now())', 'doctor_pinned_at = NULL');
      if (input.archived === false) sets.push('doctor_archived_at = NULL');
      if (input.pinned === true && input.archived !== true)
        sets.push('doctor_pinned_at = COALESCE(doctor_pinned_at, now())', 'doctor_archived_at = NULL');
      if (input.pinned === false) sets.push('doctor_pinned_at = NULL');
      if (input.unread === true) sets.push('doctor_marked_unread = true');
      if (input.unread === false) sets.push('doctor_marked_unread = false', 'doctor_unread = 0');
      if (sets.length)
        await em.query(`UPDATE chat_conversations SET ${[...new Set(sets)].join(', ')} WHERE id = $1`, [
          conversation.id,
        ]);
    });
  },

  async unread(staffId: string) {
    const [row] = (await AppDataSource.query(
      `SELECT ${DOCTOR_UNREAD_TOTAL} AS unread FROM chat_conversations c
         JOIN doctors d ON d.id = c.doctor_id WHERE d.staff_id = $1 AND d.deleted_at IS NULL`,
      [staffId],
    )) as { unread: number }[];
    return row?.unread ?? 0;
  },

  async messages(staffId: string, conversationId: string, before?: string) {
    const conversation = await doctorConversation(staffId, conversationId);
    if (!before) {
      await AppDataSource.query(
        `UPDATE chat_conversations SET doctor_unread = 0, doctor_marked_unread = false WHERE id = $1`,
        [conversation.id],
      );
    }
    return messages(conversation.id, before, conversation.clearedAt, 'doctor');
  },

  async send(
    staffId: string,
    conversationId: string,
    body: string | null,
    file?: Express.Multer.File,
    replyToId: string | null = null,
    durationMs: number | null = null,
  ) {
    const conversation = await doctorConversation(staffId, conversationId);
    const message = await send(conversation.id, 'doctor', staffId, body, file, replyToId, durationMs);
    await realtime.publish('patient', conversation.patientId, 'message', { doctorId: conversation.doctorId });
    await notifyPatient(
      conversation.patientId,
      conversation.doctorId,
      file?.mimetype.startsWith('audio/')
        ? 'Sent you a voice message.'
        : 'You have a new message from your doctor.',
    );
    return message;
  },

  async deleteMessage(actor: Actor, conversationId: string, messageId: string) {
    const conversation = await doctorConversation(actor.userId, conversationId);
    const row = await withTransaction(async (em) => {
      const [target] = (await em.query(
        `SELECT sender, kind, deleted_at AS "deletedAt", body, file_name AS "fileName"
           FROM chat_messages WHERE id = $1 AND conversation_id = $2 FOR UPDATE`,
        [messageId, conversation.id],
      )) as {
        sender: Sender;
        kind: string | null;
        deletedAt: Date | null;
        body: string | null;
        fileName: string | null;
      }[];
      if (!target) throw AppError.notFound('Message');
      if (target.sender !== 'doctor') throw AppError.forbidden('You can delete only your own messages');
      if (target.kind === 'meeting')
        throw AppError.conflict('Cancel the video consultation instead of deleting its card');
      if (!target.deletedAt) {
        await em.query(`UPDATE chat_messages SET deleted_at = now() WHERE id = $1`, [messageId]);
        await em.query(
          `UPDATE chat_conversations c SET last_message_preview = $2
            WHERE c.id = $1 AND NOT EXISTS (
              SELECT 1 FROM chat_messages m WHERE m.conversation_id = c.id
                AND m.created_at > (SELECT created_at FROM chat_messages WHERE id = $3))`,
          [conversation.id, DELETED_PREVIEW, messageId],
        );
        const [doctor] = (await em.query(`SELECT branch_id AS "branchId" FROM doctors WHERE id = $1`, [
          conversation.doctorId,
        ])) as { branchId: string }[];
        await auditService.record(
          {
            actor,
            branchId: doctor?.branchId ?? null,
            action: 'delete',
            entity: 'chat_message',
            entityId: messageId,
            before: { conversationId: conversation.id, body: target.body, fileName: target.fileName },
          },
          em,
        );
      }
      const [full] = (await em.query(`${MESSAGE_SELECT} WHERE m.id = $1`, [messageId])) as MessageRow[];
      return full!;
    });
    await realtime.publish('patient', conversation.patientId, 'message', { doctorId: conversation.doctorId });
    await realtime.publish('doctor', conversation.doctorId, 'message', { conversationId: conversation.id });
    return toMessage(row);
  },

  async fileUrl(staffId: string, conversationId: string, messageId: string) {
    const conversation = await doctorConversation(staffId, conversationId);
    return fileUrl(conversation.id, messageId);
  },

  async realtime(staffId: string) {
    return realtime.config('doctor', await doctorOf(staffId));
  },
};

export interface AdminChatQuery {
  page: number;
  pageSize: number;
  search?: string;
  doctorId?: string;
  tag?: string;
  status: 'all' | 'awaiting_reply';
}

interface AdminConversationRow {
  id: string;
  patientId: string;
  patientNo: number;
  patientName: string;
  patientPhone: string;
  doctorId: string;
  doctorName: string;
  branchName: string | null;
  lastMessageAt: Date;
  lastMessage: string | null;
  lastSender: Sender | null;
  doctorUnread: number;
  messageCount: number;
  total: number;
}

const AWAITING_REPLY = `c.last_message_sender = 'patient'`;

const tagNameKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();

const DOCTOR_OWNS_TAG = `t.created_by = (SELECT od.staff_id FROM doctors od WHERE od.id = c.doctor_id)`;

const TAGGED_PATIENT = (param: string, doctorsOwn: boolean) => `EXISTS (
  SELECT 1 FROM appointment_tag_links tl JOIN appointment_tags t ON t.id = tl.tag_id AND t.deleted_at IS NULL
   WHERE tl.patient_id = c.patient_id AND tl.deleted_at IS NULL AND t.name_key = ${param}
     ${doctorsOwn ? `AND ${DOCTOR_OWNS_TAG}` : ''})`;

async function adminConversation(conversationId: string) {
  const [row] = (await AppDataSource.query(
    `SELECT c.id, d.branch_id AS "branchId" FROM chat_conversations c JOIN doctors d ON d.id = c.doctor_id
      WHERE c.id = $1`,
    [conversationId],
  )) as { id: string; branchId: string | null }[];
  if (!row) throw AppError.notFound('Conversation');
  return row;
}

export const adminChat = {
  async overview(doctorId?: string) {
    const [totals] = (await AppDataSource.query(
      `SELECT COUNT(*)::int AS conversations,
              COUNT(*) FILTER (WHERE ${AWAITING_REPLY})::int AS "awaitingReply",
              COUNT(DISTINCT c.patient_id)::int AS patients,
              COUNT(DISTINCT c.doctor_id)::int AS doctors
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
        WHERE c.last_message_at IS NOT NULL`,
    )) as { conversations: number; awaitingReply: number; patients: number; doctors: number }[];
    const doctors = (await AppDataSource.query(
      `SELECT d.id, d.display_name AS name, b.name AS "branchName", COUNT(*)::int AS conversations,
              COUNT(*) FILTER (WHERE ${AWAITING_REPLY})::int AS "awaitingReply"
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
         JOIN doctors d ON d.id = c.doctor_id LEFT JOIN branches b ON b.id = d.branch_id
        WHERE c.last_message_at IS NOT NULL
        GROUP BY d.id, d.display_name, b.name
        ORDER BY d.display_name`,
    )) as {
      id: string;
      name: string;
      branchName: string | null;
      conversations: number;
      awaitingReply: number;
    }[];
    const tags = (await AppDataSource.query(
      `SELECT t.name_key AS key, MIN(t.name) AS name, MIN(t.color) AS color,
              COUNT(DISTINCT c.id)::int AS conversations
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
         JOIN appointment_tag_links tl ON tl.patient_id = c.patient_id AND tl.deleted_at IS NULL
         JOIN appointment_tags t ON t.id = tl.tag_id AND t.deleted_at IS NULL
        WHERE c.last_message_at IS NOT NULL
          ${doctorId ? `AND c.doctor_id = $1 AND ${DOCTOR_OWNS_TAG}` : ''}
        GROUP BY t.name_key
        ORDER BY MIN(t.name)`,
      doctorId ? [doctorId] : [],
    )) as { key: string; name: string; color: string; conversations: number }[];
    return {
      conversations: totals?.conversations ?? 0,
      awaitingReply: totals?.awaitingReply ?? 0,
      patients: totals?.patients ?? 0,
      doctors,
      tags,
    };
  },

  async conversations(query: AdminChatQuery) {
    const params: unknown[] = [];
    const where = ['c.last_message_at IS NOT NULL'];
    if (query.doctorId) {
      params.push(query.doctorId);
      where.push(`c.doctor_id = $${params.length}`);
    }
    if (query.status === 'awaiting_reply') where.push(AWAITING_REPLY);
    if (query.tag) {
      params.push(tagNameKey(query.tag));
      where.push(TAGGED_PATIENT(`$${params.length}`, Boolean(query.doctorId)));
    }
    const term = query.search?.trim();
    if (term) {
      params.push(`%${escapeLike(term)}%`);
      const like = `$${params.length}`;
      params.push(term.replace(/^(#|P-?)/i, ''));
      where.push(
        `(p.name ILIKE ${like} OR p.phone ILIKE ${like} OR d.display_name ILIKE ${like} OR p.patient_no::text = $${params.length})`,
      );
    }
    params.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = (await AppDataSource.query(
      `SELECT c.id, p.id AS "patientId", p.patient_no AS "patientNo", p.name AS "patientName",
              p.phone AS "patientPhone", d.id AS "doctorId", d.display_name AS "doctorName", b.name AS "branchName",
              c.last_message_at AS "lastMessageAt", c.last_message_preview AS "lastMessage",
              c.last_message_sender AS "lastSender", c.doctor_unread AS "doctorUnread",
              (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id)::int AS "messageCount",
              COUNT(*) OVER ()::int AS total
         FROM chat_conversations c JOIN patients p ON p.id = c.patient_id AND p.deleted_at IS NULL
         JOIN doctors d ON d.id = c.doctor_id LEFT JOIN branches b ON b.id = d.branch_id
        WHERE ${where.join(' AND ')}
        ORDER BY c.last_message_at DESC, c.id
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    )) as AdminConversationRow[];
    return {
      items: rows.map((r) => ({
        id: r.id,
        patient: { id: r.patientId, patientNo: r.patientNo, name: r.patientName, phone: r.patientPhone },
        doctor: { id: r.doctorId, name: r.doctorName, branchName: r.branchName },
        lastMessage: r.lastMessage,
        lastMessageAt: r.lastMessageAt.toISOString(),
        lastSender: r.lastSender,
        awaitingReply: r.lastSender === 'patient',
        doctorUnread: Number(r.doctorUnread),
        messageCount: r.messageCount,
      })),
      total: rows[0]?.total ?? 0,
    };
  },

  async messages(actor: Actor, conversationId: string, before?: string) {
    const conversation = await adminConversation(conversationId);
    if (!before)
      await auditService.record({
        actor,
        branchId: conversation.branchId,
        action: 'view',
        entity: 'chat_conversation',
        entityId: conversation.id,
      });
    return messages(conversation.id, before, null, { adminId: actor.userId });
  },

  async send(
    actor: Actor,
    conversationId: string,
    body: string | null,
    file?: Express.Multer.File,
    replyToId: string | null = null,
    durationMs: number | null = null,
  ) {
    const [conversation] = (await AppDataSource.query(
      `SELECT c.id, c.patient_id AS "patientId", c.doctor_id AS "doctorId", d.branch_id AS "branchId"
         FROM chat_conversations c JOIN doctors d ON d.id = c.doctor_id WHERE c.id = $1`,
      [conversationId],
    )) as { id: string; patientId: string; doctorId: string; branchId: string | null }[];
    if (!conversation) throw AppError.notFound('Conversation');
    const message = await send(conversation.id, 'doctor', actor.userId, body, file, replyToId, durationMs);
    await auditService.record({
      actor,
      branchId: conversation.branchId,
      action: 'create',
      entity: 'chat_message',
      entityId: message.id,
      after: { conversationId: conversation.id, body: message.body, fileName: message.file?.name ?? null },
    });
    await realtime.publish('patient', conversation.patientId, 'message', { doctorId: conversation.doctorId });
    await realtime.publish('doctor', conversation.doctorId, 'message', { conversationId: conversation.id });
    await notifyPatient(
      conversation.patientId,
      conversation.doctorId,
      file?.mimetype.startsWith('audio/')
        ? 'Sent you a voice message.'
        : 'You have a new message from your doctor.',
    );
    return { ...message, fromAdmin: true, mine: true };
  },

  async fileUrl(conversationId: string, messageId: string) {
    const conversation = await adminConversation(conversationId);
    return fileUrl(conversation.id, messageId);
  },
};
