import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api responses', () => {
  it('reports a readable error when the server returns HTML instead of JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('<html><title>The page could not be found</title></html>', {
          status: 503,
          headers: { 'content-type': 'text/html' },
        }),
      ),
    );

    await expect(api.getPublicBusiness('zero-booker')).rejects.toMatchObject({
      status: 503,
      code: 'invalid_response',
      message: expect.stringContaining('non-JSON response (HTTP 503)'),
    });
  });

  it('continues to parse valid JSON API responses', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ok: true,
          data: {
            business: {
              id: 'business-1',
              slug: 'zero-booker',
              name: 'Artemis Booking',
              description: 'Book an appointment',
              timezone: 'Africa/Johannesburg',
              slotDuration: 30,
              turnstileRequired: false,
              turnstileSiteKey: '',
              googleClientId: '',
            },
          },
        }),
      ),
    );

    await expect(api.getPublicBusiness('zero-booker')).resolves.toMatchObject({
      businessId: 'business-1',
      slug: 'zero-booker',
      businessName: 'Artemis Booking',
    });
  });

  it.each([
    ['ZeroBooker', 'Artemis Booking'],
    ['Zero Booking', 'Artemis Booking'],
    ['ZeroBooking', 'Artemis Booking'],
    ['Northside Clinic', 'Northside Clinic'],
  ])('uses the correct public business name for %s', async (name, expectedName) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ok: true,
          data: {
            business: {
              id: 'business-1',
              slug: 'zero-booker',
              name,
              description: 'Book an appointment',
              timezone: 'Africa/Johannesburg',
              slotDuration: 30,
              turnstileRequired: false,
              turnstileSiteKey: '',
              googleClientId: '',
            },
          },
        }),
      ),
    );

    await expect(api.getPublicBusiness('zero-booker')).resolves.toMatchObject({
      businessName: expectedName,
    });
  });
});
