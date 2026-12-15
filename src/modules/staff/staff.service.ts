import { randomUUID } from 'node:crypto';
import { type EntityManager } from 'typeorm';
import { withTransaction } from '../../database/transaction';
import { type Actor } from '../../lib/actor';
import { AppError } from '../../lib/errors';
import {
  canManageRole,
  DISPATCH_ROLES,
  STAFF_ROLES,
  WAREHOUSE_ROLES,
  type Role,
} from '../../lib/permissions';
import { assertDoctorPhoneFree } from './doctor-phone';
import { auditService } from '../audit/audit.service';
import { branchesRepository } from '../branches/branches.repository';
import { Doctor } from '../doctors/doctor.entity';
import { ALL_BRANCH_BOOKING_BRANCH_CODE, type StaffProfile, type StaffStatus } from './staff-profile.entity';
import { staffAccounts } from './staff-accounts';
import { staffRepository, type StaffListQuery } from './staff.repository';
import { type UpdateStaffInput } from './staff.schemas';

export interface NewStaffAccount {
  role: Role;
  firstName: string;
  lastName: string;
  email: string;
  username: string;
  password: string;
  phone?: string | null;
  gender?: StaffProfile['gender'];
  designation?: string | null;
}

export function toStaffDto(profile: StaffProfile) {
  return {
    id: profile.id,
    branchId: profile.branchId,
    role: profile.role,
    firstName: profile.firstName,
    lastName: profile.lastName,
    email: profile.email,
    username: profile.username,
    phone: profile.phone,
    gender: profile.gender,
    designation: profile.designation,
    branch: profile.branch
      ? {
          id: profile.branch.id,
          name: profile.branch.name,
          code: profile.branch.code,
          kind: profile.branch.kind,
        }
      : null,
    avatarPath: profile.avatarPath,
    status: profile.status,
    mustChangePassword: profile.mustChangePassword,
    canBookAllBranches: profile.canBookAllBranches,
    canBookAppointments: profile.canBookAppointments,
    lastLoginAt: profile.lastLoginAt,
    createdAt: profile.createdAt,
    updatedAt: profile.updatedAt,
  };
}

async function isAllBranchBookingBranch(branchId: string, manager: EntityManager) {
  const rows = (await manager.query(`SELECT 1 FROM branches WHERE id = $1 AND code = $2`, [
    branchId,
    ALL_BRANCH_BOOKING_BRANCH_CODE,
  ])) as unknown[];
  return rows.length > 0;
}

export function assertCanManage(actor: Actor, role: Role) {
  if (!canManageRole(actor.role, role)) {
    throw AppError.forbidden(`You cannot manage staff with the ${role} role`);
  }
}

function assertRoleFitsBranch(kind: string, role: Role) {
  if (!(STAFF_ROLES as readonly Role[]).includes(role)) {
    throw AppError.unprocessable('This role is not used in this system');
  }
  if (kind === 'warehouse' && !WAREHOUSE_ROLES.includes(role)) {
    throw AppError.conflict(
      'The Super Admin stock has only Warehouse Keepers and Lab Officers. The Super Admin runs it.',
    );
  }
  if (kind !== 'warehouse' && WAREHOUSE_ROLES.includes(role)) {
    throw AppError.unprocessable('Warehouse Keepers and Lab Officers work only at the Super Admin stock');
  }
  if (kind !== 'dispatch' && (role === 'store_keeper' || role === 'dispatcher')) {
    throw AppError.unprocessable(
      `${role === 'dispatcher' ? 'A Dispatcher' : 'A Store Keeper'} works only in the Dispatch Department`,
    );
  }
  if (kind === 'dispatch' && !DISPATCH_ROLES.includes(role)) {
    throw AppError.unprocessable(
      'The Dispatch Department has only these roles: Branch Admin, Store Keeper, Delivery Print and Dispatcher',
    );
  }
}

function assertNotSelf(actor: Actor, profile: StaffProfile) {
  if (actor.userId === profile.id) throw AppError.forbidden('You cannot change your own account here');
}

async function ensureBranchExists(branchId: string, manager?: EntityManager) {
  const branch = await branchesRepository.findById(branchId, manager);
  if (!branch) throw AppError.notFound('Branch');
  return branch;
}

async function assertUnique(email: string, username: string, excludeId?: string) {
  const conflicts = await staffRepository.findConflicts(email, username, excludeId);
  if (conflicts.some((c) => c.email === email)) throw AppError.conflict('Email is already in use');
  if (conflicts.some((c) => c.username === username)) throw AppError.conflict('Username is already taken');
}

async function ensureDoctorProfile(manager: EntityManager, actor: Actor, profile: StaffProfile) {
  if (profile.role !== 'doctor' || !profile.branchId) return;
  const doctors = manager.getRepository(Doctor);
  if (await doctors.findOneBy({ staffId: profile.id })) return;
  const doctor = await doctors.save(
    doctors.create({
      branchId: profile.branchId,
      staffId: profile.id,
      displayName: `${profile.firstName} ${profile.lastName}`.trim(),
      phone: profile.phone,
      email: profile.email,
      createdBy: actor.userId,
    }),
  );
  await auditService.record(
    {
      actor,
      branchId: profile.branchId,
      action: 'create',
      entity: 'doctor',
      entityId: doctor.id,
      after: { staffId: profile.id, displayName: doctor.displayName },
    },
    manager,
  );
}

export async function getInBranch(branchId: string, id: string, manager?: EntityManager) {
  const profile = await staffRepository.findInBranch(branchId, id, manager);
  if (!profile) throw AppError.notFound('Staff member');
  return profile;
}

export const staffService = {
  async createAccount(
    actor: Actor | null,
    branchId: string | null,
    input: NewStaffAccount,
    afterInsert?: (manager: EntityManager, profile: StaffProfile) => Promise<void>,
  ) {
    await assertUnique(input.email, input.username);
    if (input.role === 'doctor') await assertDoctorPhoneFree(input.phone);
    const userId = randomUUID();
    const passwordHash = await staffAccounts.hashPassword(input.password);
    return withTransaction(async (em) => {
      const profile = await staffRepository.insert(
        {
          id: userId,
          branchId,
          role: input.role,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          username: input.username,
          phone: input.phone ?? null,
          gender: input.gender ?? null,
          designation: input.designation ?? null,
          status: 'active',
          mustChangePassword: true,
          createdBy: actor?.userId ?? null,
        },
        em,
      );
      await staffAccounts.saveHash(profile.id, passwordHash, em);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'create',
          entity: 'staff',
          entityId: profile.id,
          after: toStaffDto(profile),
        },
        em,
      );
      await afterInsert?.(em, profile);
      return profile;
    });
  },

  async create(actor: Actor, branchId: string, input: NewStaffAccount) {
    assertCanManage(actor, input.role);
    const branch = await ensureBranchExists(branchId);
    assertRoleFitsBranch(branch.kind, input.role);
    return toStaffDto(
      await this.createAccount(actor, branchId, input, (em, profile) =>
        ensureDoctorProfile(em, actor, profile),
      ),
    );
  },

  async list(branchId: string | null, query: StaffListQuery) {
    if (branchId) await ensureBranchExists(branchId);
    const { items, meta } = await staffRepository.listInBranch(branchId, query);
    return { items: items.map(toStaffDto), meta };
  },

  async get(branchId: string, id: string) {
    return toStaffDto(await getInBranch(branchId, id));
  },

  async update(actor: Actor, branchId: string, id: string, input: UpdateStaffInput) {
    return withTransaction(async (em) => {
      const profile = await getInBranch(branchId, id, em);
      assertNotSelf(actor, profile);
      assertCanManage(actor, profile.role);
      if (input.canBookAllBranches !== undefined && !actor.isSuperAdmin)
        throw AppError.forbidden('Only the Super Admin can allow booking for every branch');
      if (input.canBookAllBranches && !(await isAllBranchBookingBranch(branchId, em)))
        throw AppError.badRequest('Only Lahore branch employees can book appointments for every branch');
      if (input.role) {
        assertCanManage(actor, input.role);
        const branch = await ensureBranchExists(branchId, em);
        assertRoleFitsBranch(branch.kind, input.role);
      }

      const email = input.email ?? profile.email;
      const username = input.username ?? profile.username;
      if (email !== profile.email || username !== profile.username) await assertUnique(email, username, id);
      const role = input.role ?? profile.role;
      const phone = input.phone !== undefined ? input.phone : profile.phone;
      if (role === 'doctor' && (role !== profile.role || phone !== profile.phone))
        await assertDoctorPhoneFree(phone, id, em);

      const before = toStaffDto(profile);
      Object.assign(profile, input, { updatedBy: actor.userId });
      const saved = await staffRepository.save(profile, em);
      await ensureDoctorProfile(em, actor, saved);
      await auditService.record(
        {
          actor,
          branchId,
          action: 'update',
          entity: 'staff',
          entityId: id,
          before,
          after: toStaffDto(saved),
        },
        em,
      );
      return toStaffDto(saved);
    });
  },

  async resetPassword(actor: Actor, branchId: string, id: string, password: string) {
    const passwordHash = await staffAccounts.hashPassword(password);
    const result = await withTransaction(async (em) => {
      const profile = await getInBranch(branchId, id, em);
      assertNotSelf(actor, profile);
      assertCanManage(actor, profile.role);
      profile.mustChangePassword = true;
      profile.updatedBy = actor.userId;
      const saved = await staffRepository.save(profile, em);
      await auditService.record(
        { actor, branchId, action: 'reset_password', entity: 'staff', entityId: id },
        em,
      );
      await staffAccounts.saveHash(id, passwordHash, em);
      await staffAccounts.endSessions(id, 'password_reset', em);
      return toStaffDto(saved);
    });
    return result;
  },

  async setStatus(actor: Actor, branchId: string, id: string, status: StaffStatus) {
    return withTransaction(async (em) => {
      const profile = await getInBranch(branchId, id, em);
      assertNotSelf(actor, profile);
      assertCanManage(actor, profile.role);
      if (profile.status === status) return toStaffDto(profile);

      const before = toStaffDto(profile);
      profile.status = status;
      profile.updatedBy = actor.userId;
      const saved = await staffRepository.save(profile, em);
      await auditService.record(
        {
          actor,
          branchId,
          action: status === 'active' ? 'activate' : 'deactivate',
          entity: 'staff',
          entityId: id,
          before,
          after: toStaffDto(saved),
        },
        em,
      );
      if (status === 'inactive') await staffAccounts.endSessions(id, 'deactivated', em);
      return toStaffDto(saved);
    });
  },

  async remove(actor: Actor, branchId: string, id: string) {
    await withTransaction(async (em) => {
      const profile = await getInBranch(branchId, id, em);
      assertNotSelf(actor, profile);
      assertCanManage(actor, profile.role);
      await staffRepository.softDelete(profile, actor.userId, em);
      await auditService.record(
        { actor, branchId, action: 'delete', entity: 'staff', entityId: id, before: toStaffDto(profile) },
        em,
      );
      await staffAccounts.endSessions(id, 'deleted', em);
    });
  },
};
