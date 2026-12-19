import { type Role } from '../lib/permissions';

declare global {
  namespace Express {
    interface AuthContext {
      userId: string;
      role: Role;
      branchId: string | null;
      isSuperAdmin: boolean;
      canBookAllBranches?: boolean;
      canBookAppointments?: boolean;
      worksInEveryBranch?: boolean;
      sessionId?: string | null;
    }

    interface Request {
      id: string;
      auth?: AuthContext;
      patient?: { patientId: string; sessionId: string };
      branchId?: string | null;
      bookingElsewhere?: boolean;
      valid: { body?: unknown; query?: unknown; params?: unknown };
    }
  }
}

export {};
