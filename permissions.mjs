import { activeAccount } from './user-subscriptions.mjs';
import { workspaceWide } from './location-access.mjs';
export const teamRoles = ['staff','accounting','manager'];
export const accountRoles = ['guest', ...teamRoles, 'owner'];
export const canManageBilling = user => Boolean(user?.role === 'owner' && user.email_verified_at && workspaceWide(user) && activeAccount(user));
const paid = user => user?.paid_workspace !== 0 && activeAccount(user);
export const canManageUsers = user => Boolean(user?.is_admin || (user?.role === 'owner' && paid(user)));
export const canViewParts = user => Boolean(user?.is_admin ||
  (paid(user) && ['owner','staff','accounting','accountant','manager','technician','engineer','catalog_manager'].includes(user?.role)));
export const canOperate = user => Boolean(user?.is_admin ||
  (paid(user) && ['owner','manager','staff','technician','engineer'].includes(user?.role)));
export const canManageLocations = user => Boolean(user?.is_admin || (paid(user) && ['owner','manager'].includes(user?.role)));
export const canEditPurchases = user => Boolean(user?.is_admin || (paid(user) && user?.role === 'owner'));
export const canViewPurchases = user => canEditPurchases(user) ||
  Boolean(['accounting','accountant'].includes(user?.role) && canViewParts(user));

export const staffSeatRole = role => ['staff','manager','technician','engineer','catalog_manager'].includes(role);
export const permitsStaffSeat = (workspace, occupied, previousRole, newRole) =>
  !staffSeatRole(newRole) || staffSeatRole(previousRole) || workspace.plan_status === 'legacy' ||
  (workspace.plan_status === 'active' && workspace.setup_paid === 1 && occupied < workspace.staff_seats);

export const canViewScorecard = canOperate;
export const canManageScorecard = user => Boolean(user?.is_admin || (paid(user) && user?.role === 'owner'));
export const canCompleteStoreChecklist = (user,assignment) => canViewScorecard(user) &&
  assignment.assigned_to===user.id && !assignment.completed_at && !assignment.canceled_at;

export const canAccessFinance = user => Boolean(user?.is_admin ||
  (paid(user) && ['owner','accounting','accountant'].includes(user?.role)));
export const canConfigureFinance = user => Boolean(user?.is_admin || (paid(user) && user?.role==='owner'));

export const canOperateServices = canOperate;
export const canConfigureServices = user => Boolean(user?.is_admin || (paid(user) && user?.role==='owner'));

export const canManageGroupPurchases = user=>canConfigureFinance(user) && workspaceWide(user);
export const canManageDocumentVault = user => Boolean(user?.is_admin || (paid(user) && user?.role==='owner'));

export const canViewMerchantPayments = canAccessFinance;
export const canManageMerchantPayments = user => Boolean(user?.is_admin ||
  (paid(user) && user?.role==='owner' && user.email_verified_at && workspaceWide(user)));
