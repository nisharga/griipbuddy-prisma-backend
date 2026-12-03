# griipbuddy-prisma-backend

E-commerce API for the GriipBuddy **storefront** and **admin panel** (the `jemon-achi` Next.js app).
Express · TypeScript · Prisma · PostgreSQL · optional Redis (rate limits + BullMQ jobs).

## How to start

You need **Node.js 20+** (22 recommended), **Docker Desktop** (for the database) and **Git**.

### 1. Clone

```bash
git clone https://github.com/nisharga/griipbuddy-prisma-backend.git my-project-api
cd my-project-api
```

Starting a **new project** from this starter? Give it its own Git history and repository:

```bash
rm -rf .git && git init                      # forget the starter's history
git add . && git commit -m "chore: start from starter"
git remote add origin https://github.com/<you>/<new-repo>.git
git push -u origin main
```

Then change `"name"` in `package.json` and `SMTP_FROM_NAME` in `.env` to your project's name.

### 2. Install packages

```bash
npm ci        # installs the exact versions from package-lock.json (also runs `prisma generate`)
```

Use `npm ci` on a fresh clone and on servers; it never changes `package-lock.json`. (`npm install <pkg>` is
for adding a new package.)

### 3. Environment variables (`.env`)

```bash
cp .env.example .env
```

Open `.env`. For local development only **two values are required**: the JWT secrets. Generate each one:

```bash
openssl rand -hex 32        # run twice: one for JWT_ACCESS_SECRET, one for JWT_REFRESH_SECRET
```

Everything else already works locally (database, port 5007) or is optional and switches itself off when empty:

| Group                   | Variables                                                     | Needed for                                                   |
| ----------------------- | ------------------------------------------------------------- | ------------------------------------------------------------ |
| **Required**            | `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (32+ characters)    | Login. The server won't start without them                   |
| Database                | `DATABASE_URL`                                                | Already matches the local Docker database                    |
| Frontends               | `CORS_ORIGINS`                                                | The admin / storefront URLs allowed to call the API          |
| File uploads            | `CLOUDINARY_*` **or** `AWS_*`                                 | Empty = files saved in `uploads/` on this machine            |
| SMS (OTP login)         | `SMS_PROVIDER`, `SMS_API_KEY`                                 | Empty = codes only in the logs / `dev_otp` (dev)             |
| Testing without SMS     | `OTP_STATIC_CODE`, `OTP_STATIC_PHONES`                        | A fixed login code. Never in production                      |
| Google / Facebook login | `GOOGLE_CLIENT_IDS`, `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET` | Empty = those buttons answer "not available"                 |
| Email                   | `SMTP_*`                                                      | Low-stock and admin emails                                   |
| Error tracking          | `SENTRY_DSN`                                                  | Crash reports (see [Error tracking](#error-tracking-sentry)) |
| Background jobs         | `REDIS_URL`                                                   | Empty = jobs run straight away, without retries              |

Every variable is explained in `.env.example`. A wrong value stops the server at startup with a clear
message, e.g. `JWT_ACCESS_SECRET: must be at least 32 characters`.

### 4. Database

```bash
docker compose -f docker-compose.dev.yml up -d   # PostgreSQL (+ the test database) in Docker
npm run db:deploy                                # create the tables (apply migrations)
npm run db:seed                                  # roles, super admin, sample catalog + stock
```

Admin login after seeding: **01700000000 / Admin@12345** (change `SEED_ADMIN_*` before seeding).
Redis is optional: `docker compose -f docker-compose.dev.yml --profile redis up -d`.

### 5. Run

```bash
npm run dev        # http://localhost:5007, restarts on every save
```

Check it in the browser:

| Open                                | You should see                                     |
| ----------------------------------- | -------------------------------------------------- |
| http://localhost:5007               | `{"success":true,"message":"… API is running."}`   |
| http://localhost:5007/api/v1/health | `"db":"up"`: the API and the database work         |
| http://localhost:5007/docs          | Swagger: every endpoint, try them from the browser |

Before committing: `npm run lint && npm run type-check && npm test`.

### 6. Connect the frontends

Point each app at the API (`.env.local`):

| App        | Variable                                                   |
| ---------- | ---------------------------------------------------------- |
| Admin      | `NEXT_PUBLIC_BASE_SERVER_API=http://localhost:5007/api/v1` |
| Storefront | `NEXT_PUBLIC_API_BASE_URL=http://localhost:5007/api/v1`    |

Both also need `localhost:5007` allowed under `images.remotePatterns` in `next.config.ts` for local uploads.

## Updating packages

```bash
npm outdated                          # what's old: Current → Wanted (safe) → Latest (may break)
npm update                            # take the "Wanted" versions (bug fixes, same major version)
npx npm-check-updates -i              # pick major upgrades one by one (read each changelog first)
npm audit                             # known security problems
```

After any update, run `npm run lint && npm run type-check && npm test` before committing, and commit
`package.json` **and** `package-lock.json` together.

Some packages are pinned to an exact version on purpose (no `^`): `prisma` / `@prisma/client` (must match each
other), `express` 4, `zod`, `@sentry/node`, `google-auth-library`. `npm update` leaves them alone; upgrade
them on their own, one at a time, e.g. `npm install express@4.22.4`. **Prisma 7** and **Express 5** are
major upgrades with breaking changes: do them on a separate branch.

## Scripts

| Command                                                  | What it does                                                                 |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `npm run dev`                                            | Start with hot reload                                                        |
| `npm run build` / `npm start`                            | Compile to `dist/` / run the compiled server                                 |
| `npm test`                                               | Integration tests against the `griipbuddy_test` database (never the dev one) |
| `npm run lint` · `npm run type-check` · `npm run format` | Code quality                                                                 |
| `npm run db:migrate`                                     | Create + apply a migration after editing `prisma/schema/*.prisma`            |
| `npm run db:deploy`                                      | Apply pending migrations (production)                                        |
| `npm run db:seed`                                        | Idempotent seed                                                              |
| `npm run db:studio`                                      | Browse the database                                                          |
| `npm run docs`                                           | Regenerate the API docs (`swagger/openapi.json`)                             |

## Project layout

```
prisma/
├─ schema/              one .prisma file per area (main · enums · user · catalog · order · …)
├─ migrations/          generated by `npm run db:migrate` — never edit by hand
└─ seed.ts · import-catalog.ts · seed-data/
src/
├─ app.ts · server.ts   express app · process entry (graceful shutdown, jobs, cron)
├─ modules/             index.ts re-exports every module
│  └─ <name>/           <name>.route.ts · .controller.ts · .service.ts · .validation.ts · index.ts
├─ routes/index.ts      moduleRoutes = [{ path, route }] + /health
├─ middlewares/         auth, globalErrorHandler, notFound, rateLimiter, requestLogger, validateRequest, validateInput
├─ jobs/                queue (BullMQ or inline), job handlers, cron
├─ config/              env.ts (.env, validated with Zod) · appConfigs.ts (fixed settings) · index.ts
├─ constants/           pagination, permissions & roles
├─ errors/              ApiError (+ badRequest, notFound …), Prisma/Zod error handlers
├─ helpers/             queryBuilder (search/filter/sort/paginate), jwt, password, phone, file storage, SMS, email
├─ interfaces/          common, error, pagination, index.d.ts (req.user)
├─ shared/              catchAsync, sendResponse, serialize, prisma, logger, redis
└─ views/               email templates (Handlebars)
tests/                  Vitest + Supertest integration tests
```

**Module pattern:** the route wires middleware → the controller reads the request and calls the
service → the service holds all business logic and database access → `sendResponse` shapes the reply.

Modules: `user` · `customer` (phone + OTP login) · `role` · `permission` · `upload` · `businessLocation` ·
`category` · `subCategory` · `brand` · `returnPolicy` · `product` · `stock` · `order` · `purchase` ·
`supplier` · `cms` · `review` · `faq` (product Q&A).

### Conventions

- **Responses:** `{ statusCode, success, message, data, meta? }`; errors add `errorMessages[]`.
- **IDs:** every object has both `_id` and `id`. Foreign keys are exposed under the relation name —
  the object when included, the id otherwise (`brand_id` → `brand`), like the old Mongo API.
- **Money** is `Decimal(12,2)` in the database and a number in JSON. Prices and totals are always
  computed on the server.
- **Stock** is one row per variant × location (`available` + `reserved`). Orders reserve stock in a
  transaction; status changes move it (shipped → removed, cancelled → released, returned → restocked).
  CHECK constraints keep quantities ≥ 0.
- **Public vs admin:** storefront reads and `POST /order` are public; everything else needs a staff
  token and the matching permission (`staff("<key>")` from `src/middlewares/auth.ts`).

## How to create a new API (step by step)

Example: a **Coupon** CRUD for the admin. Copy these 9 steps for any new feature; only the names change.

```
request → route (auth + validation) → controller (reads req) → service (logic + database) → response
```

### 1. Add the table: `prisma/schema/coupon.prisma`

```prisma
model Coupon {
  id        String   @id @default(cuid())
  code      String   @unique
  discount  Decimal  @db.Decimal(12, 2)
  is_active Boolean  @default(true)
  createdAt DateTime @default(now())
  updatedAt DateTime @updatedAt

  @@map("coupons") // table name: plural snake_case
}
```

Then create the table:

```bash
npm run db:migrate -- --name coupons   # makes prisma/migrations/<date>_coupons and updates the Prisma client
```

### 2. Create the module folder

```
src/modules/coupon/
├─ coupon.validation.ts   what the request body must look like
├─ coupon.service.ts      the logic + database
├─ coupon.controller.ts   reads the request, calls the service, sends the response
├─ coupon.route.ts        URLs + who may call them
└─ index.ts               exports
```

### 3. Validation: `coupon.validation.ts`

Bad input is rejected with a 400 before your code runs. A schema can check `body`, `query` and `params`.

```ts
import { z } from "zod/v3";
import { listQuery } from "@/middlewares/validateInput";

const code = z.string().trim().min(3, "Code must be at least 3 characters.").max(30);
const discount = z.coerce.number().positive("Discount must be more than 0.");

export const CouponValidation = {
  // GET /coupon?is_active=true&page=1 … (page/limit/sort/search come from listQuery)
  listSchema: z.object({
    query: listQuery.extend({
      is_active: z.enum(["true", "false"], { message: "is_active must be true or false" }).optional(),
    }),
  }),
  createSchema: z.object({
    body: z.object({ code, discount, is_active: z.boolean().default(true) }),
  }),
  updateSchema: z.object({
    body: z
      .object({ code, discount, is_active: z.boolean() })
      .partial() // every field optional
      .refine((body) => Object.keys(body).length > 0, "Nothing to update."),
  }),
};
```

### 4. Service: `coupon.service.ts`

All logic and database work lives here. Keep each function simple: **find → check → save → return**.
Throw `notFound(...)` / `badRequest(...)`; the error handler turns them into proper responses.

```ts
import type { Coupon, Prisma } from "@prisma/client";
import { prisma } from "@/shared/prisma";
import { badRequest, notFound } from "@/errors/ApiError";
import { NEWEST_FIRST, filterWhere, paginate, searchWhere, sortBy } from "@/helpers/queryBuilder";
import type { IPagination } from "@/interfaces/pagination";

type CouponInput = { code: string; discount: number; is_active?: boolean };

/** List with search, filter, sort and pagination → { data, meta }. */
const getAll = async (pagination: IPagination, search?: string, isActive?: boolean) => {
  const where: Prisma.CouponWhereInput = {
    ...searchWhere<Prisma.CouponWhereInput>(search, ["code"]), // ?search=
    ...filterWhere<Prisma.CouponWhereInput>({ is_active: isActive }), // skipped when undefined
  };
  const orderBy = sortBy(pagination, ["code", "discount", "createdAt"], NEWEST_FIRST); // ?sortBy=&sortOrder=

  const result = await paginate(pagination, {
    findMany: (page) => prisma.coupon.findMany({ where, orderBy, ...page }), // ?page=&limit=
    count: () => prisma.coupon.count({ where }),
  });
  return result;
};

const getById = async (id: string): Promise<Coupon> => {
  const result = await prisma.coupon.findUnique({ where: { id } });
  if (!result) throw notFound("Coupon");
  return result;
};

const create = async (input: CouponInput): Promise<Coupon> => {
  const code = input.code.toUpperCase();

  const existing = await prisma.coupon.findUnique({ where: { code } });
  if (existing) throw badRequest("This coupon code already exists.", "code");

  const result = await prisma.coupon.create({ data: { ...input, code } });
  return result;
};

const update = async (id: string, input: Partial<CouponInput>): Promise<Coupon> => {
  await getById(id); // 404 if it doesn't exist

  const data = { ...input, ...(input.code ? { code: input.code.toUpperCase() } : {}) };
  const result = await prisma.coupon.update({ where: { id }, data });
  return result;
};

const remove = async (id: string): Promise<void> => {
  await getById(id);
  await prisma.coupon.delete({ where: { id } });
};

export const CouponService = { getAll, getById, create, update, remove };
```

### 5. Controller: `coupon.controller.ts`

Only reads the request and sends the response, no logic. `catchAsync` passes any error to the error handler.

```ts
import type { Request, Response } from "express";
import httpStatus from "http-status";
import catchAsync from "@/shared/catchAsync";
import sendResponse from "@/shared/sendResponse";
import { paginationHelpers } from "@/helpers/paginationHelper";
import { queryString } from "@/helpers/queryHelper";
import { CouponService } from "./coupon.service";

const getAll = catchAsync(async (req: Request, res: Response) => {
  const pagination = paginationHelpers.calculatePagination(req); // page, limit, sortBy, sortOrder
  const search = queryString(req, "search");
  const status = queryString(req, "is_active");
  const isActive = status === undefined ? undefined : status === "true";

  const result = await CouponService.getAll(pagination, search, isActive);
  sendResponse(res, {
    statusCode: httpStatus.OK,
    success: true,
    message: "Coupons fetched successfully.",
    data: result.data,
    meta: result.meta,
  });
});

const getById = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.getById(req.params.id);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: "Coupon fetched.", data: result });
});

const create = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.create(req.body);
  sendResponse(res, {
    statusCode: httpStatus.CREATED,
    success: true,
    message: "Coupon created.",
    data: result,
  });
});

const update = catchAsync(async (req: Request, res: Response) => {
  const result = await CouponService.update(req.params.id, req.body);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: "Coupon updated.", data: result });
});

const remove = catchAsync(async (req: Request, res: Response) => {
  await CouponService.remove(req.params.id);
  sendResponse(res, { statusCode: httpStatus.OK, success: true, message: "Coupon deleted." });
});

export const CouponController = { getAll, getById, create, update, remove };
```

### 6. Routes: `coupon.route.ts`

Each line = **URL + who can call it + input check + controller**. Ids in the URL (`/:id`, `/:productId`) are
checked for you, so `/coupon/abc` is a 400 "Invalid id." without touching the database.

```ts
import express from "express";
import { staff } from "@/middlewares/auth";
import validateRequest from "@/middlewares/validateRequest";
import { CouponController } from "./coupon.controller";
import { CouponValidation } from "./coupon.validation";

// /coupon
const router = express.Router();

router.get(
  "/",
  ...staff("coupon.view"),
  validateRequest(CouponValidation.listSchema), // ?is_active=maybe → 400
  CouponController.getAll
);
router.get("/:id", ...staff("coupon.view"), CouponController.getById);
router.post(
  "/",
  ...staff("coupon.create"),
  validateRequest(CouponValidation.createSchema),
  CouponController.create
);
router.patch(
  "/:id",
  ...staff("coupon.update"),
  validateRequest(CouponValidation.updateSchema),
  CouponController.update
);
router.delete("/:id", ...staff("coupon.delete"), CouponController.remove);

export const CouponRoutes = router;
```

Who can call it:

| Use                       | For                                                          |
| ------------------------- | ------------------------------------------------------------ |
| nothing                   | public (storefront), e.g. `router.get("/public", …)`         |
| `...staff("coupon.view")` | admin staff with that permission (super admin always passes) |
| `...staff(["a", "b"])`    | staff with **any** of these permissions                      |
| `customer`                | a logged-in shopper (phone + OTP login)                      |

Put fixed paths (`/public`, `/admin/all`) **before** `/:id`, or `/:id` will catch them.

### 7. Export and register

`src/modules/coupon/index.ts`:

```ts
export * from "./coupon.route";
export * from "./coupon.controller";
export * from "./coupon.service";
```

`src/modules/index.ts`: add `export * from "./coupon";`

`src/routes/index.ts`: import `CouponRoutes` and add it to the list:

```ts
{ path: "/coupon", route: CouponRoutes },
```

### 8. Add the permissions

In `src/constants/permissions.ts`, add to `PERMISSIONS`:

```ts
"coupon.create", "coupon.update", "coupon.delete", "coupon.view",
```

Add the same keys to the admin panel's `PermissionEnum` (`jemon-achi/src/types/admin/permistion.ts`), then give
them to a role in the admin. The super admin has every permission automatically.

### 9. Run and test

```bash
npm run dev                 # restarts on every save (with `npm start`: npm run build first, then restart)
```

In Postman, use an admin token (**Authorization → Bearer Token**):

| Action | Request                                                                                      |
| ------ | -------------------------------------------------------------------------------------------- |
| Create | `POST /api/v1/coupon` with body `{ "code": "EID10", "discount": 100 }`                       |
| List   | `GET /api/v1/coupon?search=eid&is_active=true&page=1&limit=10&sortBy=discount&sortOrder=asc` |
| One    | `GET /api/v1/coupon/<id>`                                                                    |
| Update | `PATCH /api/v1/coupon/<id>` with body `{ "discount": 150 }`                                  |
| Delete | `DELETE /api/v1/coupon/<id>`                                                                 |

Update the API docs with `npm run docs`; the new endpoints appear at http://localhost:5007/docs (add a
summary in `swagger/endpoints.ts` if you like). Before committing: `npm run lint && npm run type-check && npm test`. For a test, copy a small file such as
`tests/hero-section.test.ts`.

### Checklist

1. `prisma/schema/<name>.prisma` → `npm run db:migrate -- --name <name>`
2. `src/modules/<name>/`: validation → service → controller → route → index
3. Register it in `src/modules/index.ts` and `src/routes/index.ts`
4. Add the permissions (backend + admin `PermissionEnum`)
5. `npm run docs` → test at `/docs` (or Postman)

## Google and Facebook login (customers)

Customers can log in with a phone + SMS code **or** with Google / Facebook. Every way gives the same
`access_token` / `refresh_token`, so the rest of the API doesn't care how they logged in.

```
Frontend                                   Backend (/api/v1/customer)
────────                                   ──────────────────────────
"Sign in with Google" button ─ token ─►    POST /social-login { provider: "google", token }
"Continue with Facebook"     ─ token ─►    POST /social-login { provider: "facebook", token }
                                             1. asks Google / Facebook: is this token real, and made for OUR app?
                                             2. finds the account (or creates it on the first login)
                                           ◄─ { access_token, refresh_token, user, is_new_user }
```

Google and Facebook don't share a phone number, so a social sign-up starts with
`user.phone_verified: false`. The site should then ask for a phone (important on a matrimonial site, against
fake profiles):

| Endpoint (logged in)             | What it does                                                         |
| -------------------------------- | -------------------------------------------------------------------- |
| `POST /customer/phone/send-otp`  | `{ phone_number }` → SMS code. 409 if another account has the number |
| `POST /customer/phone/verify`    | `{ phone_number, otp }` → phone saved, `phone_verified: true`        |
| `POST /customer/social/link`     | `{ provider, token }` → also log in with Google / Facebook           |
| `DELETE /customer/social/google` | Remove a login (refused if it's the last way to log in)              |
| `GET /customer/me`               | Profile, with `phone_verified` and `social_accounts`                 |

After verifying, the phone + OTP login opens the same account.

**Accounts are never joined by email.** A Google login only opens the account already linked to that Google
user. Otherwise someone could type your email into their profile and get your Google login into their account.
To use both phone and Google on one account: log in with one, then link the other.

### Setup

1. **Google:** [Google Cloud Console](https://console.cloud.google.com/apis/credentials) → Create credentials →
   **OAuth client ID** → Web application. Add your site to _Authorized JavaScript origins_
   (`http://localhost:3000` and the live domain). Copy the client ID into `GOOGLE_CLIENT_IDS`.
2. **Facebook:** [developers.facebook.com](https://developers.facebook.com/apps) → Create app → add
   **Facebook Login** → App settings → Basic: copy **App ID** and **App secret** into `FACEBOOK_APP_ID` /
   `FACEBOOK_APP_SECRET`. Add your domain under _App domains_, and switch the app to **Live** before launch.
3. Restart the backend. A provider with empty settings answers "… login is not available right now."

### Frontend (Next.js)

Google (`npm i @react-oauth/google`, wrap the app in `<GoogleOAuthProvider clientId="…">`):

```tsx
<GoogleLogin
  onSuccess={async ({ credential }) => {
    const res = await api.post("/customer/social-login", { provider: "google", token: credential });
    saveTokens(res.data.data); // same as after the phone login
    if (!res.data.data.user.phone_verified) router.push("/verify-phone");
  }}
/>
```

Facebook (load the [Facebook JS SDK](https://developers.facebook.com/docs/facebook-login/web)):

```ts
FB.login(
  async ({ authResponse }) => {
    if (!authResponse) return; // cancelled
    const res = await api.post("/customer/social-login", {
      provider: "facebook",
      token: authResponse.accessToken,
    });
    saveTokens(res.data.data);
  },
  { scope: "public_profile,email" }
);
```

The code lives in `src/modules/customer/`: routes and validation as usual, the login logic in
`customer.service.ts`, and the token checks with Google / Facebook in `social.helper.ts`.

## Search, sort and pagination

Every list endpoint takes the same query string:

```
GET /api/v1/brand/admin/all?searchTerm=nike&page=2&limit=20&sortBy=name&sortOrder=asc
```

| Query                   | What it does                                                                | Default          |
| ----------------------- | --------------------------------------------------------------------------- | ---------------- |
| `page`                  | Which page (1, 2, 3 …)                                                      | `1`              |
| `limit`                 | Rows per page (1–1000)                                                      | `10` (per route) |
| `sortBy`                | Field to sort by; only fields the service allows, others are ignored        | newest first     |
| `sortOrder`             | `asc` or `desc`                                                             | `desc`           |
| `search` / `searchTerm` | Text search (case-insensitive, matches part of a word) across chosen fields | no search        |
| anything else           | Exact filters, e.g. `status=PENDING`, `is_active=true`                      | no filter        |

The service returns the rows and the page info together:

```json
{
  "data": [ … 20 brands … ],
  "meta": { "page": 2, "limit": 20, "total": 57, "totalPage": 3 }
}
```

The frontend shows "page 2 of 3" from `meta`, and asks for `page=3` next. Most admin lists send this whole object as
the response's `data` (so `data.data` and `data.meta`). A few (products, purchases, reviews, FAQs, customer orders)
put `meta` next to `data` at the top level, because that's where their screens read it. New endpoints: use the
top-level style, like the Coupon example.

### How it works in the code

```
request ──► controller ──────────────────────────► service ──────────────────────────► database
            calculatePagination(req)               searchWhere  → WHERE name ILIKE '%nike%'
              → { page, limit, skip, sortBy,       filterWhere  → AND is_active = true
                  sortOrder }                      sortBy       → ORDER BY name ASC
            queryString(req, "searchTerm")         paginate     → LIMIT 20 OFFSET 20 + COUNT(*)
```

| Helper (`src/helpers`)                      | Job                                                                         |
| ------------------------------------------- | --------------------------------------------------------------------------- |
| `paginationHelpers.calculatePagination`     | Reads `page`, `limit`, `sortBy`, `sortOrder` → `{ page, limit, skip, … }`   |
| `queryString(req, "name")`                  | One query value as trimmed text; empty / `"undefined"` / `"null"` → nothing |
| `searchWhere(text, ["name", "brand.name"])` | Search one text across several fields (dotted = a related table)            |
| `filterWhere({ status, is_active })`        | Exact filters; empty values are skipped, so "no filter" just works          |
| `sortBy(pagination, allowed, NEWEST_FIRST)` | The client's sort, only for `allowed` fields (no sorting by hidden columns) |
| `paginate(pagination, { findMany, count })` | Fetches the page and the total together → `{ data, meta }`                  |

A full example is the Coupon service in [How to create a new API](#4-service-couponservicets).

### Bad values are rejected

`src/middlewares/validateInput.ts` checks the shared query fields and URL ids for **every** route (nothing to add
per route). Empty values (`?page=`, `?limit=undefined`) count as "not sent".

| Request                         | Response                                       |
| ------------------------------- | ---------------------------------------------- |
| `?limit=abc`                    | 400 `limit must be a whole number`             |
| `?limit=5000`                   | 400 `limit must be between 1 and 1000`         |
| `?sortOrder=up`                 | 400 `sortOrder must be asc or desc`            |
| `?startDate=yesterday`          | 400 `startDate must be a date like 2024-12-31` |
| `?min_price=abc`                | 400 `min_price must be a number`               |
| `?page=1&page=2`                | 400 `page must be sent once`                   |
| `/brand/not-an-id`              | 400 `Invalid id.` (no database query)          |
| `/brand/<valid but unknown id>` | 404 `Brand not found.`                         |

For a route's **own** query fields (like `is_active` or `status`), add `query: listQuery.extend({ … })` to its
schema and use `validateRequest` (see step 3 above).

## API docs (Swagger)

Open **http://localhost:5007/docs**: every endpoint with its body, query and path fields, who may call it
(🌐 public · 🔒 staff + permission · 🔒 customer) and a **Try it out** button. Log in, copy `access_token`,
click **Authorize** and paste it. The raw OpenAPI file is at `/docs.json` (import it into Postman, or generate
a typed frontend client from it).

```
swagger/
├─ build.ts        reads the real routes: path, method, Zod schema (validateRequest), auth/staff/customer
├─ endpoints.ts    optional summaries and notes per endpoint, e.g. "POST /customer/otp/send"
├─ generate.ts     `npm run docs` → writes openapi.json
└─ openapi.json    the generated docs (committed; the server shows this file)
```

- New endpoints appear automatically — just run `npm run docs` after changing routes or schemas.
  A test fails if `openapi.json` is out of date, so it can't be forgotten.
- To explain an endpoint, add a line to `swagger/endpoints.ts` (`list: true` adds page/limit/search/sort).
- On by default in development, off in production. `API_DOCS=true` turns it on anywhere.

## Error tracking (Sentry)

Set `SENTRY_DSN` (sentry.io → new project → Node.js / Express → copy the DSN) and restart. Sentry then emails
you about, with the stack trace, URL and user id:

- request errors that became a **500** (not normal 4xx like "not found" or wrong password)
- background jobs that failed after all retries, and failed cron runs
- crashes (uncaught exceptions, unhandled promise rejections) and startup failures

Passwords, OTP codes, tokens, cookies, local variables and job data (SMS texts) are never sent — see
`src/shared/sentry.ts`. To report an error yourself: `reportError(err, { tags: { feature: "checkout" } })`.
Empty `SENTRY_DSN` (and every test run) = off.

## Background work

- **Jobs** (`src/jobs`): customer SMS on order placed / shipped / delivered / cancelled. With Redis they
  run through BullMQ (3 retries, exponential backoff); without Redis they run in-process.
- **Cron** (Asia/Dhaka, Postgres advisory lock so only one instance runs each job):
  - 09:00 — low-stock email to `ADMIN_ALERT_EMAILS`
  - 03:30 — delete audit logs older than `AUDIT_LOG_RETENTION_DAYS`

## Go live (deploy and get a live link)

The live link is **your domain** pointing at a server that runs the Docker image. Example:
`https://api.example.com`.

### 1. A server and a domain

- **Server:** any Linux VPS with Docker, e.g. DigitalOcean, Hetzner, Vultr, AWS Lightsail (1–2 GB RAM is
  enough to start). Install Docker: `curl -fsSL https://get.docker.com | sh`.
- **Domain:** at your domain provider (or Cloudflare), add a DNS record:
  `A   api   →   <your server's IP>`. After a few minutes `api.example.com` reaches the server.

### 2. Start the API on the server

```bash
git clone https://github.com/<you>/<repo>.git api && cd api
cp .env.example .env
```

In `.env` set at least:

```env
NODE_ENV=production
SERVER_BASE_URL=https://api.example.com
CORS_ORIGINS=https://example.com,https://admin.example.com   # your live frontends
JWT_ACCESS_SECRET=<openssl rand -hex 32>
JWT_REFRESH_SECRET=<openssl rand -hex 32>
POSTGRES_PASSWORD=<a long random password>
SMS_PROVIDER=alpha
SMS_API_KEY=<your real key>
# OTP_STATIC_CODE and SMS_BASE_URL must be empty in production
```

Then:

```bash
docker compose up -d --build                 # API + PostgreSQL + Redis
docker compose exec api npm run db:seed      # first time only: roles + super admin
```

The container applies migrations on every start (`RUN_MIGRATIONS=false` to turn that off), runs as a non-root
user and shuts down gracefully. **Change the super admin password** after the first login.

### 3. HTTPS (the real live link)

The API listens on port 5007. Put **Caddy** in front: it gets and renews the HTTPS certificate by itself.

```bash
sudo apt install -y caddy     # Ubuntu 24.04+ (older: caddyserver.com/docs/install)
echo 'api.example.com {
  reverse_proxy localhost:5007
}' | sudo tee /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

(nginx + certbot works too.) With one proxy in front, keep `TRUST_PROXY=1` so rate limits see real visitor IPs.

### 4. Check the live site in the browser

| Open                                    | Healthy                                                                                 | Problem                                                      |
| --------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `https://api.example.com`               | `"… API is running."`                                                                   | Not loading: DNS, Caddy or the container (see below)         |
| `https://api.example.com/api/v1/health` | `200` · `{"success":true,"message":"Server healthy","data":{"db":"up","redis":"up",…}}` | `503` · `"db":"down"`: the API runs but can't reach Postgres |
| `https://api.example.com/docs`          | Off in production (404). Turn on with `API_DOCS=true` if you need it                    |                                                              |

From a terminal: `curl https://api.example.com/api/v1/health`.

If the link doesn't load, on the server:

```bash
docker compose ps                    # every service "Up (healthy)"?
docker compose logs -f api           # the API's log (startup errors, e.g. a bad .env value)
curl localhost:5007/api/v1/health    # works here but not from outside → DNS / Caddy / firewall
```

**Keep watching it:** add the health URL to a free uptime monitor (e.g. UptimeRobot, Better Stack). It checks
every few minutes and emails you when the site is down. Sentry (`SENTRY_DSN`) emails you about crashes.

### 5. Updating the live site

```bash
git pull && docker compose up -d --build     # rebuild and restart; migrations run on start
```

Or automatically with **GitHub Actions**:

- `ci.yml`: every push / pull request runs lint, type check, migrations from scratch, tests, build and the
  Docker build.
- `deploy.yml`: a push to the `production` branch builds the image, pushes it to GHCR, connects to the server
  over SSH, restarts, and checks `/api/v1/health`. Repository secrets: `SSH_HOST`, `SSH_USER`, `SSH_KEY`,
  `DEPLOY_PATH`.

## Not built yet

Coupons, banner / top-bar / offer editors (they return empty data), courier integration, POS, reports.
