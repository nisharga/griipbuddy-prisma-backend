import { randomBytes } from "crypto";
import { Prisma, type User } from "@prisma/client";
import { APP_NAME } from "@/config";
import { prisma } from "@/shared/prisma";
import { badRequest, conflict, forbidden, notFound, unauthorized } from "@/errors/ApiError";
import { CUSTOMER_ROLE } from "@/constants/permissions";
import { assertTokenCurrent, issueTokens, verifyRefreshToken } from "@/helpers/jwtHelpers";
import { requireLocalPhone, sendCode, useCode } from "@/helpers/otpHelper";
import { hashPassword } from "@/helpers/passwordHelper";
import { phoneVariants } from "@/helpers/phoneHelper";
import { paginate, sortBy } from "@/helpers/queryBuilder";
import type { IPagination } from "@/interfaces/pagination";
import { PROVIDER_NAMES, verifySocialToken, type SocialProfile, type SocialProvider } from "./social.helper";

/**
 * Storefront customers: login (phone + OTP, or Google / Facebook), their profile,
 * and their orders (every order placed with their phone number).
 *
 *   Phone:   sendOtp → verifyOtp            (the account is created on first login)
 *   Social:  socialLogin                    (the account is created on first login, without a phone)
 *            → sendPhoneOtp → verifyPhone   (adds a verified phone to that account)
 *
 * Every login returns the same access / refresh tokens.
 */

/** The customer fields the storefront sees (never the password). */
const CUSTOMER_FIELDS = {
  id: true,
  full_name: true,
  phone_number: true,
  email: true,
  gender: true,
  address: true,
  profile_url: true,
  is_verified_number: true,
  createdAt: true,
  social_accounts: { select: { provider: true, email: true, createdAt: true } },
} as const;

// ---------------------------------------------------------------- helpers

/** "PAID" / "PARTIAL" / "VERIFYING" (payment sent, waiting for admin) / "UNPAID". */
const paymentStatusOf = (order: {
  total_amount: Prisma.Decimal;
  paid_amount: Prisma.Decimal;
  manual_payment_info: Prisma.JsonValue;
}): string => {
  const paid = order.paid_amount.toNumber();
  if (paid >= order.total_amount.toNumber()) return "PAID";
  if (paid > 0) return "PARTIAL";
  if (order.manual_payment_info) return "VERIFYING";
  return "UNPAID";
};

/** Attach orders placed with this phone (e.g. as a guest) to the customer's account. */
const linkGuestOrders = async (userId: string, phone: string): Promise<void> => {
  await prisma.order.updateMany({
    where: { customer_phone: { in: phoneVariants(phone) }, user_id: null },
    data: { user_id: userId },
  });
};

/** The end of every login: checks the account, then → tokens + profile. */
const finishLogin = async (user: User) => {
  if (user.role !== CUSTOMER_ROLE) {
    throw forbidden("This is a staff account. Please use the admin login.");
  }
  if (user.status !== "ACTIVE") throw forbidden("Your account is not active. Please contact us.");

  await prisma.user.update({ where: { id: user.id }, data: { last_active: new Date() } });
  const tokens = issueTokens(user);
  const profile = await getMe(user.id);
  return { ...tokens, user: profile };
};

/** Customers never log in with a password; this random one only fills the required column. */
const unusablePassword = () => hashPassword(randomBytes(32).toString("hex"));

// ---------------------------------------------------------------- OTP login

/** Send a login code to a phone number. */
const sendOtp = async (rawPhone: string) => {
  const phone = requireLocalPhone(rawPhone);

  const result = await sendCode(
    phone,
    "login",
    (code, minutes) =>
      `${code} is your ${APP_NAME} login code. It expires in ${minutes} minutes. Don't share it with anyone.`
  );
  return result;
};

/** Check the code and log the customer in. First login creates their account. */
const verifyOtp = async (rawPhone: string, code: string) => {
  const phone = requireLocalPhone(rawPhone);
  await useCode(phone, "login", code);

  let user = await prisma.user.findFirst({ where: { phone_number: phone, is_deleted: false } });
  if (user && user.role !== CUSTOMER_ROLE) {
    throw forbidden("This number belongs to a staff account. Please use the admin login.");
  }

  if (!user) {
    // First login: create the account, named after their latest order if there is one.
    const lastOrder = await prisma.order.findFirst({
      where: { customer_phone: { in: phoneVariants(phone) } },
      orderBy: { order_date: "desc" },
      select: { customer_name: true },
    });
    user = await prisma.user.create({
      data: {
        full_name: lastOrder?.customer_name ?? "Customer",
        phone_number: phone,
        password: await unusablePassword(),
        role: CUSTOMER_ROLE,
        userType: "CUSTOMER",
        permissions: [],
        is_verified_number: true,
      },
    });
  }

  await linkGuestOrders(user.id, phone);
  return finishLogin(user);
};

// ---------------------------------------------------------------- Google / Facebook login

/** The account linked to this Google / Facebook user (deleted accounts don't count). */
const findBySocial = async (profile: SocialProfile): Promise<User | null> => {
  const account = await prisma.socialAccount.findUnique({
    where: {
      provider_provider_user_id: { provider: profile.provider, provider_user_id: profile.providerUserId },
    },
    include: { user: true },
  });
  if (!account) return null;

  // The customer deleted their account: free the link, so they can sign up again.
  if (account.user.is_deleted) {
    await prisma.socialAccount.delete({ where: { id: account.id } });
    return null;
  }
  return account.user;
};

/** A new customer from a Google / Facebook profile. They add a phone later (verifyPhone). */
const createSocialCustomer = async (profile: SocialProfile): Promise<User> => {
  try {
    const user = await prisma.user.create({
      data: {
        full_name: profile.name ?? "Member",
        email: profile.email,
        profile_url: profile.picture,
        phone_number: null,
        password: await unusablePassword(),
        role: CUSTOMER_ROLE,
        userType: "CUSTOMER",
        permissions: [],
        is_verified_number: false,
        social_accounts: {
          create: {
            provider: profile.provider,
            provider_user_id: profile.providerUserId,
            email: profile.email,
          },
        },
      },
    });
    return user;
  } catch (error) {
    // Two first logins at the same moment (e.g. a double click): use the account the other one made.
    const isDuplicate = error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
    const existing = isDuplicate ? await findBySocial(profile) : null;
    if (!existing) throw error;
    return existing;
  }
};

/**
 * Log in with a Google ID token or a Facebook access token. The first login creates the account.
 * Accounts are matched by the Google / Facebook user id, never by email: an email typed into
 * someone's profile must not let another person into it. To join a Google login to a phone
 * account, log in with the phone and use linkSocial.
 */
const socialLogin = async (provider: SocialProvider, token: string) => {
  const profile = await verifySocialToken(provider, token);

  const existing = await findBySocial(profile);
  const user = existing ?? (await createSocialCustomer(profile));

  const result = await finishLogin(user);
  return { ...result, is_new_user: !existing };
};

/** Add a Google / Facebook login to the logged-in customer's account. */
const linkSocial = async (customerId: string, provider: SocialProvider, token: string) => {
  const profile = await verifySocialToken(provider, token);
  const name = PROVIDER_NAMES[provider];

  const owner = await findBySocial(profile);
  if (owner && owner.id !== customerId) {
    throw conflict(`This ${name} account is already used by another profile.`);
  }

  if (!owner) {
    const sameProvider = await prisma.socialAccount.findFirst({ where: { user_id: customerId, provider } });
    if (sameProvider) throw conflict(`You already linked a ${name} account. Remove it first.`);

    await prisma.socialAccount.create({
      data: {
        user_id: customerId,
        provider,
        provider_user_id: profile.providerUserId,
        email: profile.email,
      },
    });
  }
  return getMe(customerId);
};

/** Remove a Google / Facebook login, as long as the customer can still log in another way. */
const unlinkSocial = async (customerId: string, provider: SocialProvider) => {
  const me = await getMe(customerId);
  const linked = me.social_accounts.find((account) => account.provider === provider);
  if (!linked) throw notFound(`${PROVIDER_NAMES[provider]} login`);

  const otherLogins = me.social_accounts.length - 1 + (me.phone_verified ? 1 : 0);
  if (otherLogins === 0) {
    throw badRequest("Add and verify a phone number first, so you can still log in.");
  }

  await prisma.socialAccount.deleteMany({ where: { user_id: customerId, provider } });
  return getMe(customerId);
};

// ---------------------------------------------------------------- add / change phone

/** 409 when this phone belongs to a different account. */
const assertPhoneFree = async (phone: string, customerId: string): Promise<void> => {
  const owner = await prisma.user.findFirst({
    where: { phone_number: phone, is_deleted: false, NOT: { id: customerId } },
    select: { id: true },
  });
  if (owner) {
    throw conflict(
      "This number is already used by another account. Log in with this number, then link Google or Facebook from your profile.",
      "phone_number"
    );
  }
};

/** Send a code to the phone a logged-in customer wants to add (or change to). */
const sendPhoneOtp = async (customerId: string, rawPhone: string) => {
  const phone = requireLocalPhone(rawPhone);
  await assertPhoneFree(phone, customerId);

  const result = await sendCode(
    phone,
    "phone_verify",
    (code, minutes) =>
      `${code} is your ${APP_NAME} code to verify this number. It expires in ${minutes} minutes.`
  );
  return result;
};

/** Check the code and save the phone as verified. Returns new tokens (they carry the phone). */
const verifyPhone = async (customerId: string, rawPhone: string, code: string) => {
  const phone = requireLocalPhone(rawPhone);
  await assertPhoneFree(phone, customerId);
  await useCode(phone, "phone_verify", code);

  const user = await prisma.user.update({
    where: { id: customerId },
    data: { phone_number: phone, is_verified_number: true },
  });
  await linkGuestOrders(user.id, phone);
  return finishLogin(user);
};

// ---------------------------------------------------------------- tokens

/** New tokens from a refresh token (active customers only). */
const refresh = async (refreshToken: string) => {
  const payload = verifyRefreshToken(refreshToken);

  const user = await prisma.user.findFirst({
    where: { id: payload.id, is_deleted: false, status: "ACTIVE" },
  });
  if (!user || user.role !== CUSTOMER_ROLE) throw unauthorized("Please log in again.");
  assertTokenCurrent(payload, user);

  const tokens = issueTokens(user);
  return tokens;
};

/** Log out on every device: all tokens issued so far stop working. */
const logout = async (id: string): Promise<void> => {
  await prisma.user.update({ where: { id }, data: { token_version: { increment: 1 } } });
};

// ---------------------------------------------------------------- profile

/**
 * The logged-in customer's profile. `phone_verified: false` means they signed up with
 * Google / Facebook and haven't added a phone yet (the site should ask them to).
 */
const getMe = async (id: string) => {
  const user = await prisma.user.findFirst({ where: { id, is_deleted: false }, select: CUSTOMER_FIELDS });
  if (!user) throw notFound("Customer");

  const { is_verified_number, ...profile } = user;
  const result = { ...profile, phone_verified: !!user.phone_number && is_verified_number };
  return result;
};

/** Update name, email, gender or address (the phone number can't be changed here). */
const updateMe = async (
  id: string,
  body: { full_name?: string; email?: string; gender?: string; address?: Prisma.InputJsonValue }
) => {
  const data: Prisma.UserUpdateInput = {};
  if (body.full_name !== undefined) data.full_name = body.full_name;
  if (body.email !== undefined) data.email = body.email || null;
  if (body.gender !== undefined) data.gender = body.gender || null;
  if (body.address !== undefined) data.address = body.address;

  await prisma.user.update({ where: { id }, data });
  return getMe(id);
};

// ---------------------------------------------------------------- orders

/** What a customer sees of their order (no admin notes, logs or internal fields). */
const ORDER_SELECT = {
  id: true,
  order_serial_id: true,
  invoice_number: true,
  status: true,
  order_date: true,
  order_note: true,
  delivery_address: true,
  payment_type: true,
  manual_payment_info: true,
  sub_total: true,
  delivery_charge: true,
  total_discount: true,
  total_amount: true,
  payable_amount: true,
  paid_amount: true,
  COD: true,
  products: {
    select: {
      id: true,
      product_name: true,
      variant_sku: true,
      total_quantity: true,
      unit_price: true,
      total_price: true,
      selected_variant: true,
      product: { select: { id: true, name: true, slug: true, thumbnail: true } },
    },
  },
  status_history: { select: { status: true, changed_at: true }, orderBy: { changed_at: "asc" as const } },
} satisfies Prisma.OrderSelect;

/** Orders that belong to this customer: linked to their account, or placed with their phone. */
const ownOrdersWhere = async (customerId: string): Promise<Prisma.OrderWhereInput> => {
  const me = await getMe(customerId);
  return {
    is_deleted: false,
    OR: [
      { user_id: customerId },
      ...(me.phone_number ? [{ customer_phone: { in: phoneVariants(me.phone_number) } }] : []),
    ],
  };
};

/** The customer's orders, newest first, each with a simple `payment_status`. */
const getMyOrders = async (customerId: string, pagination: IPagination) => {
  const where = await ownOrdersWhere(customerId);
  const orderBy = sortBy(pagination, ["order_date", "total_amount"], { order_date: "desc" } as const);

  const result = await paginate(pagination, {
    findMany: (page) => prisma.order.findMany({ where, select: ORDER_SELECT, orderBy, ...page }),
    count: () => prisma.order.count({ where }),
  });

  const data = result.data.map((order) => ({ ...order, payment_status: paymentStatusOf(order) }));
  return { data, meta: result.meta };
};

/** One of the customer's orders (404 if it isn't theirs). */
const getMyOrder = async (customerId: string, orderId: string) => {
  const where = await ownOrdersWhere(customerId);
  const order = await prisma.order.findFirst({ where: { ...where, id: orderId }, select: ORDER_SELECT });
  if (!order) throw notFound("Order");
  return { ...order, payment_status: paymentStatusOf(order) };
};

export const CustomerService = {
  sendOtp,
  verifyOtp,
  socialLogin,
  linkSocial,
  unlinkSocial,
  sendPhoneOtp,
  verifyPhone,
  refresh,
  logout,
  getMe,
  updateMe,
  getMyOrders,
  getMyOrder,
};
