export type NexaSurface = 'PLATFORM' | 'PORTAL';

export const NEXA_AUTH_API_PATHS = {
  workspacePreview: '/auth/workspace-previews',
  passwordResetRequest: '/auth/password-reset-requests',
  passwordReset: '/auth/password-resets',
  invitationAcceptance: '/organization-invitation-acceptances',
  csrfToken: '/authentication/csrf',
  signIn: '/authentication/sign-in',
  browserIdentitySignIn: '/authentication/browser-identity-sign-in',
  browserContextSelection: '/authentication/browser-access-context-selections',
  refresh: '/authentication/refresh',
  signOut: '/authentication/sign-out',
  session: '/session',
  accessContexts: '/me/access-contexts',
  accessContextSelections: '/me/access-context-selections',
} as const;

export interface CsrfTokenResponse {
  token: string;
}

export interface WorkspacePreviewRequest {
  workspaceSlug: string;
}

export interface WorkspacePreviewResponse {
  recognized?: boolean;
  displayName?: string;
  workspaceUrl?: string;
  logoUrl?: string;
  loginAvailable?: boolean;
}

export interface PasswordResetRequest {
  email: string;
  surface: NexaSurface;
}

export interface PasswordResetResponse {
  message: string;
}

export interface PasswordResetSubmission {
  token: string;
  newPassword: string;
}

export interface WorkforceInvitationAcceptance {
  token: string;
  password: string;
}

export interface RefreshRequestHeaders {
  'X-Nexa-Surface': NexaSurface;
}

export interface SignOutRequestHeaders {
  'X-Nexa-Surface'?: NexaSurface;
}

export interface SessionRequestHeaders {
  Authorization: string;
}

export interface SignInRequest {
  identifier: string;
  password: string;
  workspaceSlug: string;
  surface: NexaSurface;
}

export interface AuthenticationResponse {
  accessToken?: string;
  tokenType?: string;
  expiresIn?: number;
  session?: SessionContext;
}

export interface SessionContext {
  userId?: string;
  displayName?: string;
  email?: string;
  preferredLanguage?: string;
  tenantId?: string;
  tenantSlug?: string;
  workspaceId?: string;
  workspaceSlug?: string;
  membershipId?: string;
  roles?: readonly string[];
  permissions?: readonly string[];
  roleDefinitionIds?: readonly string[];
  authorizationVersion?: number;
  surface?: string;
}

export interface SessionResponse {
  user?: SessionUser;
  tenant?: TenantContext;
  workspace?: WorkspaceContext;
  membership?: MembershipContext;
  surface?: string;
}

export interface SessionUser {
  userId?: string;
  displayName?: string;
  email?: string;
  preferredLanguage?: string;
}

export interface TenantContext {
  tenantId?: string;
  tenantName?: string;
  tenantSlug?: string;
}

export interface WorkspaceContext {
  workspaceId?: string;
  workspaceName?: string;
  workspaceSlug?: string;
}

export interface MembershipContext {
  membershipId?: string;
  roles?: readonly string[];
  permissions?: readonly string[];
  roleDefinitionIds?: readonly string[];
  authorizationVersion?: number;
}

export interface AccessContextResponse {
  membershipId: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSlug: string;
}

export interface AccessContextsResponse {
  accessContexts: readonly AccessContextResponse[];
}

export interface SelectAccessContextRequest {
  membershipId: string;
}

export type IdentitySignInCredentials = Omit<SignInRequest, 'workspaceSlug' | 'surface'>;

export type BrowserIdentitySignInResponse =
  | { outcome: 'SESSION_ESTABLISHED'; session: AuthenticationResponse; accessContexts: readonly AccessContextResponse[] }
  | { outcome: 'CONTEXT_SELECTION_REQUIRED'; session: null; accessContexts: readonly AccessContextResponse[] }
  | { outcome: 'NO_WORK_CONTEXT'; session: null; accessContexts: readonly AccessContextResponse[] };

export type BrowserSignInResult =
  | { outcome: 'SESSION_ESTABLISHED'; session: SessionResponse }
  | { outcome: 'CONTEXT_SELECTION_REQUIRED'; accessContexts: readonly AccessContextResponse[] }
  | { outcome: 'NO_WORK_CONTEXT' };
