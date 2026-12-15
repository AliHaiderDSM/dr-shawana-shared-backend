import { region } from '../config/region';

export const ROLES = [
  'super_admin',
  'branch_admin',
  'accountant',
  'doctor',
  'front_desk',
  'team_manager',
  'sales',
  'payment_approver',
  'pharmacy',
  'store_keeper',
  'delivery_print',
  'dispatcher',
  'warehouse_keeper',
  'lab_officer',
] as const;

export type Role = (typeof ROLES)[number];
export type BranchRole = Exclude<Role, 'super_admin'>;

export const BRANCH_ROLES = ROLES.filter((r): r is BranchRole => r !== 'super_admin');

export const DISPATCH_ROLES: readonly Role[] = [
  'branch_admin',
  'store_keeper',
  'delivery_print',
  'dispatcher',
];

export const WAREHOUSE_ROLES: readonly Role[] = ['warehouse_keeper', 'lab_officer'];

export const ROLES_CREATABLE_BY_BRANCH_ADMIN = BRANCH_ROLES.filter(
  (r) => r !== 'branch_admin' && r !== 'warehouse_keeper' && r !== 'lab_officer',
);

export const PLATFORM_MODULES = ['branches', 'company', 'announcements', 'appVersion'] as const;

export const BRANCH_MODULES = [
  'dashboard',
  'staff',
  'doctors',
  'patients',
  'appointments',
  'appointmentPayments',
  'appointmentTags',
  'consultations',
  'prescriptions',
  'sales',
  'salePayments',
  'discountRequests',
  'returns',
  'deliveryReport',
  'categories',
  'products',
  'suppliers',
  'stock',
  'inventoryReport',
  'materials',
  'materialCategories',
  'recipes',
  'labTransfers',
  'production',
  'finishedGoods',
  'materialReport',
  'accounts',
  'journal',
  'expenses',
  'reports',
] as const;

export type Module = (typeof PLATFORM_MODULES)[number] | (typeof BRANCH_MODULES)[number];
export const ACTIONS = ['view', 'create', 'update', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];
export type Permission = `${Module}.${Action}`;

type Grants = Partial<Record<Module, readonly Action[]>>;

const FULL = ACTIONS;
const VIEW = ['view'] as const;
const VIEW_CREATE = ['view', 'create'] as const;
const VIEW_CREATE_UPDATE = ['view', 'create', 'update'] as const;

const grantAll = (modules: readonly Module[], actions: readonly Action[]): Grants =>
  Object.fromEntries(modules.map((m) => [m, actions]));

const teamManagerGrants: Grants = {
  dashboard: VIEW,
  patients: FULL,
  appointments: FULL,
  appointmentPayments: FULL,
  consultations: VIEW_CREATE_UPDATE,
  sales: FULL,
  discountRequests: VIEW,
  returns: VIEW_CREATE,
  products: VIEW,
  inventoryReport: VIEW,
  reports: VIEW,
};

const CATALOG_MODULES: readonly Module[] = ['categories', 'products', 'suppliers'];

const MANUFACTURING_MODULES: readonly Module[] = [
  'materials',
  'materialCategories',
  'recipes',
  'labTransfers',
  'production',
  'finishedGoods',
  'materialReport',
];
const CLINIC_BRANCH_MODULES = BRANCH_MODULES.filter((m) => !MANUFACTURING_MODULES.includes(m));

const MATRIX: Record<Role, Grants> = {
  super_admin: grantAll([...PLATFORM_MODULES, ...BRANCH_MODULES], FULL),
  branch_admin: {
    ...grantAll(CLINIC_BRANCH_MODULES, FULL),
    ...grantAll(CATALOG_MODULES, VIEW),
  },
  accountant: {
    ...grantAll(
      CLINIC_BRANCH_MODULES.filter((m) => m !== 'staff' && m !== 'appointmentTags'),
      VIEW_CREATE,
    ),
    ...grantAll(CATALOG_MODULES, VIEW),
    salePayments: ['view', 'update'],
  },
  doctor: {
    dashboard: VIEW,
    patients: FULL,
    appointments: FULL,
    appointmentPayments: FULL,
    appointmentTags: FULL,
    consultations: VIEW_CREATE_UPDATE,
    prescriptions: VIEW_CREATE_UPDATE,
    reports: VIEW,
  },
  front_desk: {
    dashboard: VIEW,
    patients: FULL,
    appointments: FULL,
    appointmentPayments: FULL,
    appointmentTags: FULL,
    consultations: VIEW_CREATE_UPDATE,
    prescriptions: VIEW_CREATE_UPDATE,
    reports: VIEW,
  },
  team_manager: teamManagerGrants,
  sales: {
    dashboard: VIEW,
    patients: VIEW_CREATE_UPDATE,
    sales: FULL,
    discountRequests: VIEW,
    returns: VIEW_CREATE,
    products: VIEW,
    inventoryReport: VIEW,
    reports: VIEW,
  },
  payment_approver: {
    dashboard: VIEW,
    appointments: VIEW,
    appointmentPayments: VIEW,
    sales: VIEW,
    salePayments: ['view', 'update'],
    reports: VIEW,
  },
  pharmacy: {
    dashboard: VIEW,
    returns: ['view', 'update'],
    stock: VIEW_CREATE_UPDATE,
    inventoryReport: VIEW,
    materials: VIEW,
    materialCategories: VIEW_CREATE_UPDATE,
    labTransfers: VIEW,
    production: VIEW_CREATE_UPDATE,
    recipes: VIEW_CREATE_UPDATE,
    finishedGoods: VIEW,
    materialReport: VIEW,
    products: VIEW,
    suppliers: VIEW,
  },
  store_keeper: {
    dashboard: VIEW,
    returns: ['view', 'update'],
    materials: VIEW_CREATE_UPDATE,
    materialCategories: VIEW_CREATE_UPDATE,
    recipes: VIEW_CREATE_UPDATE,
    labTransfers: VIEW_CREATE_UPDATE,
    production: VIEW,
    finishedGoods: VIEW,
    materialReport: VIEW,
    stock: VIEW_CREATE_UPDATE,
    inventoryReport: VIEW,
    products: VIEW,
    suppliers: VIEW,
  },
  delivery_print: {
    dashboard: VIEW,
    deliveryReport: VIEW,
  },
  dispatcher: {
    dashboard: VIEW,
    sales: ['view', 'update'],
    deliveryReport: VIEW,
    returns: ['view', 'update'],
    stock: VIEW,
    inventoryReport: VIEW,
    products: VIEW,
  },
  warehouse_keeper: {
    dashboard: VIEW,
    sales: VIEW,
    reports: VIEW,
    stock: VIEW_CREATE,
    inventoryReport: VIEW,
    products: VIEW,
    suppliers: VIEW,
    materials: VIEW_CREATE_UPDATE,
    materialCategories: VIEW_CREATE_UPDATE,
    labTransfers: VIEW_CREATE_UPDATE,
    recipes: VIEW_CREATE_UPDATE,
    finishedGoods: VIEW,
    materialReport: VIEW,
  },
  lab_officer: {
    stock: VIEW_CREATE,
    inventoryReport: VIEW,
    products: VIEW,
    suppliers: VIEW_CREATE,
  },
};

const ONE_BRANCH_EMPLOYEE: Grants = {
  dashboard: VIEW,
  patients: VIEW_CREATE_UPDATE,
  sales: FULL,
  discountRequests: VIEW,
  returns: VIEW_CREATE_UPDATE,
  categories: VIEW,
  products: VIEW,
  suppliers: VIEW,
  stock: VIEW_CREATE,
  inventoryReport: VIEW,
  reports: VIEW,
};

export const STAFF_ROLES: readonly BranchRole[] = region.clinic ? BRANCH_ROLES : ['sales'];

const grantsOf = (role: Role) => (role === 'sales' && !region.clinic ? ONE_BRANCH_EMPLOYEE : MATRIX[role]);

const CLINICAL_MODULES: readonly Module[] = [
  'doctors',
  'appointments',
  'appointmentPayments',
  'appointmentTags',
  'consultations',
  'prescriptions',
];

export const MODULES_OFF_IN_REGION: readonly Module[] = region.clinic
  ? []
  : [...CLINICAL_MODULES, ...MANUFACTURING_MODULES];

function expand(grants: Grants): ReadonlySet<Permission> {
  const permissions = new Set<Permission>();
  for (const [module, actions] of Object.entries(grants)) {
    if (MODULES_OFF_IN_REGION.includes(module as Module)) continue;
    for (const action of actions ?? []) permissions.add(`${module}.${action}` as Permission);
  }
  return permissions;
}

const PERMISSIONS_BY_ROLE = new Map<Role, ReadonlySet<Permission>>(
  ROLES.map((role) => [role, expand(grantsOf(role))]),
);

export function permissionsFor(role: Role): Permission[] {
  return [...(PERMISSIONS_BY_ROLE.get(role) ?? [])].sort();
}

export function hasPermission(role: Role, permission: Permission): boolean {
  return PERMISSIONS_BY_ROLE.get(role)?.has(permission) ?? false;
}

export function canManageRole(actorRole: Role, targetRole: Role): boolean {
  if (actorRole === 'super_admin') return targetRole !== 'super_admin';
  if (actorRole === 'branch_admin') return (ROLES_CREATABLE_BY_BRANCH_ADMIN as Role[]).includes(targetRole);
  return false;
}

export const REPLACEMENT_ROLES: readonly BranchRole[] = region.clinic
  ? ['branch_admin', 'dispatcher']
  : ['branch_admin', 'dispatcher', 'sales'];

export const canSendStockOut = (role: Role) =>
  hasPermission(role, 'stock.create') && (region.clinic || role !== 'sales');

export const canReportWriteOffs = (role: Role) =>
  role === 'dispatcher' || role === 'warehouse_keeper' || hasPermission(role, 'stock.update');
