import { Routes } from "@angular/router";
import { AccessPageComponent } from "./access/access-page.component";
import { AccessStatusPageComponent } from "./access/access-status-page.component";

export const PORTAL_ACCESS_ROUTES: Routes = [
  { path: "workspaces", component: AccessPageComponent, data: { chooseWorkspace: true }, title: "Mis espacios | Nexa Buyer" },
  { path: "access", component: AccessPageComponent },
  { path: "access/denied", component: AccessStatusPageComponent },
  { path: "access/unavailable", component: AccessStatusPageComponent },
  {
    path: "forgot-password",
    title: "Recuperar contraseña | Nexa Buyer",
    loadComponent: () => import("./access/password-recovery-page.component")
      .then((module) => module.PasswordRecoveryPageComponent),
  },
  {
    path: "reset-password",
    title: "Crear nueva contraseña | Nexa Buyer",
    data: { reset: true },
    loadComponent: () => import("./access/password-recovery-page.component")
      .then((module) => module.PasswordRecoveryPageComponent),
  },
];
