"use client";
import { createContext, useContext } from "react";
import { Role } from "@prisma/client";
import { canCreateBillingException, hasAdminPermission, mayExport, type AdminModule, type PermissionIdentity } from "./permissions";
export const PermissionContext = createContext<PermissionIdentity>({ role: Role.SUPER_ADMIN });
/** Presentation only. The server independently authorizes every operation. */
export function useAdminPermission(module: AdminModule, action = "read") {
  const identity = useContext(PermissionContext);
  return identity.role !== Role.CUSTOM_ADMIN || hasAdminPermission(identity, module, action);
}
/** Presentation only (every export route re-checks): administrators, with the module's own export grant where it has one. Never SO / RM. */
export function useCanExport(module?: AdminModule) {
  const identity = useContext(PermissionContext);
  return mayExport(identity) && (!module || identity.role !== Role.CUSTOM_ADMIN || hasAdminPermission(identity, module, "export"));
}
/** Presentation only (the API re-checks on every request): may this user open the Create-a-Billing-Exception action? Unlike `useAdminPermission` it is false for SO / RM. */
export function useCanCreateBillingException() {
  return canCreateBillingException(useContext(PermissionContext));
}
