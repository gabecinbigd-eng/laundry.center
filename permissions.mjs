export const teamRoles = ['staff', 'accountant', 'manager'];
export const accountRoles = ['guest', ...teamRoles, 'owner'];
export const canManageUsers = user => Boolean(user?.is_admin || user?.role === 'owner');
export const canViewParts = user => Boolean(user?.is_admin || (user?.role && user.role !== 'guest' && user.paid_workspace !== 0));
export const canOperate = user => Boolean(user?.is_admin ||
  (user?.paid_workspace !== 0 && ['owner','manager','staff','technician','engineer'].includes(user?.role)));
export const canManageLocations = user => Boolean(user?.is_admin || (user?.paid_workspace !== 0 && ['owner','manager'].includes(user?.role)));
export const canEditPurchases = user => Boolean(user?.is_admin || user?.role === 'owner');
export const canViewPurchases = user => canEditPurchases(user) ||
  Boolean(user?.role === 'accountant' && canViewParts(user));
