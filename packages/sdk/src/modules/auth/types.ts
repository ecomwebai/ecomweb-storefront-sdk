/** Mirrors AuthTokensResult in customer-auth. Nullable by design: register
 *  returns an empty result so a new email and an existing one look identical. */
export interface AuthResult {
  access_token: string | null;
  refresh_token: string | null;
  expires_in: number;
  identity: AuthIdentity | null;
}

/**
 * What register answers. `verification_binding` ties the mailed verification
 * link to this client: keep it (never show or mail it) and present it on
 * verify-email, or the click verifies the address but drops the password set
 * at registration. Absent on APIs that predate the binding.
 */
export interface RegisterResult extends AuthResult {
  verification_binding?: string;
}

export interface AuthIdentity {
  id: string;
  email: string | null;
  email_verified: boolean;
  is_anonymous: boolean;
}

/** A non-null token pair, once the caller has checked. */
export interface AuthTokens {
  access_token: string;
  refresh_token: string;
}

/** Mirrors CurrentIdentityResult. `customer_id` is a stringified bigint.
 *  `name`/`avatar_url`/`phone` come from the linked customer profile and
 *  are `null` for anonymous identities or when no customer is linked. */
export interface CurrentIdentity {
  id: string;
  email: string | null;
  email_verified: boolean;
  is_anonymous: boolean;
  customer_id: string | null;
  linked_providers: string[];
  name: string | null;
  avatar_url: string | null;
  phone: string | null;
}

export interface PasswordPolicy {
  min_length: number;
  require_number: boolean;
  require_symbol: boolean;
  require_uppercase: boolean;
}

export interface PublicAuthConfig {
  /**
   * Shoppers sign in on the hosted EcomWeb login page: send them there with
   * `createLoginRequest`. Of the methods below only `google_enabled` still
   * applies. Absent on APIs that predate the page.
   */
  hosted_login?: boolean;
  password_enabled: boolean;
  google_enabled: boolean;
  otp_enabled: boolean;
  require_email_verification: boolean;
  password_policy: PasswordPolicy;
}

export interface GoogleAuthUrl {
  url: string;
}

/** Starts a sign-in on the hosted login page. See `createLoginRequest`. */
export interface CreateLoginRequestPayload {
  /** `<store>/api/auth/callback`, on one of the store's own hosts. */
  return_url: string;
  /** Random, kept in the browser that started; comes back with the code. */
  state: string;
  /** base64url SHA-256 of the `code_verifier` (PKCE S256). */
  code_challenge: string;
}

export interface LoginRequest {
  /** The login page's address for this sign-in. */
  url: string;
  /** Seconds the address stays usable. */
  expires_in: number;
}

export interface ExchangeLoginCodePayload {
  code: string;
  code_verifier: string;
}

export interface RegisterPayload {
  email: string;
  password: string;
  name?: string;
  /** Anonymous identity to upgrade in place, so its cart survives signup. */
  anonymous_identity_id?: string;
}

export interface LoginPayload {
  email: string;
  password: string;
}

export interface ChangePasswordPayload {
  current_password: string;
  new_password: string;
}

export interface ChangeEmailPayload {
  current_password: string;
  new_email: string;
}

export interface ResetPasswordPayload {
  token: string;
  new_password: string;
}

export interface VerifyOtpPayload {
  email: string;
  code: string;
}

/** Endpoints that deliberately reveal nothing return one of these. */
export interface SentResult {
  sent: boolean;
}
/**
 * What change-email answers. `confirmation_binding` must accompany the
 * emailed confirm token (see confirmEmailChange); newer APIs refuse a confirm
 * without it. Absent on APIs that predate the binding.
 */
export interface ChangeEmailResult extends SentResult {
  confirmation_binding?: string;
}
export interface VerifiedResult {
  verified: boolean;
}
export interface ResetResult {
  reset: boolean;
}
export interface ChangedResult {
  changed: boolean;
}

/** Stable codes from the backend. Frontends branch on these and supply their
 *  own copy — backend messages are English and not shopper-facing. */
export type AuthErrorCode =
  | "AUTH_INVALID_CREDENTIALS"
  | "AUTH_ACCOUNT_LOCKED"
  /** The merchant marked this customer inactive (403). */
  | "AUTH_ACCOUNT_DISABLED"
  | "AUTH_EMAIL_NOT_VERIFIED"
  | "AUTH_METHOD_DISABLED"
  | "AUTH_TOKEN_INVALID"
  | "AUTH_TOKEN_EXPIRED"
  | "AUTH_SESSION_EXPIRED"
  | "AUTH_WEAK_PASSWORD"
  | "AUTH_RATE_LIMITED"
  | "AUTH_STORE_MISMATCH"
  | "AUTH_EMAIL_TAKEN"
  /** Shoppers sign in only on the hosted login page; this route is closed. */
  | "AUTH_HOSTED_LOGIN_REQUIRED"
  /** `return_url` is not on one of the store's hosts. */
  | "AUTH_RETURN_URL_INVALID";
