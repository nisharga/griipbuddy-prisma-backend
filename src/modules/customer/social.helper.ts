import { createHmac } from "crypto";
import httpStatus from "http-status";
import { OAuth2Client } from "google-auth-library";
import config from "@/config";
import ApiError, { badRequest, unauthorized } from "@/errors/ApiError";

/**
 * Checks a Google / Facebook token from the frontend and returns who the user is.
 * Used by the customer service for social login (customer.service.ts).
 *
 *   Google   → the frontend's "Sign in with Google" button gives an ID token (a signed JWT).
 *              We check its signature and that it was made for OUR client id.
 *   Facebook → the Facebook SDK gives an access token. We ask Facebook whether it is valid
 *              and was made for OUR app, then read the user's id, name and email.
 */

export const SOCIAL_PROVIDERS = ["google", "facebook"] as const;
export type SocialProvider = (typeof SOCIAL_PROVIDERS)[number];

/** What we learn about the user from Google / Facebook. */
export type SocialProfile = {
  provider: SocialProvider;
  /** The user's id at the provider; never changes (an email can). */
  providerUserId: string;
  name: string | undefined;
  /** Only set when the provider says the email is verified. */
  email: string | undefined;
  picture: string | undefined;
};

export const PROVIDER_NAMES: Record<SocialProvider, string> = { google: "Google", facebook: "Facebook" };

/** Facebook's Graph API (no version in the URL = the oldest version this app may use). */
const FACEBOOK_GRAPH_URL = "https://graph.facebook.com";
const REQUEST_TIMEOUT_MS = 8000;

const notSetUp = (provider: SocialProvider) =>
  badRequest(`${PROVIDER_NAMES[provider]} login is not available right now.`, "provider");

const invalidToken = (provider: SocialProvider) =>
  unauthorized(`${PROVIDER_NAMES[provider]} login failed. Please try again.`);

const providerDown = (provider: SocialProvider) =>
  new ApiError(
    httpStatus.SERVICE_UNAVAILABLE,
    `Couldn't reach ${PROVIDER_NAMES[provider]}. Please try again.`
  );

// ---------------------------------------------------------------- Google

let googleClient: OAuth2Client | undefined;

const verifyGoogle = async (idToken: string): Promise<SocialProfile> => {
  const google = config.social.google;
  if (!google) throw notSetUp("google");
  googleClient ??= new OAuth2Client(); // caches Google's public keys between requests

  let payload;
  try {
    // Checks the signature, expiry, issuer, and that the token was made for one of our client ids.
    const ticket = await googleClient.verifyIdToken({ idToken, audience: google.clientIds });
    payload = ticket.getPayload();
  } catch {
    throw invalidToken("google");
  }
  if (!payload?.sub) throw invalidToken("google");

  return {
    provider: "google",
    providerUserId: payload.sub,
    name: payload.name,
    email: payload.email && payload.email_verified ? payload.email.toLowerCase() : undefined,
    picture: payload.picture,
  };
};

// ---------------------------------------------------------------- Facebook

/** GET a Facebook Graph URL → JSON. Network problems → 503; Facebook's own errors → `{ error }`. */
const facebookGet = async <T>(path: string, params: Record<string, string>): Promise<T> => {
  const url = `${FACEBOOK_GRAPH_URL}${path}?${new URLSearchParams(params)}`;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    return (await response.json()) as T;
  } catch {
    throw providerDown("facebook");
  }
};

const verifyFacebook = async (accessToken: string): Promise<SocialProfile> => {
  const facebook = config.social.facebook;
  if (!facebook) throw notSetUp("facebook");

  // 1. Is the token valid, and was it made for OUR app? (A token from another app must not work.)
  const check = await facebookGet<{ data?: { is_valid?: boolean; app_id?: string; user_id?: string } }>(
    "/debug_token",
    { input_token: accessToken, access_token: `${facebook.appId}|${facebook.appSecret}` }
  );
  if (!check.data?.is_valid || check.data.app_id !== facebook.appId || !check.data.user_id) {
    throw invalidToken("facebook");
  }

  // 2. Who is it? (appsecret_proof proves the request comes from our server.)
  const me = await facebookGet<{ id?: string; name?: string; email?: string }>("/me", {
    fields: "id,name,email",
    access_token: accessToken,
    appsecret_proof: createHmac("sha256", facebook.appSecret).update(accessToken).digest("hex"),
  });
  if (!me.id || me.id !== check.data.user_id) throw invalidToken("facebook");

  return {
    provider: "facebook",
    providerUserId: me.id,
    name: me.name,
    // Facebook only shares an email the user has confirmed.
    email: me.email?.toLowerCase(),
    // A stable link to the profile photo (the photo URLs Facebook returns expire).
    picture: `${FACEBOOK_GRAPH_URL}/${me.id}/picture?type=large`,
  };
};

// ----------------------------------------------------------------

/** Check a token from Google / Facebook → the user's profile, or a 401 if the token is bad. */
export const verifySocialToken = (provider: SocialProvider, token: string): Promise<SocialProfile> =>
  provider === "google" ? verifyGoogle(token) : verifyFacebook(token);
