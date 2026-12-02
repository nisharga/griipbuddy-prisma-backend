import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Google / Facebook login. Nothing leaves the machine: Google's token check is mocked,
 * and Facebook's API is answered by a fake `fetch`.
 */
const google = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));
vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    verifyIdToken = google.verifyIdToken;
  },
}));

import config from "@/config";
import { api, auth, prisma, resetDb, seedBasics } from "./helpers";

const GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
const FACEBOOK = { appId: "1234567890", appSecret: "facebook-secret" };

/** A valid Google token for this user ("bad" → Google rejects it). */
const googleUser = (sub: string, email = `${sub}@gmail.com`) => {
  google.verifyIdToken.mockImplementation(async ({ idToken }: { idToken: string }) => {
    if (idToken === "bad") throw new Error("Wrong number of segments");
    return {
      getPayload: () => ({
        sub,
        email,
        email_verified: true,
        name: "Rahim Uddin",
        picture: "https://x/p.jpg",
      }),
    };
  });
};

/** Facebook's API: the token is valid for `appId` and belongs to user `id`. */
const facebookUser = (id: string, appId = FACEBOOK.appId) => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    const body = url.includes("/debug_token")
      ? { data: { is_valid: true, app_id: appId, user_id: id } }
      : { id, name: "Karim Ahmed", email: "karim@example.com" };
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  });
};

const socialLogin = (provider: string, token: string) =>
  api().post("/api/v1/customer/social-login").send({ provider, token });

describe("social login", () => {
  const settings = config as { social: unknown };

  beforeAll(async () => {
    await resetDb();
    await seedBasics();
    settings.social = { google: { clientIds: [GOOGLE_CLIENT_ID] }, facebook: FACEBOOK };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    google.verifyIdToken.mockReset();
  });

  it("Google: the first login creates the account without a phone; the next one logs into it", async () => {
    googleUser("g-100");

    const first = await socialLogin("google", "good-token");
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({
      is_new_user: true,
      user: { full_name: "Rahim Uddin", email: "g-100@gmail.com", phone_number: null, phone_verified: false },
    });
    expect(first.body.data.access_token).toBeTruthy();
    expect(first.body.data.user.social_accounts).toEqual([expect.objectContaining({ provider: "google" })]);
    // The token was checked against OUR client id.
    expect(google.verifyIdToken).toHaveBeenCalledWith({
      idToken: "good-token",
      audience: [GOOGLE_CLIENT_ID],
    });

    const again = await socialLogin("google", "good-token");
    expect(again.body.data.is_new_user).toBe(false);
    expect(again.body.data.user.id).toBe(first.body.data.user.id);

    // The token works like any customer token.
    const me = await api().get("/api/v1/customer/me").set(auth(again.body.data.access_token));
    expect(me.status).toBe(200);
  });

  it("rejects a bad token, a token for another Facebook app, and an unknown provider", async () => {
    googleUser("g-200");
    const bad = await socialLogin("google", "bad");
    expect(bad.status).toBe(401);

    facebookUser("fb-1", "some-other-app");
    const otherApp = await socialLogin("facebook", "fb-token");
    expect(otherApp.status).toBe(401);

    const unknown = await socialLogin("twitter", "x");
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toBe("provider must be google or facebook.");
  });

  it("Facebook: checks the token with Facebook and creates the account", async () => {
    facebookUser("fb-500");
    const res = await socialLogin("facebook", "fb-token");
    expect(res.status).toBe(200);
    expect(res.body.data.user).toMatchObject({ full_name: "Karim Ahmed", email: "karim@example.com" });
    expect(res.body.data.user.profile_url).toBe("https://graph.facebook.com/fb-500/picture?type=large");
  });

  it("never joins accounts by email (a typed-in email can't take over a profile)", async () => {
    // Someone saves the victim's email on their own phone account …
    await prisma.user.create({
      data: {
        full_name: "Other person",
        phone_number: "01711111111",
        email: "victim@gmail.com",
        password: "x",
        role: "USER",
        userType: "CUSTOMER",
        permissions: [],
      },
    });
    // … the real owner of victim@gmail.com logs in with Google → a separate, new account.
    googleUser("g-victim", "victim@gmail.com");
    const res = await socialLogin("google", "good-token");
    expect(res.body.data.is_new_user).toBe(true);
    expect(res.body.data.user.phone_number).toBeNull();
  });

  it("adds a verified phone, which then also works for phone login", async () => {
    googleUser("g-300");
    const login = await socialLogin("google", "good-token");
    const token = login.body.data.access_token;

    const sent = await api()
      .post("/api/v1/customer/phone/send-otp")
      .set(auth(token))
      .send({ phone_number: "01722222222" });
    expect(sent.status).toBe(200);

    const verified = await api()
      .post("/api/v1/customer/phone/verify")
      .set(auth(token))
      .send({ phone_number: "01722222222", otp: sent.body.data.dev_otp });
    expect(verified.status).toBe(200);
    expect(verified.body.data.user).toMatchObject({ phone_number: "01722222222", phone_verified: true });

    // Phone + OTP login now opens the same account.
    await prisma.otpCode.updateMany({ data: { createdAt: new Date(Date.now() - 2 * 60 * 1000) } });
    const code = await api().post("/api/v1/customer/otp/send").send({ phone_number: "01722222222" });
    const phoneLogin = await api()
      .post("/api/v1/customer/otp/verify")
      .send({ phone_number: "01722222222", otp: code.body.data.dev_otp });
    expect(phoneLogin.body.data.user.id).toBe(login.body.data.user.id);
  });

  it("won't take a phone that belongs to another account", async () => {
    googleUser("g-400");
    const login = await socialLogin("google", "good-token");
    const res = await api()
      .post("/api/v1/customer/phone/send-otp")
      .set(auth(login.body.data.access_token))
      .send({ phone_number: "01711111111" });
    expect(res.status).toBe(409);
  });

  it("links and unlinks, but never removes the last way to log in", async () => {
    googleUser("g-600");
    const login = await socialLogin("google", "good-token");
    const token = login.body.data.access_token;

    // Only Google so far → can't remove it.
    const blocked = await api().delete("/api/v1/customer/social/google").set(auth(token));
    expect(blocked.status).toBe(400);

    facebookUser("fb-600");
    const linked = await api()
      .post("/api/v1/customer/social/link")
      .set(auth(token))
      .send({ provider: "facebook", token: "fb-token" });
    expect(linked.status).toBe(200);
    expect(linked.body.data.social_accounts).toHaveLength(2);

    // Facebook now logs into the same account.
    const viaFacebook = await socialLogin("facebook", "fb-token");
    expect(viaFacebook.body.data.user.id).toBe(login.body.data.user.id);

    const removed = await api().delete("/api/v1/customer/social/google").set(auth(token));
    expect(removed.status).toBe(200);
    expect(removed.body.data.social_accounts).toEqual([expect.objectContaining({ provider: "facebook" })]);
  });

  it("a Google account already used by another profile can't be linked", async () => {
    googleUser("g-700");
    await socialLogin("google", "good-token"); // profile A

    facebookUser("fb-700");
    const other = await socialLogin("facebook", "fb-token"); // profile B
    const res = await api()
      .post("/api/v1/customer/social/link")
      .set(auth(other.body.data.access_token))
      .send({ provider: "google", token: "good-token" });
    expect(res.status).toBe(409);
  });

  it("says so when a provider isn't set up", async () => {
    settings.social = { google: undefined, facebook: undefined };
    const res = await socialLogin("google", "token");
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Google login is not available right now.");
    settings.social = { google: { clientIds: [GOOGLE_CLIENT_ID] }, facebook: FACEBOOK };
  });
});
