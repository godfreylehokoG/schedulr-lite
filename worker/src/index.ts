import { createRemoteJWKSet, jwtVerify } from "jose";
import { z, ZodError } from "zod";
import {
  addDaysIsoDate,
  daysBetweenInclusive,
  generateAvailabilitySlots,
  getZonedParts,
  normalizeUtcIso,
  validateCanonicalSlot,
  zonedTimeToUtc,
  type WorkingHourRecord,
} from "./time";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  EMAIL?: SendEmail;
  ENVIRONMENT?: string;
  PUBLIC_ORIGIN?: string;
  PUBLIC_APP_URL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  EMAIL_FROM_ADDRESS?: string;
  DEFAULT_OWNER_EMAIL?: string;
  DEV_ACCESS_EMAIL?: string;
}

type BookingStatus = "confirmed" | "cancelled" | "completed" | "no_show";

interface BusinessRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  timezone: string;
  practitioner_name: string;
  specialty: string;
  practice_phone: string;
  address: string;
  city: string;
  region: string;
  latitude: number | null;
  longitude: number | null;
  accent_color: string;
  listed: number;
  privacy_notice: string;
}

interface SettingsRow {
  slot_duration_minutes: number;
  owner_notification_email: string | null;
  turnstile_required: number;
  booking_horizon_days: number;
}

interface BookingRow {
  id: string;
  business_id: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  notes: string | null;
  appointment_start_utc: string;
  appointment_end_utc: string;
  canonical_slot_start_utc: string;
  status: BookingStatus;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

interface ManagedBookingRow extends BookingRow {
  business_slug: string;
  business_name: string;
  business_timezone: string;
  slot_duration_minutes: number;
  owner_notification_email: string | null;
  token_expires_at: string;
}

interface OwnerIdentity {
  email: string;
  source: "cloudflare-access" | "google" | "local-dev";
}

class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    public safeMessage: string,
  ) {
    super(safeMessage);
  }
}

const MAX_JSON_BYTES = 8192;
const MAX_AVAILABILITY_DAYS = 181;
const MANAGEMENT_TOKEN_TTL_AFTER_APPOINTMENT_MS = 30 * 24 * 60 * 60 * 1000;
const BOOKING_STATUSES: BookingStatus[] = ["confirmed", "cancelled", "completed", "no_show"];

const bookingRequestSchema = z.object({
  slotStartUtc: z.string().min(20).max(40),
  customerName: z.string().trim().min(1).max(120),
  customerEmail: z.string().trim().email().max(254),
  customerPhone: z.string().trim().max(40).optional().or(z.literal("")),
  notes: z.string().trim().max(1000).optional().or(z.literal("")),
  privacyAccepted: z.literal(true),
  turnstileToken: z.string().max(2048).optional().or(z.literal("")),
  idempotencyKey: z.string().trim().min(8).max(120),
});

const settingsSchema = z.object({
  businessName: z.string().trim().min(1).max(120),
  practitionerName: z.string().trim().min(1).max(120),
  specialty: z.string().trim().max(120),
  practicePhone: z.string().trim().max(40),
  address: z.string().trim().max(240),
  city: z.string().trim().max(100),
  region: z.string().trim().max(100),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  listed: z.boolean(),
  privacyNotice: z.string().trim().max(5000),
  description: z.string().trim().max(500),
  timezone: z.string().trim().min(1).max(80).refine(isValidTimeZone, "Invalid timezone."),
  slotDuration: z.number().int().refine((value) => [10, 15, 20, 30, 45, 60].includes(value)),
  bookingHorizonDays: z.number().int().min(7).max(180),
  ownerEmail: z.string().trim().email().max(254),
}).superRefine((settings, context) => {
  if (settings.listed && (!settings.city || !settings.specialty || settings.latitude === null || settings.longitude === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Add a specialty, city, and map coordinates before listing this practice." });
  }
  if (settings.listed && settings.privacyNotice.trim().length < 20) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Add practice-specific privacy details before listing this practice." });
  }
});

const workingHourSchema = z.object({
  day: z.number().int().min(0).max(6),
  enabled: z.boolean(),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
});

const workingHoursRequestSchema = z.object({
  workingHours: z.array(workingHourSchema).length(7),
});

const availabilityBlockSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  startTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  endTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  label: z.string().trim().min(1).max(100),
});

const createBusinessSchema = z.object({
  businessName: z.string().trim().min(2).max(120),
  practitionerName: z.string().trim().min(2).max(120),
  specialty: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(""),
  timezone: z.string().trim().min(1).max(80).refine(isValidTimeZone, "Invalid timezone."),
  city: z.string().trim().min(2).max(100),
  region: z.string().trim().max(100).default(""),
});

const statusRequestSchema = z.object({
  status: z.enum(["confirmed", "cancelled", "completed", "no_show"]),
});

const managementTokenSchema = z.string().trim().min(24).max(200);

const cancelBookingSchema = z.object({
  token: managementTokenSchema,
});

const rescheduleBookingSchema = z.object({
  token: managementTokenSchema,
  slotStartUtc: z.string().min(20).max(40),
});

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();
const googleJwks = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return corsResponse(request, env, null, 204);
    }

    try {
      if (url.pathname.startsWith("/api/")) {
        const response = await handleApi(request, env, url, ctx);
        return withCors(request, env, response);
      }

      return env.ASSETS.fetch(request);
    } catch (error) {
      return withCors(request, env, handleError(error, request));
    }
  },
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(Promise.all([sendDueAppointmentReminders(env), processPendingNotifications(env)]));
  },
};

async function handleApi(
  request: Request,
  env: Env,
  url: URL,
  ctx: ExecutionContext,
): Promise<Response> {
  const segments = url.pathname.split("/").filter(Boolean);

  if (segments[1] === "health" && request.method === "GET") {
    return jsonOk({ service: "zerobooker", status: "ok" });
  }

  if (segments[1] === "public") {
    if (segments[2] === "doctors" && request.method === "GET") {
      return searchDoctors(env, url);
    }
    return handlePublic(request, env, url, segments, ctx);
  }

  if (segments[1] === "owner") {
    return handleOwner(request, env, url, segments, ctx);
  }

  throw new HttpError(404, "not_found", "Endpoint not found.");
}

async function handlePublic(
  request: Request,
  env: Env,
  url: URL,
  segments: string[],
  ctx: ExecutionContext,
): Promise<Response> {
  if (segments[2] === "bookings") {
    if (request.method === "GET" && segments[3] === "manage" && segments[4]) {
      return getManagedBooking(request, env, segments[4]);
    }

    if (request.method === "POST" && segments[3] === "cancel") {
      return cancelManagedBooking(request, env, ctx);
    }

    if (request.method === "POST" && segments[3] === "reschedule") {
      return rescheduleManagedBooking(request, env, ctx);
    }
    if (request.method === "POST" && segments[3] === "delete") {
      return deleteManagedBooking(request, env);
    }
  }

  if (segments[2] !== "business" || !segments[3]) {
    throw new HttpError(404, "not_found", "Endpoint not found.");
  }

  const slug = segments[3];
  const bundle = await getBusinessBundleBySlug(env, slug);

  if (request.method === "GET" && segments.length === 4) {
    return jsonOk({ business: publicBusinessPayload(bundle, env) });
  }

  if (request.method === "GET" && segments[4] === "availability") {
    return jsonOk({
      availability: await getAvailability(env, bundle, url),
    });
  }

  if (request.method === "POST" && segments[4] === "bookings") {
    return createPublicBooking(request, env, bundle, ctx);
  }

  throw new HttpError(404, "not_found", "Endpoint not found.");
}

async function handleOwner(
  request: Request,
  env: Env,
  url: URL,
  segments: string[],
  ctx: ExecutionContext,
): Promise<Response> {
  const identity = await requireOwnerIdentity(request, env);

  if (request.method === "POST" && segments[2] === "businesses") {
    return createOwnerBusiness(request, env, identity);
  }

  if (request.method === "GET" && segments.length === 2) {
    return jsonOk({ identity });
  }

  if (request.method === "GET" && segments[2] === "notifications") {
    return jsonOk({ emailConfigured: Boolean(env.EMAIL && env.EMAIL_FROM_ADDRESS), senderAddress: env.EMAIL_FROM_ADDRESS || "" });
  }

  if (request.method === "POST" && segments[2] === "notifications" && segments[3] === "test") {
    if (!env.EMAIL || !env.EMAIL_FROM_ADDRESS) {
      throw new HttpError(503, "email_not_configured", "Email delivery is not configured yet.");
    }
    try {
      const result = await sendCloudflareEmail(env, {
        to: identity.email,
        subject: "Artemis Booking email delivery test",
        text: "Email delivery is working. Appointment confirmations and reminders can be sent to this account.",
        html: emailShell("<h1 style=\"font-size:22px\">Email delivery is working</h1><p>Appointment confirmations and reminders can be sent from Artemis Booking.</p>"),
      });
      return jsonOk({ sent: true, messageId: result.messageId });
    } catch (error) {
      console.error("Artemis Booking test email was rejected", error);
      const code = emailSendErrorCode(error);
      throw new HttpError(emailSendHttpStatus(code), code || "email_send_failed", emailSendErrorMessage(code));
    }
  }

  if (request.method === "GET" && segments[2] === "businesses") {
    const { results } = await env.DB.prepare(
      `SELECT b.id, b.slug, b.name, b.description, b.timezone, m.role
       FROM business_members m
       JOIN businesses b ON b.id = m.business_id
       WHERE m.email = ?
       ORDER BY b.name ASC`,
    )
      .bind(identity.email)
      .all<BusinessRow & { role: string }>();

    return jsonOk({ businesses: results.map((row) => ({ ...row, role: row.role })) });
  }

  if (segments[2] === "business" && segments[3]) {
    const businessId = segments[3];
    await requireBusinessMembership(env, businessId, identity.email);

    if (request.method === "GET" && segments[4] === "bookings") {
      return jsonOk({
        bookings: await getOwnerBookings(env, businessId, url),
      });
    }

    if (request.method === "GET" && segments[4] === "notifications") {
      const status = await env.DB.prepare(
        `SELECT COUNT(*) AS pending,
                SUM(CASE WHEN last_error IS NOT NULL THEN 1 ELSE 0 END) AS retrying
         FROM notification_outbox WHERE booking_id IN (
           SELECT id FROM bookings WHERE business_id = ?
         ) AND delivered_at IS NULL`,
      ).bind(businessId).first<{ pending: number; retrying: number | null }>();
      return jsonOk({ pending: status?.pending || 0, retrying: status?.retrying || 0 });
    }

    if (request.method === "GET" && segments[4] === "settings") {
      const bundle = await getBusinessBundleById(env, businessId);
      return jsonOk({ settings: ownerSettingsPayload(bundle) });
    }

    if (request.method === "PUT" && segments[4] === "settings") {
      return updateOwnerSettings(request, env, businessId);
    }

    if (request.method === "GET" && segments[4] === "working-hours") {
      const hours = await getWorkingHours(env, businessId);
      return jsonOk({ workingHours: hours.map(toClientWorkingHour) });
    }

    if (request.method === "PUT" && segments[4] === "working-hours") {
      return updateOwnerWorkingHours(request, env, businessId);
    }

    if (request.method === "GET" && segments[4] === "availability-blocks") {
      return listAvailabilityBlocks(env, businessId);
    }

    if (request.method === "POST" && segments[4] === "availability-blocks") {
      return createAvailabilityBlock(request, env, businessId);
    }

    if (request.method === "DELETE" && segments[4] === "availability-blocks" && segments[5]) {
      return deleteAvailabilityBlock(env, businessId, segments[5]);
    }
  }

  if (segments[2] === "bookings" && segments[3] && segments[4] === "status") {
    if (request.method !== "PATCH") {
      throw new HttpError(405, "method_not_allowed", "Method not allowed.");
    }

    return updateBookingStatus(request, env, segments[3], identity, ctx);
  }

  throw new HttpError(404, "not_found", "Endpoint not found.");
}

async function createOwnerBusiness(request: Request, env: Env, identity: OwnerIdentity) {
  const body = createBusinessSchema.parse(await readJson(request));
  const id = crypto.randomUUID();
  const baseSlug = `${body.practitionerName}-${body.city}`
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 54) || "clinic";
  let slug = baseSlug;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await env.DB.prepare("SELECT id FROM businesses WHERE slug = ?").bind(slug).first<{ id: string }>();
    if (!existing) break;
    slug = `${baseSlug}-${crypto.randomUUID().slice(0, 6)}`;
  }
  const now = new Date().toISOString();
  const statements = [
    env.DB.prepare(
      `INSERT INTO businesses (id, slug, name, description, timezone, practitioner_name, specialty, city, region, accent_color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '#0f766e')`,
    ).bind(id, slug, body.businessName, body.description, body.timezone, body.practitionerName, body.specialty, body.city, body.region),
    env.DB.prepare(
      `INSERT INTO business_settings (business_id, slot_duration_minutes, owner_notification_email, booking_horizon_days)
       VALUES (?, 30, ?, 60)`,
    ).bind(id, identity.email),
    env.DB.prepare(
      `INSERT INTO business_members (id, business_id, email, role) VALUES (?, ?, ?, 'owner')`,
    ).bind(crypto.randomUUID(), id, identity.email),
  ];
  const defaults = [
    [0, 0], [1, 1], [2, 1], [3, 1], [4, 1], [5, 1], [6, 0],
  ];
  for (const [weekday, enabled] of defaults) {
    statements.push(env.DB.prepare(
      `INSERT INTO working_hours (id, business_id, weekday, enabled, start_time, end_time, created_at, updated_at)
       VALUES (?, ?, ?, ?, '09:00', '17:00', ?, ?)`,
    ).bind(crypto.randomUUID(), id, weekday, enabled, now, now));
  }
  await env.DB.batch(statements);
  return jsonOk({ business: { id, slug, name: body.businessName } }, 201);
}

async function getBusinessBundleBySlug(env: Env, slug: string) {
  const business = await env.DB.prepare(
    `SELECT id, slug, name, description, timezone, practitioner_name, specialty,
            practice_phone, address, city, region, latitude, longitude, accent_color, listed, privacy_notice
     FROM businesses WHERE slug = ?`,
  )
    .bind(slug)
    .first<BusinessRow>();

  if (!business) {
    throw new HttpError(404, "business_not_found", "Business not found.");
  }

  const [settings, workingHours] = await Promise.all([
    getSettings(env, business.id),
    getWorkingHours(env, business.id),
  ]);

  return { business, settings, workingHours };
}

async function getBusinessBundleById(env: Env, id: string) {
  const business = await env.DB.prepare(
    `SELECT id, slug, name, description, timezone, practitioner_name, specialty,
            practice_phone, address, city, region, latitude, longitude, accent_color, listed, privacy_notice
     FROM businesses WHERE id = ?`,
  )
    .bind(id)
    .first<BusinessRow>();

  if (!business) {
    throw new HttpError(404, "business_not_found", "Business not found.");
  }

  const [settings, workingHours] = await Promise.all([
    getSettings(env, business.id),
    getWorkingHours(env, business.id),
  ]);

  return { business, settings, workingHours };
}

async function getSettings(env: Env, businessId: string): Promise<SettingsRow> {
  const settings = await env.DB.prepare(
    `SELECT slot_duration_minutes, owner_notification_email, turnstile_required,
            booking_horizon_days
     FROM business_settings
     WHERE business_id = ?`,
  )
    .bind(businessId)
    .first<SettingsRow>();

  if (!settings) {
    throw new HttpError(500, "settings_missing", "Business settings are not configured.");
  }

  return settings;
}

async function getWorkingHours(env: Env, businessId: string): Promise<WorkingHourRecord[]> {
  const { results } = await env.DB.prepare(
    `SELECT weekday, enabled, start_time, end_time
     FROM working_hours
     WHERE business_id = ?
     ORDER BY weekday ASC`,
  )
    .bind(businessId)
    .all<WorkingHourRecord>();

  return results;
}

async function getAvailability(
  env: Env,
  bundle: Awaited<ReturnType<typeof getBusinessBundleBySlug>>,
  url: URL,
) {
  const today = getZonedParts(new Date(), bundle.business.timezone).date;
  const from = url.searchParams.get("from") || today;
  const to = url.searchParams.get("to") || addDaysIsoDate(from, 30);

  validateDateRange(from, to);
  if (from < today || to > addDaysIsoDate(today, bundle.settings.booking_horizon_days)) {
    throw new HttpError(400, "outside_booking_window", "Choose a date within the clinic's booking window.");
  }

  const endExclusive = addDaysIsoDate(to, 1);
  const { results } = await env.DB.prepare(
    `SELECT canonical_slot_start_utc
     FROM bookings
     WHERE business_id = ?
       AND status = 'confirmed'
       AND appointment_start_utc >= ?
       AND appointment_start_utc < ?`,
  )
    .bind(
      bundle.business.id,
      zonedTimeToUtc(from, "00:00", bundle.business.timezone).toISOString(),
      zonedTimeToUtc(endExclusive, "00:00", bundle.business.timezone).toISOString(),
    )
    .all<{ canonical_slot_start_utc: string }>();

  const bookedStarts = new Set(results.map((row) => normalizeUtcIso(row.canonical_slot_start_utc)));
  const slots = generateAvailabilitySlots(
    from,
    to,
    bundle.business.timezone,
    bundle.settings.slot_duration_minutes,
    bundle.workingHours,
    bookedStarts,
  );
  const blocks = await env.DB.prepare(
    `SELECT start_utc, end_utc FROM availability_blocks
     WHERE business_id = ? AND start_utc < ? AND end_utc > ?`,
  ).bind(
    bundle.business.id,
    zonedTimeToUtc(endExclusive, "00:00", bundle.business.timezone).toISOString(),
    zonedTimeToUtc(from, "00:00", bundle.business.timezone).toISOString(),
  ).all<{ start_utc: string; end_utc: string }>();
  return slots.filter((slot) => !blocks.results.some((block) =>
    new Date(slot.startUtc).getTime() < new Date(block.end_utc).getTime() &&
    new Date(slot.endUtc).getTime() > new Date(block.start_utc).getTime(),
  ));
}

async function assertSlotUnblocked(env: Env, businessId: string, startUtc: string, endUtc: string) {
  const block = await env.DB.prepare(
    `SELECT id FROM availability_blocks
     WHERE business_id = ? AND start_utc < ? AND end_utc > ? LIMIT 1`,
  ).bind(businessId, endUtc, startUtc).first<{ id: string }>();
  if (block) throw new HttpError(409, "slot_blocked", "This time is no longer available. Please choose another slot.");
}

async function searchDoctors(env: Env, url: URL): Promise<Response> {
  const query = (url.searchParams.get("q") || "").trim().slice(0, 120);
  const latitudeValue = url.searchParams.get("lat");
  const longitudeValue = url.searchParams.get("lng");
  const latitude = Number(latitudeValue);
  const longitude = Number(longitudeValue);
  const hasLocation = latitudeValue !== null && longitudeValue !== null && Number.isFinite(latitude) && Number.isFinite(longitude);
  const pattern = `%${query}%`;
  const { results } = await env.DB.prepare(
    `SELECT slug, name, description, practitioner_name, specialty, practice_phone,
            address, city, region, latitude, longitude
     FROM businesses
     WHERE listed = 1 AND (? = '' OR name LIKE ? OR practitioner_name LIKE ? OR
           specialty LIKE ? OR city LIKE ? OR region LIKE ?)
     ORDER BY name ASC LIMIT 500`,
  ).bind(query, pattern, pattern, pattern, pattern, pattern).all<BusinessRow>();

  const doctors = results.map((doctor) => {
    const distanceKm = hasLocation && doctor.latitude !== null && doctor.longitude !== null
      ? haversineKm(latitude, longitude, doctor.latitude, doctor.longitude)
      : undefined;
    return {
      slug: doctor.slug,
      businessName: doctor.name,
      practitionerName: doctor.practitioner_name,
      specialty: doctor.specialty,
      description: doctor.description,
      practicePhone: doctor.practice_phone,
      address: doctor.address,
      city: doctor.city,
      region: doctor.region,
      latitude: doctor.latitude,
      longitude: doctor.longitude,
      ...(distanceKm === undefined ? {} : { distanceKm: Math.round(distanceKm * 10) / 10 }),
    };
  }).sort((a, b) => {
    if (hasLocation) return (a.distanceKm ?? Number.POSITIVE_INFINITY) - (b.distanceKm ?? Number.POSITIVE_INFINITY);
    return `${a.city} ${a.practitionerName}`.localeCompare(`${b.city} ${b.practitionerName}`);
  });

  return jsonOk({ doctors });
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const dLat = radians(lat2 - lat1);
  const dLon = radians(lon2 - lon1);
  const value = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function listAvailabilityBlocks(env: Env, businessId: string) {
  const { results } = await env.DB.prepare(
    `SELECT id, start_utc, end_utc, label FROM availability_blocks
     WHERE business_id = ? AND end_utc > ? ORDER BY start_utc ASC LIMIT 200`,
  ).bind(businessId, new Date().toISOString()).all<{ id: string; start_utc: string; end_utc: string; label: string }>();
  return jsonOk({ blocks: results.map((block) => ({ id: block.id, startUtc: block.start_utc, endUtc: block.end_utc, label: block.label })) });
}

async function createAvailabilityBlock(request: Request, env: Env, businessId: string) {
  const body = availabilityBlockSchema.parse(await readJson(request));
  const bundle = await getBusinessBundleById(env, businessId);
  const start = zonedTimeToUtc(body.date, body.startTime, bundle.business.timezone);
  const end = zonedTimeToUtc(body.date, body.endTime, bundle.business.timezone);
  if (end.getTime() <= start.getTime() || start.getTime() <= Date.now()) {
    throw new HttpError(400, "invalid_block", "Choose a future time range with an end after its start.");
  }
  const appointmentConflict = await env.DB.prepare(
    `SELECT id FROM bookings WHERE business_id = ? AND status = 'confirmed'
     AND appointment_start_utc < ? AND appointment_end_utc > ? LIMIT 1`,
  ).bind(businessId, end.toISOString(), start.toISOString()).first<{ id: string }>();
  if (appointmentConflict) {
    throw new HttpError(409, "appointment_conflict", "There is already a patient booking during part of this time. Cancel or reschedule it first.");
  }
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO availability_blocks (id, business_id, start_utc, end_utc, label)
     VALUES (?, ?, ?, ?, ?)`,
  ).bind(id, businessId, start.toISOString(), end.toISOString(), body.label).run();
  return jsonOk({ block: { id, startUtc: start.toISOString(), endUtc: end.toISOString(), label: body.label } }, 201);
}

async function deleteAvailabilityBlock(env: Env, businessId: string, blockId: string) {
  const result = await env.DB.prepare(
    `DELETE FROM availability_blocks WHERE id = ? AND business_id = ?`,
  ).bind(blockId, businessId).run();
  if (!result.meta.changes) throw new HttpError(404, "block_not_found", "Unavailable time not found.");
  return jsonOk({ deleted: true });
}

async function createPublicBooking(
  request: Request,
  env: Env,
  bundle: Awaited<ReturnType<typeof getBusinessBundleBySlug>>,
  ctx: ExecutionContext,
): Promise<Response> {
  const body = bookingRequestSchema.parse(await readJson(request));
  const customerEmail = normalizeEmail(body.customerEmail);
  const customerPhone = normalizePhone(body.customerPhone);
  const idempotencyKey = body.idempotencyKey.trim();

  await verifyTurnstile(request, env, body.turnstileToken, idempotencyKey);

  const slot = validateCanonicalSlot(
    body.slotStartUtc,
    bundle.business.timezone,
    bundle.settings.slot_duration_minutes,
    bundle.workingHours,
  );
  await assertSlotUnblocked(env, bundle.business.id, slot.startUtc, slot.endUtc);

  const latestBookableDate = addDaysIsoDate(
    getZonedParts(new Date(), bundle.business.timezone).date,
    bundle.settings.booking_horizon_days,
  );
  if (slot.localDate > latestBookableDate) {
    throw new HttpError(400, "outside_booking_window", "That time is outside the clinic's booking window.");
  }

  if (new Date(slot.startUtc).getTime() < Date.now() - 60_000) {
    throw new HttpError(400, "slot_in_past", "Please choose a future slot.");
  }

  const existingIdempotent = await getBookingByIdempotencyKey(
    env,
    bundle.business.id,
    idempotencyKey,
  );

  if (existingIdempotent) {
    return jsonOk({ confirmation: publicConfirmation(existingIdempotent, bundle.business) });
  }

  const bookingId = crypto.randomUUID();
  const eventId = crypto.randomUUID();
  const now = new Date().toISOString();
  const managementToken = await newManagementToken(slot.endUtc);
  const notificationId = crypto.randomUUID();

  try {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO bookings (
          id,
          business_id,
          customer_name,
          customer_email,
          customer_phone,
          notes,
          privacy_consent_at,
          appointment_start_utc,
          appointment_end_utc,
          canonical_slot_start_utc,
          status,
          idempotency_key,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, ?)`,
      ).bind(
        bookingId,
        bundle.business.id,
        body.customerName.trim(),
        customerEmail,
        customerPhone,
        cleanOptionalText(body.notes),
        now,
        slot.startUtc,
        slot.endUtc,
        slot.startUtc,
        idempotencyKey,
        now,
        now,
      ),
      env.DB.prepare(
        `INSERT INTO booking_events (
          id,
          booking_id,
          business_id,
          actor_email,
          event_type,
          from_status,
          to_status,
          metadata,
          created_at
        )
        VALUES (?, ?, ?, NULL, 'created', NULL, 'confirmed', ?, ?)`,
      ).bind(
        eventId,
        bookingId,
        bundle.business.id,
        JSON.stringify({ source: "public_booking" }),
        now,
      ),
      env.DB.prepare(
        `INSERT INTO customer_cancellation_tokens (
          token_hash,
          booking_id,
          business_id,
          expires_at,
          created_at
        )
        VALUES (?, ?, ?, ?, ?)`,
      ).bind(
        managementToken.hash,
        bookingId,
        bundle.business.id,
        managementToken.expiresAt,
        now,
      ),
      queueNotificationStatement(env, notificationId, bookingId, "booking", 0, now),
    ]);
  } catch (error) {
    const idempotentAfterRace = await getBookingByIdempotencyKey(
      env,
      bundle.business.id,
      idempotencyKey,
    );
    if (idempotentAfterRace) {
      return jsonOk({ confirmation: publicConfirmation(idempotentAfterRace, bundle.business) });
    }

    const conflictingBooking = await env.DB.prepare(
      `SELECT id
       FROM bookings
       WHERE business_id = ?
         AND canonical_slot_start_utc = ?
         AND status = 'confirmed'
       LIMIT 1`,
    )
      .bind(bundle.business.id, slot.startUtc)
      .first<{ id: string }>();

    if (conflictingBooking) {
      throw new HttpError(
        409,
        "slot_conflict",
        "This time has just been booked. Please choose another slot.",
      );
    }

    throw error;
  }

  const booking = await getBookingById(env, bookingId);
  const appBaseUrl = getAppBaseUrl(env, request);
  const manageUrl = buildManageUrl(appBaseUrl, managementToken.token);
  const googleCalendarUrl = buildGoogleCalendarUrl(booking, bundle.business, manageUrl);

  runInBackground(
    ctx,
    deliverNotification(env, notificationId, () => sendBookingEmails(env, booking, bundle.business, bundle.settings, {
      manageUrl,
      googleCalendarUrl,
      sequence: 0,
    })),
  );

  return jsonOk(
    {
      confirmation: publicConfirmation(booking, bundle.business, {
        manageUrl,
        googleCalendarUrl,
      }),
    },
    201,
  );
}

async function getManagedBooking(
  request: Request,
  env: Env,
  tokenSegment: string,
): Promise<Response> {
  const token = managementTokenSchema.parse(decodeURIComponent(tokenSegment));
  const { booking } = await getManagedBookingByToken(env, token);
  return jsonOk({
    booking: managedBookingPayload(booking, getAppBaseUrl(env, request), token),
  });
}

async function cancelManagedBooking(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const body = cancelBookingSchema.parse(await readJson(request));
  const { booking, tokenHash } = await getManagedBookingByToken(env, body.token);

  if (booking.status === "cancelled") {
    return jsonOk({
      booking: managedBookingPayload(booking, getAppBaseUrl(env, request), body.token),
    });
  }

  if (booking.status !== "confirmed") {
    throw new HttpError(409, "booking_not_active", "This booking can no longer be cancelled.");
  }

  if (new Date(booking.appointment_start_utc).getTime() <= Date.now()) {
    throw new HttpError(409, "booking_in_past", "Past bookings cannot be cancelled from this link.");
  }

  const now = new Date().toISOString();
  const notificationId = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE bookings
       SET status = 'cancelled', updated_at = ?
       WHERE id = ?`,
    ).bind(now, booking.id),
    env.DB.prepare(
      `INSERT INTO booking_events (
        id,
        booking_id,
        business_id,
        actor_email,
        event_type,
        from_status,
        to_status,
        metadata,
        created_at
      )
      VALUES (?, ?, ?, ?, 'status_changed', 'confirmed', 'cancelled', ?, ?)`,
    ).bind(
      crypto.randomUUID(),
      booking.id,
      booking.business_id,
      booking.customer_email,
      JSON.stringify({ source: "public_manage_link" }),
      now,
    ),
    queueNotificationStatement(env, notificationId, booking.id, "cancel", 1, now),
  ]);

  const updated = await getManagedBookingById(env, booking.id, tokenHash);
  const appBaseUrl = getAppBaseUrl(env, request);
  const manageUrl = buildManageUrl(appBaseUrl, body.token);

  runInBackground(
    ctx,
    deliverNotification(env, notificationId, () => sendCancellationEmail(env, updated, businessFromManaged(updated), settingsFromManaged(updated), {
      manageUrl,
      sequence: 1,
    })),
  );

  return jsonOk({
    booking: managedBookingPayload(updated, appBaseUrl, body.token),
  });
}

async function deleteManagedBooking(request: Request, env: Env): Promise<Response> {
  const body = cancelBookingSchema.parse(await readJson(request));
  const { booking } = await getManagedBookingByToken(env, body.token);
  if (booking.status === "confirmed" && new Date(booking.appointment_start_utc).getTime() > Date.now()) {
    throw new HttpError(409, "booking_must_be_cancelled", "Cancel the upcoming appointment before deleting its details.");
  }
  await env.DB.prepare("DELETE FROM bookings WHERE id = ? AND business_id = ?")
    .bind(booking.id, booking.business_id).run();
  return jsonOk({ deleted: true });
}

async function rescheduleManagedBooking(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  const body = rescheduleBookingSchema.parse(await readJson(request));
  const { booking, tokenHash } = await getManagedBookingByToken(env, body.token);

  if (booking.status !== "confirmed") {
    throw new HttpError(409, "booking_not_active", "This booking can no longer be rescheduled.");
  }

  if (new Date(booking.appointment_start_utc).getTime() <= Date.now()) {
    throw new HttpError(409, "booking_in_past", "Past bookings cannot be rescheduled from this link.");
  }

  const bundle = await getBusinessBundleById(env, booking.business_id);
  const slot = validateCanonicalSlot(
    body.slotStartUtc,
    bundle.business.timezone,
    bundle.settings.slot_duration_minutes,
    bundle.workingHours,
  );
  await assertSlotUnblocked(env, booking.business_id, slot.startUtc, slot.endUtc);

  const latestBookableDate = addDaysIsoDate(
    getZonedParts(new Date(), bundle.business.timezone).date,
    bundle.settings.booking_horizon_days,
  );
  if (slot.localDate > latestBookableDate) {
    throw new HttpError(400, "outside_booking_window", "That time is outside the clinic's booking window.");
  }

  if (new Date(slot.startUtc).getTime() < Date.now() - 60_000) {
    throw new HttpError(400, "slot_in_past", "Please choose a future slot.");
  }

  if (normalizeUtcIso(booking.canonical_slot_start_utc) === slot.startUtc) {
    return jsonOk({
      booking: managedBookingPayload(booking, getAppBaseUrl(env, request), body.token),
    });
  }

  const conflictingBooking = await env.DB.prepare(
    `SELECT id
     FROM bookings
     WHERE business_id = ?
       AND canonical_slot_start_utc = ?
       AND status = 'confirmed'
       AND id != ?
     LIMIT 1`,
  )
    .bind(booking.business_id, slot.startUtc, booking.id)
    .first<{ id: string }>();

  if (conflictingBooking) {
    throw new HttpError(
      409,
      "slot_conflict",
      "This time has just been booked. Please choose another slot.",
    );
  }

  const now = new Date().toISOString();
  const notificationId = crypto.randomUUID();

  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE bookings
         SET appointment_start_utc = ?,
             appointment_end_utc = ?,
             canonical_slot_start_utc = ?,
             updated_at = ?
         WHERE id = ? AND status = 'confirmed'`,
      ).bind(slot.startUtc, slot.endUtc, slot.startUtc, now, booking.id),
      env.DB.prepare(
        `INSERT INTO booking_events (
          id,
          booking_id,
          business_id,
          actor_email,
          event_type,
          from_status,
          to_status,
          metadata,
          created_at
        )
        VALUES (?, ?, ?, ?, 'status_changed', 'confirmed', 'confirmed', ?, ?)`,
      ).bind(
        crypto.randomUUID(),
        booking.id,
        booking.business_id,
        booking.customer_email,
        JSON.stringify({
          source: "public_reschedule",
          fromStartUtc: booking.appointment_start_utc,
          toStartUtc: slot.startUtc,
        }),
        now,
      ),
      queueNotificationStatement(env, notificationId, booking.id, "reschedule", 1, now),
    ]);
  } catch (error) {
    const conflictAfterRace = await env.DB.prepare(
      `SELECT id
       FROM bookings
       WHERE business_id = ?
         AND canonical_slot_start_utc = ?
         AND status = 'confirmed'
         AND id != ?
       LIMIT 1`,
    )
      .bind(booking.business_id, slot.startUtc, booking.id)
      .first<{ id: string }>();

    if (conflictAfterRace) {
      throw new HttpError(
        409,
        "slot_conflict",
        "This time has just been booked. Please choose another slot.",
      );
    }

    throw error;
  }

  const updated = await getManagedBookingById(env, booking.id, tokenHash);
  const appBaseUrl = getAppBaseUrl(env, request);
  const manageUrl = buildManageUrl(appBaseUrl, body.token);
  const googleCalendarUrl = buildGoogleCalendarUrl(updated, businessFromManaged(updated), manageUrl);

  runInBackground(
    ctx,
    deliverNotification(env, notificationId, () => sendBookingEmails(env, updated, businessFromManaged(updated), settingsFromManaged(updated), {
      manageUrl,
      googleCalendarUrl,
      sequence: 1,
    })),
  );

  return jsonOk({
    booking: managedBookingPayload(updated, appBaseUrl, body.token),
  });
}

async function getManagedBookingByToken(env: Env, token: string) {
  const tokenHash = await hashToken(token);
  const booking = await env.DB.prepare(
    `SELECT
       b.*,
       business.slug AS business_slug,
       business.name AS business_name,
       business.timezone AS business_timezone,
       settings.slot_duration_minutes,
       settings.owner_notification_email,
       token.expires_at AS token_expires_at
     FROM customer_cancellation_tokens token
     JOIN bookings b ON b.id = token.booking_id
     JOIN businesses business ON business.id = b.business_id
     JOIN business_settings settings ON settings.business_id = b.business_id
     WHERE token.token_hash = ?
     LIMIT 1`,
  )
    .bind(tokenHash)
    .first<ManagedBookingRow>();

  if (!booking) {
    throw new HttpError(404, "manage_link_not_found", "This booking link was not found.");
  }

  if (new Date(booking.token_expires_at).getTime() <= Date.now()) {
    throw new HttpError(410, "manage_link_expired", "This booking link has expired.");
  }

  await env.DB.prepare(
    `UPDATE customer_cancellation_tokens
     SET last_used_at = ?
     WHERE token_hash = ?`,
  )
    .bind(new Date().toISOString(), tokenHash)
    .run();

  return { booking, tokenHash };
}

async function getManagedBookingById(
  env: Env,
  bookingId: string,
  tokenHash: string,
): Promise<ManagedBookingRow> {
  const booking = await env.DB.prepare(
    `SELECT
       b.*,
       business.slug AS business_slug,
       business.name AS business_name,
       business.timezone AS business_timezone,
       settings.slot_duration_minutes,
       settings.owner_notification_email,
       token.expires_at AS token_expires_at
     FROM bookings b
     JOIN businesses business ON business.id = b.business_id
     JOIN business_settings settings ON settings.business_id = b.business_id
     JOIN customer_cancellation_tokens token ON token.booking_id = b.id
     WHERE b.id = ? AND token.token_hash = ?
     LIMIT 1`,
  )
    .bind(bookingId, tokenHash)
    .first<ManagedBookingRow>();

  if (!booking) {
    throw new HttpError(404, "booking_not_found", "Booking not found.");
  }

  return booking;
}

function managedBookingPayload(booking: ManagedBookingRow, appBaseUrl: string, token: string) {
  const localStart = getZonedParts(new Date(booking.appointment_start_utc), booking.business_timezone);
  const localEnd = getZonedParts(new Date(booking.appointment_end_utc), booking.business_timezone);
  const business = businessFromManaged(booking);
  const manageUrl = buildManageUrl(appBaseUrl, token);
  const isFuture = new Date(booking.appointment_start_utc).getTime() > Date.now();

  return {
    id: booking.id,
    businessId: booking.business_id,
    businessSlug: booking.business_slug,
    businessName: booking.business_name,
    timezone: booking.business_timezone,
    status: booking.status,
    customerName: booking.customer_name,
    customerEmail: booking.customer_email,
    customerPhone: booking.customer_phone || "",
    notes: booking.notes || "",
    date: localStart.date,
    startTime: localStart.time,
    endTime: localEnd.time,
    appointmentStartUtc: booking.appointment_start_utc,
    appointmentEndUtc: booking.appointment_end_utc,
    manageUrl,
    googleCalendarUrl: buildGoogleCalendarUrl(booking, business, manageUrl),
    canCancel: booking.status === "confirmed" && isFuture,
    canReschedule: booking.status === "confirmed" && isFuture,
    createdAt: booking.created_at,
    updatedAt: booking.updated_at,
  };
}

async function getOwnerBookings(env: Env, businessId: string, url: URL) {
  const from = url.searchParams.get("from");
  const to = url.searchParams.get("to");

  let sql = `SELECT *
             FROM bookings
             WHERE business_id = ?`;
  const bindings: unknown[] = [businessId];

  if (from && to) {
    validateDateRange(from, to);
    sql += ` AND appointment_start_utc >= ? AND appointment_start_utc < ?`;
    bindings.push(`${from}T00:00:00.000Z`, `${addDaysIsoDate(to, 1)}T00:00:00.000Z`);
  }

  sql += ` ORDER BY appointment_start_utc ASC`;

  const { results } = await env.DB.prepare(sql)
    .bind(...bindings)
    .all<BookingRow>();

  return results.map(mapOwnerBooking);
}

async function updateOwnerSettings(
  request: Request,
  env: Env,
  businessId: string,
): Promise<Response> {
  const body = settingsSchema.parse(await readJson(request));
  const now = new Date().toISOString();

  await env.DB.batch([
    env.DB.prepare(
      `UPDATE businesses
       SET name = ?, description = ?, timezone = ?, practitioner_name = ?, specialty = ?,
           practice_phone = ?, address = ?, city = ?, region = ?, latitude = ?, longitude = ?,
           accent_color = ?, listed = ?, privacy_notice = ?, updated_at = ?
       WHERE id = ?`,
    ).bind(
      body.businessName, body.description, body.timezone, body.practitionerName, body.specialty,
      body.practicePhone, body.address, body.city, body.region, body.latitude, body.longitude,
      body.accentColor, body.listed ? 1 : 0, body.privacyNotice, now, businessId,
    ),
    env.DB.prepare(
      `UPDATE business_settings
       SET slot_duration_minutes = ?, owner_notification_email = ?, booking_horizon_days = ?, updated_at = ?
       WHERE business_id = ?`,
    ).bind(body.slotDuration, cleanOptionalText(body.ownerEmail), body.bookingHorizonDays, now, businessId),
  ]);

  const bundle = await getBusinessBundleById(env, businessId);
  return jsonOk({ settings: ownerSettingsPayload(bundle) });
}

async function updateOwnerWorkingHours(
  request: Request,
  env: Env,
  businessId: string,
): Promise<Response> {
  const body = workingHoursRequestSchema.parse(await readJson(request));
  const weekdays = new Set(body.workingHours.map((entry) => entry.day));
  if (weekdays.size !== 7) {
    throw new HttpError(400, "invalid_working_hours", "Working hours must include each weekday once.");
  }

  const now = new Date().toISOString();
  const statements = body.workingHours.map((entry) =>
    env.DB.prepare(
      `INSERT INTO working_hours (
        id,
        business_id,
        weekday,
        enabled,
        start_time,
        end_time,
        created_at,
        updated_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id, weekday)
      DO UPDATE SET
        enabled = excluded.enabled,
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        updated_at = excluded.updated_at`,
    ).bind(
      crypto.randomUUID(),
      businessId,
      entry.day,
      entry.enabled ? 1 : 0,
      entry.startTime,
      entry.endTime,
      now,
      now,
    ),
  );

  await env.DB.batch(statements);

  const workingHours = await getWorkingHours(env, businessId);
  return jsonOk({ workingHours: workingHours.map(toClientWorkingHour) });
}

async function updateBookingStatus(
  request: Request,
  env: Env,
  bookingId: string,
  identity: OwnerIdentity,
  ctx: ExecutionContext,
): Promise<Response> {
  const body = statusRequestSchema.parse(await readJson(request));
  const booking = await getBookingById(env, bookingId);
  await requireBusinessMembership(env, booking.business_id, identity.email);

  if (booking.status === body.status) {
    return jsonOk({ booking: mapOwnerBooking(booking) });
  }

  const eventId = crypto.randomUUID();
  const now = new Date().toISOString();
  const notificationId = body.status === "cancelled" && booking.status !== "cancelled"
    ? crypto.randomUUID()
    : null;

  try {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE bookings
         SET status = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(body.status, now, bookingId),
      env.DB.prepare(
        `INSERT INTO booking_events (
          id,
          booking_id,
          business_id,
          actor_email,
          event_type,
          from_status,
          to_status,
          metadata,
          created_at
        )
        VALUES (?, ?, ?, ?, 'status_changed', ?, ?, ?, ?)`,
      ).bind(
        eventId,
        bookingId,
        booking.business_id,
        identity.email,
        booking.status,
        body.status,
        JSON.stringify({ source: "owner_api" }),
        now,
      ),
      ...(notificationId ? [queueNotificationStatement(env, notificationId, bookingId, "cancel", 1, now)] : []),
    ]);
  } catch (error) {
    if (body.status === "confirmed") {
      throw new HttpError(
        409,
        "slot_conflict",
        "This time has just been booked. Please choose another slot.",
      );
    }

    throw error;
  }

  const updatedBooking = await getBookingById(env, bookingId);
  if (body.status === "cancelled" && booking.status !== "cancelled") {
    const bundle = await getBusinessBundleById(env, booking.business_id);
    runInBackground(ctx, deliverNotification(env, notificationId!, () => sendProviderCancellationEmail(env, updatedBooking, bundle.business)));
  }
  return jsonOk({ booking: mapOwnerBooking(updatedBooking) });
}

function runInBackground(ctx: ExecutionContext, promise: Promise<unknown>) {
  const guarded = promise.catch((error) => {
    console.error("Artemis Booking background task failed", error);
  });
  const maybeCtx = ctx as { waitUntil?: (promise: Promise<unknown>) => void };

  if (typeof maybeCtx.waitUntil === "function") {
    maybeCtx.waitUntil(guarded);
    return;
  }

  void guarded;
}

function queueNotificationStatement(
  env: Env,
  id: string,
  bookingId: string,
  kind: "booking" | "reschedule" | "cancel",
  sequence: number,
  now: string,
) {
  return env.DB.prepare(
    `INSERT INTO notification_outbox (id, booking_id, kind, sequence, created_at, next_attempt_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(id, bookingId, kind, sequence, now, now);
}

async function deliverNotification(env: Env, notificationId: string, send: () => Promise<void>) {
  try {
    await send();
    await env.DB.prepare(
      `UPDATE notification_outbox SET delivered_at = ?, attempts = attempts + 1, last_error = NULL
       WHERE id = ? AND delivered_at IS NULL`,
    ).bind(new Date().toISOString(), notificationId).run();
  } catch (error) {
    const row = await env.DB.prepare("SELECT attempts FROM notification_outbox WHERE id = ?")
      .bind(notificationId).first<{ attempts: number }>();
    const attempts = (row?.attempts || 0) + 1;
    const retryMinutes = Math.min(360, 5 * 2 ** Math.min(attempts, 6));
    await env.DB.prepare(
      `UPDATE notification_outbox SET attempts = ?, next_attempt_at = ?, last_error = ?
       WHERE id = ? AND delivered_at IS NULL`,
    ).bind(
      attempts,
      new Date(Date.now() + retryMinutes * 60_000).toISOString(),
      (error instanceof Error ? error.message : String(error)).slice(0, 500),
      notificationId,
    ).run();
    throw error;
  }
}

async function processPendingNotifications(env: Env) {
  const now = new Date().toISOString();
  const { results } = await env.DB.prepare(
    `SELECT id, booking_id, kind, sequence, attempts FROM notification_outbox
     WHERE delivered_at IS NULL AND next_attempt_at <= ?
     ORDER BY created_at ASC LIMIT 50`,
  ).bind(now).all<{ id: string; booking_id: string; kind: "booking" | "reschedule" | "cancel"; sequence: number; attempts: number }>();

  for (const item of results) {
    const claimedUntil = new Date(Date.now() + 10 * 60_000).toISOString();
    const claim = await env.DB.prepare(
      `UPDATE notification_outbox SET next_attempt_at = ?
       WHERE id = ? AND delivered_at IS NULL AND next_attempt_at <= ?`,
    ).bind(claimedUntil, item.id, now).run();
    if (!claim.meta.changes) continue;

    try {
      await deliverNotification(env, item.id, async () => {
        const booking = await getBookingById(env, item.booking_id);
        const bundle = await getBusinessBundleById(env, booking.business_id);
        if (item.kind !== "cancel" && booking.status !== "confirmed") return;

        const token = await newManagementToken(booking.appointment_end_utc);
        const tokenNow = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO customer_cancellation_tokens (token_hash, booking_id, business_id, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        ).bind(token.hash, booking.id, booking.business_id, token.expiresAt, tokenNow).run();
        const manageUrl = buildManageUrl(
          (env.PUBLIC_APP_URL || "").trim().replace(/\/$/, ""),
          token.token,
        );
        if (!env.PUBLIC_APP_URL) throw new Error("PUBLIC_APP_URL must be configured to retry booking email.");

        if (item.kind === "cancel") {
          const managed = await getManagedBookingById(env, booking.id, token.hash);
          await sendCancellationEmail(env, managed, bundle.business, bundle.settings, { manageUrl, sequence: item.sequence });
        } else {
          const googleCalendarUrl = buildGoogleCalendarUrl(booking, bundle.business, manageUrl);
          await sendBookingEmails(env, booking, bundle.business, bundle.settings, {
            manageUrl,
            googleCalendarUrl,
            sequence: item.kind === "reschedule" ? Math.max(1, item.sequence) : 0,
          });
        }
      });
    } catch (error) {
      console.error("Queued appointment notification delivery failed", { notificationId: item.id, error });
    }
  }
}

async function sendDueAppointmentReminders(env: Env) {
  const now = new Date();
  const soon = new Date(now.getTime() + 25 * 60 * 60 * 1000);
  const { results } = await env.DB.prepare(
    `SELECT id FROM bookings
     WHERE status = 'confirmed' AND reminder_sent_at IS NULL
       AND appointment_start_utc > ? AND appointment_start_utc <= ?
     ORDER BY appointment_start_utc ASC LIMIT 100`,
  ).bind(now.toISOString(), soon.toISOString()).all<{ id: string }>();

  for (const row of results) {
    try {
      const booking = await getBookingById(env, row.id);
      const bundle = await getBusinessBundleById(env, booking.business_id);
      const display = bookingDisplay(booking, bundle.business);
      await sendCloudflareEmail(env, {
        to: booking.customer_email,
        subject: `Reminder: your appointment with ${bundle.business.name}`,
        text: [
          `Hi ${booking.customer_name},`,
          "",
          `This is a reminder of your appointment tomorrow or soon with ${bundle.business.name}.`,
          `Time: ${display.date} at ${display.startTime} (${bundle.business.timezone})`,
          "",
          "Use the manage link in your original confirmation if you need to make a change.",
        ].join("\n"),
        html: emailShell(`<h1 style="font-size:22px">Appointment reminder</h1><p>Hi ${escapeHtml(booking.customer_name)},</p><p>This is a reminder of your appointment with ${escapeHtml(bundle.business.name)}.</p><p><strong>${escapeHtml(display.date)} at ${escapeHtml(display.startTime)}</strong><br>${escapeHtml(bundle.business.timezone)}</p>`),
      });
      await env.DB.prepare("UPDATE bookings SET reminder_sent_at = ? WHERE id = ? AND reminder_sent_at IS NULL")
        .bind(new Date().toISOString(), booking.id).run();
    } catch (error) {
      console.error("Appointment reminder delivery failed", { bookingId: row.id, error });
    }
  }
}

async function sendProviderCancellationEmail(env: Env, booking: BookingRow, business: BusinessRow) {
  const display = bookingDisplay(booking, business);
  await sendCloudflareEmail(env, {
    to: booking.customer_email,
    subject: `Appointment cancelled by ${business.name}`,
    text: [
      `Hi ${booking.customer_name},`,
      "",
      `The practice has cancelled your appointment on ${display.date} at ${display.startTime}.`,
      "Please contact the practice to arrange another time.",
      business.practice_phone ? `Phone: ${business.practice_phone}` : "",
    ].filter(Boolean).join("\n"),
    html: emailShell(`<h1 style="font-size:22px">Appointment cancelled</h1><p>Hi ${escapeHtml(booking.customer_name)},</p><p>The practice has cancelled your appointment on <strong>${escapeHtml(display.date)} at ${escapeHtml(display.startTime)}</strong>.</p><p>Please contact the practice to arrange another time.</p>${business.practice_phone ? `<p>Phone: ${escapeHtml(business.practice_phone)}</p>` : ""}`),
  });
}

async function sendBookingEmails(
  env: Env,
  booking: BookingRow,
  business: BusinessRow,
  settings: SettingsRow,
  options: { manageUrl: string; googleCalendarUrl: string; sequence: number },
) {
  const display = bookingDisplay(booking, business);
  const wasRescheduled = options.sequence > 0;
  const customerSubject = wasRescheduled
    ? `Your ${business.name} booking was rescheduled`
    : `Your ${business.name} booking is confirmed`;
  const ownerSubject = wasRescheduled
    ? `Artemis Booking: appointment rescheduled for ${booking.customer_name}`
    : `Artemis Booking: new appointment for ${booking.customer_name}`;
  const ics = buildBookingIcs(booking, business, {
    method: "REQUEST",
    status: "CONFIRMED",
    sequence: options.sequence,
    manageUrl: options.manageUrl,
  });
  const ownerEmail = normalizeOptionalEmail(settings.owner_notification_email || env.DEFAULT_OWNER_EMAIL);

  await Promise.all([
    sendCloudflareEmail(env, {
      to: booking.customer_email,
      subject: customerSubject,
      text: [
        `Hi ${booking.customer_name},`,
        "",
        `Your booking with ${business.name} is ${wasRescheduled ? "rescheduled" : "confirmed"}.`,
        `Time: ${display.date} at ${display.startTime} - ${display.endTime} (${business.timezone})`,
        "",
        `Add to Google Calendar: ${options.googleCalendarUrl}`,
        `Cancel or reschedule: ${options.manageUrl}`,
        "",
        "A calendar invite is attached.",
      ].join("\n"),
      html: bookingEmailHtml({
        title: customerSubject,
        intro: `Your booking with ${business.name} is ${wasRescheduled ? "rescheduled" : "confirmed"}.`,
        booking,
        business,
        manageUrl: options.manageUrl,
        googleCalendarUrl: options.googleCalendarUrl,
      }),
      attachments: [
        {
          filename: "zerobooker-appointment.ics",
          content: utf8ToBase64(ics),
          type: "text/calendar; method=REQUEST; charset=utf-8",
          disposition: "attachment",
        },
      ],
    }),
    ownerEmail
      ? sendCloudflareEmail(env, {
          to: ownerEmail,
          subject: ownerSubject,
          text: [
            `${booking.customer_name} ${wasRescheduled ? "rescheduled" : "booked"} an appointment.`,
            "",
            `Time: ${display.date} at ${display.startTime} - ${display.endTime} (${business.timezone})`,
            `Email: ${booking.customer_email}`,
            `Phone: ${booking.customer_phone || "Not provided"}`,
            `Notes: ${booking.notes || "None"}`,
          ].join("\n"),
          html: ownerEmailHtml({
            title: ownerSubject,
            booking,
            business,
          }),
          attachments: [
            {
              filename: "zerobooker-appointment.ics",
              content: utf8ToBase64(ics),
              type: "text/calendar; method=REQUEST; charset=utf-8",
              disposition: "attachment",
            },
          ],
        })
      : Promise.resolve(),
  ]);
}

async function sendCancellationEmail(
  env: Env,
  booking: BookingRow,
  business: BusinessRow,
  settings: SettingsRow,
  options: { manageUrl: string; sequence: number },
) {
  const display = bookingDisplay(booking, business);
  const ics = buildBookingIcs(booking, business, {
    method: "CANCEL",
    status: "CANCELLED",
    sequence: options.sequence,
    manageUrl: options.manageUrl,
  });
  const ownerEmail = normalizeOptionalEmail(settings.owner_notification_email || env.DEFAULT_OWNER_EMAIL);

  await Promise.all([
    sendCloudflareEmail(env, {
      to: booking.customer_email,
      subject: `Your ${business.name} booking was cancelled`,
      text: [
        `Hi ${booking.customer_name},`,
        "",
        `Your booking with ${business.name} on ${display.date} at ${display.startTime} has been cancelled.`,
        "",
        `Booking link: ${options.manageUrl}`,
      ].join("\n"),
      html: bookingEmailHtml({
        title: `Your ${business.name} booking was cancelled`,
        intro: `Your booking on ${display.date} at ${display.startTime} has been cancelled.`,
        booking,
        business,
        manageUrl: options.manageUrl,
      }),
      attachments: [
        {
          filename: "artemis-booking-cancellation.ics",
          content: utf8ToBase64(ics),
          type: "text/calendar; method=CANCEL; charset=utf-8",
          disposition: "attachment",
        },
      ],
    }),
    ownerEmail
      ? sendCloudflareEmail(env, {
          to: ownerEmail,
          subject: `Artemis Booking: appointment cancelled by ${booking.customer_name}`,
          text: [
            `${booking.customer_name} cancelled an appointment.`,
            "",
            `Time: ${display.date} at ${display.startTime} - ${display.endTime} (${business.timezone})`,
            `Email: ${booking.customer_email}`,
            `Phone: ${booking.customer_phone || "Not provided"}`,
          ].join("\n"),
          html: ownerEmailHtml({
            title: `Artemis Booking: appointment cancelled by ${booking.customer_name}`,
            booking,
            business,
          }),
          attachments: [
            {
              filename: "artemis-booking-cancellation.ics",
              content: utf8ToBase64(ics),
              type: "text/calendar; method=CANCEL; charset=utf-8",
              disposition: "attachment",
            },
          ],
        })
      : Promise.resolve(),
  ]);
}

async function sendCloudflareEmail(
  env: Env,
  email: {
    to: string;
    subject: string;
    text: string;
    html: string;
    attachments?: Array<{
      filename: string;
      content: string;
      type: string;
      disposition: "attachment";
    }>;
  },
): Promise<{ messageId: string }> {
  if (!env.EMAIL || !env.EMAIL_FROM_ADDRESS) {
    throw new Error("Cloudflare Email Sending and EMAIL_FROM_ADDRESS must be configured.");
  }

  try {
    return await env.EMAIL.send({
      from: env.EMAIL_FROM_ADDRESS,
      to: email.to,
      subject: email.subject,
      text: email.text,
      html: email.html,
      attachments: email.attachments,
    });
  } catch (error) {
    console.error("Artemis Booking email failed", error);
    throw error;
  }
}

function emailSendErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function emailSendHttpStatus(code?: string): number {
  if (code === "E_RECIPIENT_PLAN_RESTRICTED" || code === "E_RECIPIENT_NOT_ALLOWED") return 403;
  if (code === "E_RECIPIENT_SUPPRESSED") return 409;
  if (code === "E_DAILY_LIMIT_EXCEEDED" || code === "E_RATE_LIMIT_EXCEEDED") return 429;
  return 502;
}

function emailSendErrorMessage(code?: string): string {
  switch (code) {
    case "E_RECIPIENT_PLAN_RESTRICTED":
      return "This Cloudflare plan can send only to verified destination addresses. Verify this address or upgrade the plan.";
    case "E_RECIPIENT_NOT_ALLOWED":
      return "This recipient is not allowed by the email binding configuration.";
    case "E_RECIPIENT_SUPPRESSED":
      return "Cloudflare has suppressed this recipient after a previous bounce or complaint. Check Email Service suppressions.";
    case "E_DAILY_LIMIT_EXCEEDED":
    case "E_RATE_LIMIT_EXCEEDED":
      return "Cloudflare temporarily rate-limited email sending. Wait and try again.";
    case "E_SENDER_NOT_VERIFIED":
    case "E_SENDER_DOMAIN_NOT_AVAILABLE":
      return "The configured sender address is not verified for Cloudflare Email Sending.";
    case "E_DELIVERY_FAILED":
      return "The recipient mail server rejected this email. Check the Cloudflare Email Service Activity log for the server response.";
    default:
      return "Cloudflare could not accept this test email. Check the Worker logs and Email Service Activity log for details.";
  }
}

function bookingEmailHtml(input: {
  title: string;
  intro: string;
  booking: BookingRow;
  business: BusinessRow;
  manageUrl: string;
  googleCalendarUrl?: string;
}) {
  const display = bookingDisplay(input.booking, input.business);
  const googleButton = input.googleCalendarUrl
    ? `<a href="${escapeHtml(input.googleCalendarUrl)}" style="${emailButtonStyle()}">Add to Google Calendar</a>`
    : "";

  return emailShell(`
    <h1 style="margin:0 0 16px;font-size:24px;line-height:1.2;color:#111111;">${escapeHtml(input.title)}</h1>
    <p style="margin:0 0 20px;color:#3f3f46;line-height:1.6;">${escapeHtml(input.intro)}</p>
    <div style="border:1px solid #e5e5e5;border-radius:14px;padding:18px;margin:0 0 20px;background:#fafafa;">
      <p style="margin:0 0 8px;font-weight:700;color:#111111;">${escapeHtml(input.business.name)}</p>
      <p style="margin:0;color:#3f3f46;">${escapeHtml(display.date)} at ${escapeHtml(display.startTime)} - ${escapeHtml(display.endTime)}</p>
      <p style="margin:6px 0 0;color:#71717a;font-size:13px;">${escapeHtml(input.business.timezone)}</p>
    </div>
    <div style="display:flex;gap:10px;flex-wrap:wrap;margin:0 0 20px;">
      ${googleButton}
      <a href="${escapeHtml(input.manageUrl)}" style="${emailButtonStyle("secondary")}">Cancel or reschedule</a>
    </div>
    <p style="margin:0;color:#71717a;font-size:13px;line-height:1.6;">A calendar invite is attached to this email.</p>
  `);
}

function ownerEmailHtml(input: { title: string; booking: BookingRow; business: BusinessRow }) {
  const display = bookingDisplay(input.booking, input.business);

  return emailShell(`
    <h1 style="margin:0 0 16px;font-size:24px;line-height:1.2;color:#111111;">${escapeHtml(input.title)}</h1>
    <div style="border:1px solid #e5e5e5;border-radius:14px;padding:18px;background:#fafafa;">
      <p style="margin:0 0 10px;font-weight:700;color:#111111;">${escapeHtml(input.booking.customer_name)}</p>
      <p style="margin:0 0 8px;color:#3f3f46;">${escapeHtml(display.date)} at ${escapeHtml(display.startTime)} - ${escapeHtml(display.endTime)}</p>
      <p style="margin:0 0 8px;color:#3f3f46;">${escapeHtml(input.booking.customer_email)}</p>
      <p style="margin:0 0 8px;color:#3f3f46;">${escapeHtml(input.booking.customer_phone || "No phone provided")}</p>
      <p style="margin:0;color:#71717a;line-height:1.6;">${escapeHtml(input.booking.notes || "No notes")}</p>
    </div>
  `);
}

function emailShell(body: string) {
  return `
    <div style="margin:0;padding:32px;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
      <div style="max-width:560px;margin:0 auto;">
        ${body}
        <p style="margin:28px 0 0;color:#a1a1aa;font-size:12px;">Artemis Booking</p>
      </div>
    </div>
  `;
}

function emailButtonStyle(variant: "primary" | "secondary" = "primary") {
  return [
    "display:inline-block",
    "padding:12px 16px",
    "border-radius:999px",
    "font-size:14px",
    "font-weight:700",
    "text-decoration:none",
    variant === "primary" ? "background:#111111;color:#ffffff" : "background:#ffffff;color:#111111",
    "border:1px solid #111111",
  ].join(";");
}

function bookingDisplay(booking: BookingRow, business: BusinessRow) {
  const localStart = getZonedParts(new Date(booking.appointment_start_utc), business.timezone);
  const localEnd = getZonedParts(new Date(booking.appointment_end_utc), business.timezone);

  return {
    date: localStart.date,
    startTime: localStart.time,
    endTime: localEnd.time,
  };
}

function buildBookingIcs(
  booking: BookingRow,
  business: BusinessRow,
  options: {
    method: "REQUEST" | "CANCEL";
    status: "CONFIRMED" | "CANCELLED";
    sequence: number;
    manageUrl: string;
  },
) {
  const now = new Date();
  const description = [
    `Your appointment with ${business.name} is ${options.status.toLowerCase()}.`,
    "",
    `Customer: ${booking.customer_name}`,
    `Email: ${booking.customer_email}`,
    `Phone: ${booking.customer_phone || "Not provided"}`,
    "",
    `Notes: ${booking.notes || "None"}`,
    `Manage booking: ${options.manageUrl}`,
  ].join("\n");

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${options.method}`,
    "PRODID:-//Artemis Booking//Appointments//EN",
    "BEGIN:VEVENT",
    `UID:${booking.id}@zerobooker`,
    `DTSTAMP:${formatIcsUtc(now)}`,
    `DTSTART:${formatIcsUtc(new Date(booking.appointment_start_utc))}`,
    `DTEND:${formatIcsUtc(new Date(booking.appointment_end_utc))}`,
    `SUMMARY:${escapeIcsText(`Appointment at ${business.name}`)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `LOCATION:${escapeIcsText(business.name)}`,
    `ATTENDEE;CN=${escapeIcsText(booking.customer_name)};RSVP=TRUE:mailto:${booking.customer_email}`,
    `STATUS:${options.status}`,
    `SEQUENCE:${options.sequence}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

function buildGoogleCalendarUrl(
  booking: BookingRow,
  business: BusinessRow,
  manageUrl: string,
) {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: `Appointment at ${business.name}`,
    dates: `${formatIcsUtc(new Date(booking.appointment_start_utc))}/${formatIcsUtc(
      new Date(booking.appointment_end_utc),
    )}`,
    details: [
      `Your appointment with ${business.name} is confirmed.`,
      "",
      `Customer: ${booking.customer_name}`,
      `Email: ${booking.customer_email}`,
      `Manage booking: ${manageUrl}`,
    ].join("\n"),
    location: business.name,
  });

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function buildManageUrl(appBaseUrl: string, token: string) {
  return `${appBaseUrl}/manage/${encodeURIComponent(token)}`;
}

function getAppBaseUrl(env: Env, request: Request) {
  const configured = env.PUBLIC_APP_URL || env.PUBLIC_ORIGIN?.split(",")[0] || new URL(request.url).origin;
  return configured.trim().replace(/\/$/, "");
}

async function newManagementToken(appointmentEndUtc: string) {
  const token = base64UrlFromBytes(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await hashToken(token);
  const baseExpiry = Math.max(new Date(appointmentEndUtc).getTime(), Date.now());
  const expiresAt = new Date(baseExpiry + MANAGEMENT_TOKEN_TTL_AFTER_APPOINTMENT_MS).toISOString();

  return { token, hash, expiresAt };
}

async function hashToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return base64UrlFromBytes(new Uint8Array(digest));
}

function base64UrlFromBytes(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function utf8ToBase64(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  const chunkSize = 0x8000;

  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.slice(index, index + chunkSize));
  }

  return btoa(binary);
}

function formatIcsUtc(date: Date) {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
    "T",
    String(date.getUTCHours()).padStart(2, "0"),
    String(date.getUTCMinutes()).padStart(2, "0"),
    String(date.getUTCSeconds()).padStart(2, "0"),
    "Z",
  ].join("");
}

function escapeIcsText(value: string) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function businessFromManaged(booking: ManagedBookingRow): BusinessRow {
  return {
    id: booking.business_id,
    slug: booking.business_slug,
    name: booking.business_name,
    description: "",
    timezone: booking.business_timezone,
    practitioner_name: booking.business_name,
    specialty: "",
    practice_phone: "",
    address: "",
    city: "",
    region: "",
    latitude: null,
    longitude: null,
    accent_color: "#0f766e",
    listed: 0,
    privacy_notice: "",
  };
}

function settingsFromManaged(booking: ManagedBookingRow): SettingsRow {
  return {
    slot_duration_minutes: booking.slot_duration_minutes,
    owner_notification_email: booking.owner_notification_email,
    turnstile_required: 0,
    booking_horizon_days: 60,
  };
}

function normalizeOptionalEmail(email: string | null | undefined) {
  const trimmed = email?.trim();
  return trimmed ? normalizeEmail(trimmed) : "";
}

async function requireOwnerIdentity(request: Request, env: Env): Promise<OwnerIdentity> {
  if (env.ENVIRONMENT !== "production") {
    const devEmail = request.headers.get("X-ZeroBooker-Dev-Email") || env.DEV_ACCESS_EMAIL;
    if (devEmail) {
      return { email: normalizeEmail(devEmail), source: "local-dev" };
    }
  }

  const accessToken = request.headers.get("Cf-Access-Jwt-Assertion");
  if (accessToken) {
    return verifyCloudflareAccessIdentity(accessToken, env);
  }

  const googleIdentity = await verifyGoogleOwnerIdentity(request, env);
  if (googleIdentity) {
    return googleIdentity;
  }

  throw new HttpError(401, "access_required", "Owner sign-in is required.");
}

async function verifyCloudflareAccessIdentity(
  token: string,
  env: Env,
): Promise<OwnerIdentity> {
  const teamDomain = normalizeAccessTeamDomain(env.ACCESS_TEAM_DOMAIN);
  if (!teamDomain || !env.ACCESS_AUD) {
    throw new HttpError(500, "access_not_configured", "Owner access is not configured.");
  }

  const jwks = getJwks(teamDomain);
  const { payload } = await jwtVerify(token, jwks, {
    audience: env.ACCESS_AUD,
    issuer: `https://${teamDomain}`,
  });
  const email = typeof payload.email === "string" ? payload.email : undefined;

  if (!email) {
    throw new HttpError(401, "access_identity_missing", "Owner identity is missing.");
  }

  return { email: normalizeEmail(email), source: "cloudflare-access" };
}

async function verifyGoogleOwnerIdentity(
  request: Request,
  env: Env,
): Promise<OwnerIdentity | null> {
  const token = bearerToken(request) || request.headers.get("X-ZeroBooker-Google-Credential");
  if (!token) {
    return null;
  }

  const clientId = publicGoogleClientId(env.GOOGLE_CLIENT_ID);
  if (!clientId) {
    throw new HttpError(500, "google_signin_not_configured", "Google owner sign-in is not configured.");
  }

  try {
    const { payload } = await jwtVerify(token, googleJwks, {
      audience: clientId,
    });
    const issuer = typeof payload.iss === "string" ? payload.iss : "";
    const email = typeof payload.email === "string" ? payload.email : "";
    const emailVerified = payload.email_verified === true || payload.email_verified === "true";

    if (!["accounts.google.com", "https://accounts.google.com"].includes(issuer)) {
      throw new Error("Unexpected Google issuer");
    }

    if (!email || !emailVerified) {
      throw new Error("Google email is missing or unverified");
    }

    return { email: normalizeEmail(email), source: "google" };
  } catch (error) {
    console.warn("Google owner sign-in failed", error);
    throw new HttpError(401, "google_signin_invalid", "Google sign-in expired or could not be verified.");
  }
}

async function requireBusinessMembership(env: Env, businessId: string, email: string) {
  const membership = await env.DB.prepare(
    `SELECT id, role
     FROM business_members
     WHERE business_id = ? AND email = ?
     LIMIT 1`,
  )
    .bind(businessId, normalizeEmail(email))
    .first<{ id: string; role: string }>();

  if (!membership) {
    throw new HttpError(403, "business_forbidden", "You do not have access to this business.");
  }

  return membership;
}

async function verifyTurnstile(
  request: Request,
  env: Env,
  token: string | undefined,
  idempotencyKey: string,
) {
  const isProduction = env.ENVIRONMENT === "production";

  if (!isProduction && (!env.TURNSTILE_SECRET_KEY || token === "dev-turnstile-token")) {
    return;
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    throw new HttpError(500, "turnstile_not_configured", "Booking verification is not configured.");
  }

  if (!token) {
    throw new HttpError(400, "turnstile_required", "Please complete booking verification.");
  }

  const remoteIp = request.headers.get("CF-Connecting-IP") || undefined;
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      secret: env.TURNSTILE_SECRET_KEY,
      response: token,
      remoteip: remoteIp,
      idempotency_key: idempotencyKey,
    }),
  });

  if (!response.ok) {
    throw new HttpError(502, "turnstile_unavailable", "Booking verification is unavailable.");
  }

  const result = (await response.json()) as { success?: boolean };
  if (!result.success) {
    throw new HttpError(400, "turnstile_invalid", "Booking verification failed. Please try again.");
  }
}

async function readJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") || "0");
  if (length > MAX_JSON_BYTES) {
    throw new HttpError(413, "request_too_large", "Request body is too large.");
  }

  const text = await request.text();
  if (text.length > MAX_JSON_BYTES) {
    throw new HttpError(413, "request_too_large", "Request body is too large.");
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json", "Request body must be valid JSON.");
  }
}

function validateDateRange(from: string, to: string) {
  try {
    const days = daysBetweenInclusive(from, to);
    if (days < 1 || days > MAX_AVAILABILITY_DAYS) {
      throw new Error("Invalid range");
    }
  } catch {
    throw new HttpError(
      400,
      "invalid_date_range",
      `Date range must be between 1 and ${MAX_AVAILABILITY_DAYS} days.`,
    );
  }
}

async function getBookingById(env: Env, bookingId: string): Promise<BookingRow> {
  const booking = await env.DB.prepare(`SELECT * FROM bookings WHERE id = ?`)
    .bind(bookingId)
    .first<BookingRow>();

  if (!booking) {
    throw new HttpError(404, "booking_not_found", "Booking not found.");
  }

  return booking;
}

async function getBookingByIdempotencyKey(
  env: Env,
  businessId: string,
  idempotencyKey: string,
): Promise<BookingRow | null> {
  return env.DB.prepare(
    `SELECT *
     FROM bookings
     WHERE business_id = ? AND idempotency_key = ?
     LIMIT 1`,
  )
    .bind(businessId, idempotencyKey)
    .first<BookingRow>();
}

function publicBusinessPayload(bundle: Awaited<ReturnType<typeof getBusinessBundleBySlug>>, env: Env) {
  const turnstileRequired =
    env.ENVIRONMENT === "production" ||
    (Boolean(env.TURNSTILE_SECRET_KEY) && Boolean(env.TURNSTILE_SITE_KEY));

  return {
    id: bundle.business.id,
    slug: bundle.business.slug,
    name: bundle.business.name,
    description: bundle.business.description,
    timezone: bundle.business.timezone,
    practitionerName: bundle.business.practitioner_name,
    specialty: bundle.business.specialty,
    practicePhone: bundle.business.practice_phone,
    address: bundle.business.address,
    city: bundle.business.city,
    region: bundle.business.region,
    latitude: bundle.business.latitude,
    longitude: bundle.business.longitude,
    accentColor: bundle.business.accent_color,
    listed: Boolean(bundle.business.listed),
    privacyNotice: bundle.business.privacy_notice,
    slotDuration: bundle.settings.slot_duration_minutes,
    bookingHorizonDays: bundle.settings.booking_horizon_days,
    turnstileRequired,
    turnstileSiteKey: turnstileRequired ? env.TURNSTILE_SITE_KEY || "" : "",
    googleClientId: publicGoogleClientId(env.GOOGLE_CLIENT_ID),
  };
}

function ownerSettingsPayload(bundle: Awaited<ReturnType<typeof getBusinessBundleById>>) {
  return {
    businessId: bundle.business.id,
    slug: bundle.business.slug,
    businessName: bundle.business.name,
    practitionerName: bundle.business.practitioner_name,
    specialty: bundle.business.specialty,
    practicePhone: bundle.business.practice_phone,
    address: bundle.business.address,
    city: bundle.business.city,
    region: bundle.business.region,
    latitude: bundle.business.latitude,
    longitude: bundle.business.longitude,
    accentColor: bundle.business.accent_color,
    privacyNotice: bundle.business.privacy_notice,
    listed: Boolean(bundle.business.listed),
    description: bundle.business.description,
    timezone: bundle.business.timezone,
    slotDuration: bundle.settings.slot_duration_minutes,
    bookingHorizonDays: bundle.settings.booking_horizon_days,
    ownerEmail: bundle.settings.owner_notification_email || "",
    workingHours: bundle.workingHours.map(toClientWorkingHour),
  };
}

function publicConfirmation(
  booking: BookingRow,
  business: BusinessRow,
  links: { manageUrl?: string; googleCalendarUrl?: string } = {},
) {
  const localStart = getZonedParts(new Date(booking.appointment_start_utc), business.timezone);
  const localEnd = getZonedParts(new Date(booking.appointment_end_utc), business.timezone);

  return {
    id: booking.id,
    businessName: business.name,
    status: booking.status,
    date: localStart.date,
    startTime: localStart.time,
    endTime: localEnd.time,
    appointmentStartUtc: booking.appointment_start_utc,
    appointmentEndUtc: booking.appointment_end_utc,
    manageUrl: links.manageUrl || "",
    googleCalendarUrl: links.googleCalendarUrl || "",
  };
}

function mapOwnerBooking(booking: BookingRow) {
  return {
    id: booking.id,
    businessId: booking.business_id,
    customerName: booking.customer_name,
    customerEmail: booking.customer_email,
    customerPhone: booking.customer_phone || "",
    notes: booking.notes || "",
    appointmentStartUtc: booking.appointment_start_utc,
    appointmentEndUtc: booking.appointment_end_utc,
    status: booking.status,
    idempotencyKey: booking.idempotency_key,
    createdAt: booking.created_at,
    updatedAt: booking.updated_at,
  };
}

function toClientWorkingHour(row: WorkingHourRecord) {
  return {
    day: row.weekday,
    enabled: Boolean(row.enabled),
    startTime: row.start_time,
    endTime: row.end_time,
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizePhone(phone: string | undefined): string | null {
  const cleaned = cleanOptionalText(phone);
  return cleaned ? cleaned.replace(/\s+/g, " ") : null;
}

function cleanOptionalText(value: string | undefined): string | null {
  const cleaned = value?.trim();
  return cleaned ? cleaned : null;
}

function normalizeAccessTeamDomain(value: string | undefined): string | null {
  const normalized = value
    ?.trim()
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");

  return normalized || null;
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization");
  if (!authorization) {
    return null;
  }

  const match = authorization.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function publicGoogleClientId(value: string | undefined): string {
  const clientId = value?.trim() || "";
  if (!clientId) {
    return "";
  }

  if (/^\d+-[a-z0-9_-]+\.apps\.googleusercontent\.com$/i.test(clientId)) {
    return clientId;
  }

  console.warn("Ignoring invalid GOOGLE_CLIENT_ID. Use the OAuth Web Client ID, not the Google project ID.");
  return "";
}

function getJwks(teamDomain: string) {
  const cached = jwksCache.get(teamDomain);
  if (cached) {
    return cached;
  }

  const jwks = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
  jwksCache.set(teamDomain, jwks);
  return jwks;
}

function jsonOk(data: unknown, status = 200): Response {
  return json({ ok: true, data }, status);
}

function jsonError(status: number, code: string, message: string): Response {
  return json({ ok: false, error: { code, message } }, status);
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function handleError(error: unknown, request: Request): Response {
  if (error instanceof ZodError) {
    return jsonError(400, "validation_error", error.issues[0]?.message || "Invalid request.");
  }

  if (error instanceof HttpError) {
    return jsonError(error.status, error.code, error.safeMessage);
  }

  console.error("Unhandled Worker error", {
    url: request.url,
    method: request.method,
    error,
  });

  return jsonError(500, "internal_error", "Something went wrong. Please try again.");
}

function corsResponse(
  request: Request,
  env: Env,
  body: BodyInit | null,
  status: number,
): Response {
  return withCors(
    request,
    env,
    new Response(body, {
      status,
      headers: {
        "access-control-allow-methods": "GET, POST, PUT, PATCH, OPTIONS",
        "access-control-allow-headers":
          "authorization, content-type, cf-access-jwt-assertion, x-zerobooker-dev-email, x-zerobooker-google-credential",
        "access-control-max-age": "86400",
      },
    }),
  );
}

function withCors(request: Request, env: Env, response: Response): Response {
  const origin = request.headers.get("origin");
  if (!origin) {
    return response;
  }

  const allowedOrigins = (env.PUBLIC_ORIGIN || "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (!allowedOrigins.includes(origin)) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.set("access-control-allow-origin", origin);
  headers.set("access-control-allow-credentials", "true");
  headers.append("vary", "Origin");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
