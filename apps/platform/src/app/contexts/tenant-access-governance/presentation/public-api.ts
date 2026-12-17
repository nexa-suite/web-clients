export { PLATFORM_ACCESS_ROUTES } from "./access/access.routes";
export {
  PLATFORM_TENANT_GOVERNANCE_ROUTES,
} from "./governance/tenant-access-governance.routes";
export const loadPlatformActiveContext = () =>
  import("./access/platform-active-context.component").then(
    (module) => module.PlatformActiveContextComponent,
  );

export const loadPlatformShellSessionWrapper = () =>
  import("./platform-shell-session-wrapper.component").then(
    (module) => module.PlatformShellSessionWrapperComponent,
  );

export {
  requirePlatformAuthentication,
  requirePlatformAuthenticationForChild,
} from "./platform-authentication.guard";

export { PLATFORM_ORGANIZATION_REGISTRATION_ROUTES } from './registration/organization-registration.routes';
export { PLATFORM_OWN_PROFILE_ROUTES } from "./own-profile.routes";
