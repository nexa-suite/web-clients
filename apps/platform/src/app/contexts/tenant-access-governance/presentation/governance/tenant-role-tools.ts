import type { RoleToolSettings } from "@nexa/api";
import { PERMISSION_LABELS } from "./tenant-permission-labels";

export const roleLabels: Readonly<Record<string, string>> = {
  COMPANY_OWNER: "Dirección",
  TENANT_ADMIN: "Administración técnica",
  BUSINESS_OPERATIONS_MANAGER: "Gestión de operaciones",
  SALES: "Ventas",
  WAREHOUSE: "Almacén",
  DISPATCH: "Despacho",
};

export function checkedRoleTools(settings: RoleToolSettings | null): RoleToolSettings {
  if (!settings || !Number.isSafeInteger(settings.version) || settings.version < 0 || !Array.isArray(settings.tools)) {
    throw new Error("Invalid role tool settings");
  }
  const seen = new Set<string>();
  for (const tool of settings.tools) {
    if (!tool || typeof tool.enabled !== "boolean" || !Object.hasOwn(roleLabels, tool.role)
        || !Object.hasOwn(PERMISSION_LABELS, tool.permission)) {
      throw new Error("Unrecognized role tool");
    }
    const key = tool.role + "/" + tool.permission;
    if (seen.has(key)) throw new Error("Duplicate role tool");
    seen.add(key);
  }
  return settings;
}
