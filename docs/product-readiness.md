# Artemis Booking: first release readiness

Artemis Booking is a patient self-booking product for individual clinicians. Patients use a practice page to choose an open appointment and manage it later. Providers set weekly hours, block one-off time away, and receive booking email.

## Implemented in this release

- Practice profiles with clinician name, specialty, contact details, location, timezone, accent color and a configurable booking horizon.
- Patient booking consent, privacy information, timezone context and an explicit booking confirmation view.
- Server-side booking-window and blocked-time checks, including conflict checks when adding a block.
- Provider-created time-off blocks for leave and appointments arranged outside Artemis.
- Email configuration status, a test-email action, queued booking notifications with retry, provider cancellation notices and scheduled appointment reminders.
- Owner onboarding for a signed-in clinician, with a direct public booking link.
- Optional Find My Doc listings, city/specialty search, browser-location sorting and map directions.
- Patient self-service cancellation/rescheduling and deletion of booking details after cancellation or after the appointment.
- A calm, high-contrast clinic theme; practice accents are darkened for readable primary actions.

## Clinic launch checklist

1. Apply migrations `0001` through `0008` to the target D1 database.
2. Configure owner sign-in, Cloudflare Email Sending, `EMAIL_FROM_ADDRESS`, `PUBLIC_APP_URL`, Turnstile and the scheduled Worker trigger.
3. Create the practice profile; verify clinician name, specialty, contact phone, timezone and working hours.
4. Add the practice's own privacy details. Add city, coordinates and a map location before opting into Find My Doc.
5. Send a test email and confirm that patient and provider inboxes receive a booking, cancellation and reminder.
6. Block all appointments and leave that are already tracked outside Artemis. Calendar synchronization is not included yet.
7. Share the booking link with a small pilot group and review patient feedback before public rollout.

## Decisions still needed before selling subscriptions

- Choose the payment provider, pricing, trial terms, cancellation policy and what happens when a subscription lapses. Owner onboarding exists, but payment collection and entitlement enforcement do not.
- Decide whether a practice account represents one clinician or a multi-clinician clinic. Current availability and booking duration are per practice, so each listed profile should represent one clinician.
- Decide whether Google/Outlook calendar synchronization is required for launch. Until then, providers need to block externally arranged appointments manually.
- Decide whether SMS or WhatsApp reminders are required. Email reminders are implemented; phone is currently optional for patients.
- Have the clinic-specific privacy notice reviewed and configure the production data retention and support process. The in-product notice is a template, not a legal compliance certification.
