import type { Booking, BookingConfirmation, BookingSettings, BookingStatus, ManagedBooking, TimeSlot, WorkingHours, AvailabilityBlock, DoctorListing } from '@/types/booking';

const STORAGE_KEY = 'artemis.demo.state';
const ENABLED_KEY = 'artemis.demo.enabled';
const BUSINESS_ID = 'demo-practice';
const toIsoDate = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const addDays = (date: Date, days: number) => { const result = new Date(date); result.setDate(result.getDate() + days); return result; };
const initialHours: WorkingHours[] = [
  { day: 0, enabled: false, startTime: '09:00', endTime: '17:00' },
  { day: 1, enabled: true, startTime: '09:00', endTime: '17:00' },
  { day: 2, enabled: true, startTime: '09:00', endTime: '17:00' },
  { day: 3, enabled: true, startTime: '09:00', endTime: '17:00' },
  { day: 4, enabled: true, startTime: '09:00', endTime: '17:00' },
  { day: 5, enabled: true, startTime: '09:00', endTime: '13:00' },
  { day: 6, enabled: false, startTime: '09:00', endTime: '17:00' },
];

const initialSettings: BookingSettings = {
  businessId: BUSINESS_ID, slug: 'demo-practice', businessName: 'Riverside Family Practice',
  practitionerName: 'Dr. Amara Ndlovu', specialty: 'Family medicine', practicePhone: '+27 11 555 0142',
  address: '18 Oak Avenue', city: 'Johannesburg', region: 'Gauteng', latitude: -26.2041, longitude: 28.0473,
  accentColor: '#0f766e', listed: true, privacyNotice: 'Your booking details are used only to coordinate your appointment and follow-up.',
  slotDuration: 30, bookingHorizonDays: 60, description: 'Friendly, thoughtful primary care for the whole family.',
  timezone: 'Africa/Johannesburg', workingHours: initialHours, turnstileRequired: false, googleClientId: '',
};

interface DemoState { settings: BookingSettings; bookings: Booking[]; blocks: AvailabilityBlock[]; }

export function isDemoMode(): boolean {
  return typeof window !== 'undefined' && ['localhost', '127.0.0.1', '::1'].includes(window.location.hostname)
    && window.localStorage.getItem(ENABLED_KEY) === 'true';
}

export function enableDemoMode() {
  if (typeof window !== 'undefined') window.localStorage.setItem(ENABLED_KEY, 'true');
}

export function disableDemoMode() {
  if (typeof window !== 'undefined') window.localStorage.removeItem(ENABLED_KEY);
}

function readState(): DemoState {
  if (typeof window !== 'undefined') {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        const state = JSON.parse(saved) as DemoState;
        state.bookings = state.bookings.map((booking) => ({ ...booking, createdAt: new Date(booking.createdAt), updatedAt: booking.updatedAt ? new Date(booking.updatedAt) : undefined }));
        return state;
      } catch { window.localStorage.removeItem(STORAGE_KEY); }
    }
  }
  const now = new Date();
  const seed = [0, 1, 2].map((index) => {
    const date = addDays(now, index + 1);
    while (date.getDay() === 0 || date.getDay() === 6) date.setDate(date.getDate() + 1);
    date.setHours(9 + index * 2, 0, 0, 0);
    const end = new Date(date.getTime() + initialSettings.slotDuration * 60_000);
    const slot: TimeSlot = { id: date.toISOString(), date: toIsoDate(date), startTime: `${String(date.getHours()).padStart(2, '0')}:00`, endTime: `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`, startUtc: date.toISOString(), endUtc: end.toISOString(), isBooked: true };
    return { id: `demo-booking-${index + 1}`, businessId: BUSINESS_ID, customerName: ['Mia Johnson', 'Noah Williams', 'Ava Patel'][index], customerEmail: ['mia@example.com', 'noah@example.com', 'ava@example.com'][index], customerPhone: '', notes: '', appointmentStartUtc: slot.startUtc, appointmentEndUtc: slot.endUtc, timeSlot: { ...slot, bookedBy: ['Mia Johnson', 'Noah Williams', 'Ava Patel'][index], bookingId: `demo-booking-${index + 1}`, status: 'confirmed' as const }, status: 'confirmed' as const, createdAt: new Date(now.getTime() - (index + 1) * 86400000) };
  });
  const state = { settings: structuredClone(initialSettings), bookings: seed, blocks: [] };
  writeState(state);
  return state;
}

function writeState(state: DemoState) {
  if (typeof window !== 'undefined') window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function refreshSlots(slots: TimeSlot[], bookings: Booking[]): TimeSlot[] {
  return slots.map((slot) => {
    const booking = bookings.find((entry) => entry.status === 'confirmed' && entry.appointmentStartUtc === slot.startUtc);
    return { ...slot, isBooked: Boolean(booking), bookedBy: booking?.customerName, bookingId: booking?.id, status: booking?.status };
  });
}

function makeAvailability(from: string, to: string, state = readState()): TimeSlot[] {
  const slots: TimeSlot[] = [];
  const start = new Date(`${from}T00:00:00`);
  const end = new Date(`${to}T00:00:00`);
  for (let date = new Date(start); date <= end; date.setDate(date.getDate() + 1)) {
    const hours = state.settings.workingHours.find((item) => item.day === date.getDay());
    if (!hours?.enabled) continue;
    const [sh, sm] = hours.startTime.split(':').map(Number);
    const [eh, em] = hours.endTime.split(':').map(Number);
    const opening = new Date(date); opening.setHours(sh, sm, 0, 0);
    const closing = new Date(date); closing.setHours(eh, em, 0, 0);
    for (let cursor = new Date(opening); cursor.getTime() + state.settings.slotDuration * 60000 <= closing.getTime(); cursor = new Date(cursor.getTime() + state.settings.slotDuration * 60000)) {
      if (cursor > new Date()) {
        const slotEnd = new Date(cursor.getTime() + state.settings.slotDuration * 60000);
        const blocked = state.blocks.some((block) => cursor < new Date(block.endUtc) && slotEnd > new Date(block.startUtc));
        if (!blocked) slots.push({ id: cursor.toISOString(), date: toIsoDate(cursor), startTime: `${String(cursor.getHours()).padStart(2, '0')}:${String(cursor.getMinutes()).padStart(2, '0')}`, endTime: `${String(slotEnd.getHours()).padStart(2, '0')}:${String(slotEnd.getMinutes()).padStart(2, '0')}`, startUtc: cursor.toISOString(), endUtc: slotEnd.toISOString(), isBooked: false });
      }
    }
  }
  return refreshSlots(slots, state.bookings);
}

function managed(booking: Booking): ManagedBooking {
  const { settings } = readState();
  return { id: booking.id, businessId: BUSINESS_ID, businessSlug: settings.slug || 'demo-practice', businessName: settings.businessName, timezone: settings.timezone, status: booking.status, customerName: booking.customerName, customerEmail: booking.customerEmail, customerPhone: booking.customerPhone || '', notes: booking.notes || '', date: booking.timeSlot.date, startTime: booking.timeSlot.startTime, endTime: booking.timeSlot.endTime, appointmentStartUtc: booking.appointmentStartUtc, appointmentEndUtc: booking.appointmentEndUtc, manageUrl: `/manage/${booking.id}`, googleCalendarUrl: `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(settings.businessName)}`, canCancel: booking.status === 'confirmed', canReschedule: booking.status === 'confirmed', createdAt: booking.createdAt.toISOString(), updatedAt: (booking.updatedAt || booking.createdAt).toISOString() };
}

export const demoApi = {
  async getEmailDeliveryStatus() { return { emailConfigured: false, senderAddress: 'Demo only — no email is sent' }; },
  async getBusinessNotificationStatus() { return { pending: 0, retrying: 0 }; },
  async sendTestEmail() {},
  async createOwnerBusiness(input: { businessName: string; practitionerName: string; specialty: string; description: string; timezone: string; city: string; region: string }) { const state = readState(); state.settings = { ...state.settings, businessName: input.businessName, practitionerName: input.practitionerName, specialty: input.specialty, description: input.description, timezone: input.timezone, city: input.city, region: input.region }; writeState(state); return { id: BUSINESS_ID, slug: state.settings.slug || 'demo-practice', name: state.settings.businessName }; },
  async getPublicBusiness() { return readState().settings; },
  async getAvailability(_slug: string, from: string, to: string) { return makeAvailability(from, to); },
  async findDoctors(query: string) { const { settings } = readState(); const listing: DoctorListing = { slug: settings.slug || 'demo-practice', businessName: settings.businessName, practitionerName: settings.practitionerName, specialty: settings.specialty, description: settings.description, practicePhone: settings.practicePhone, address: settings.address, city: settings.city, region: settings.region, latitude: settings.latitude, longitude: settings.longitude }; return !query || `${settings.businessName} ${settings.practitionerName} ${settings.specialty} ${settings.city} ${settings.region}`.toLowerCase().includes(query.toLowerCase()) ? [listing] : []; },
  async getAvailabilityBlocks() { return readState().blocks; },
  async createAvailabilityBlock(_id: string, input: { date: string; startTime: string; endTime: string; label: string }) { const state = readState(); const start = new Date(`${input.date}T${input.startTime}:00`); const end = new Date(`${input.date}T${input.endTime}:00`); const block = { id: crypto.randomUUID(), startUtc: start.toISOString(), endUtc: end.toISOString(), label: input.label }; state.blocks.push(block); writeState(state); return block; },
  async deleteAvailabilityBlock(_id: string, blockId: string) { const state = readState(); state.blocks = state.blocks.filter((block) => block.id !== blockId); writeState(state); },
  async createBooking(_slug: string, payload: { slotStartUtc: string; customerName: string; customerEmail: string; customerPhone?: string; notes?: string }): Promise<BookingConfirmation> { const state = readState(); const slot = makeAvailability(toIsoDate(new Date(payload.slotStartUtc)), toIsoDate(new Date(payload.slotStartUtc)), state).find((item) => item.startUtc === payload.slotStartUtc); if (!slot || slot.isBooked) throw new Error('This time has just been booked. Please choose another slot.'); const booking: Booking = { id: crypto.randomUUID(), businessId: BUSINESS_ID, customerName: payload.customerName, customerEmail: payload.customerEmail, customerPhone: payload.customerPhone, notes: payload.notes, appointmentStartUtc: slot.startUtc, appointmentEndUtc: slot.endUtc, timeSlot: slot, status: 'confirmed', createdAt: new Date() }; state.bookings.push(booking); writeState(state); return { id: booking.id, businessName: state.settings.businessName, status: 'confirmed', date: slot.date, startTime: slot.startTime, endTime: slot.endTime, appointmentStartUtc: slot.startUtc, appointmentEndUtc: slot.endUtc, manageUrl: `/manage/${booking.id}`, googleCalendarUrl: `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(state.settings.businessName)}` }; },
  async getManagedBooking(token: string) { const booking = readState().bookings.find((item) => item.id === token); if (!booking) throw new Error('Demo booking not found.'); return managed(booking); },
  async cancelManagedBooking(token: string) { const state = readState(); const booking = state.bookings.find((item) => item.id === token); if (!booking) throw new Error('Demo booking not found.'); booking.status = 'cancelled'; booking.updatedAt = new Date(); writeState(state); return managed(booking); },
  async deleteManagedBooking(token: string) { const state = readState(); state.bookings = state.bookings.filter((item) => item.id !== token); writeState(state); },
  async rescheduleManagedBooking(token: string, slotStartUtc: string) { const state = readState(); const booking = state.bookings.find((item) => item.id === token); if (!booking) throw new Error('Demo booking not found.'); const slot = makeAvailability(toIsoDate(new Date(slotStartUtc)), toIsoDate(new Date(slotStartUtc)), state).find((item) => item.startUtc === slotStartUtc); if (!slot || slot.isBooked) throw new Error('This time has just been booked. Please choose another slot.'); booking.appointmentStartUtc = slot.startUtc; booking.appointmentEndUtc = slot.endUtc; booking.timeSlot = slot; booking.updatedAt = new Date(); writeState(state); return managed(booking); },
  async getOwnerBusinesses() { const { settings } = readState(); return [{ id: BUSINESS_ID, slug: settings.slug || 'demo-practice', name: settings.businessName, description: settings.description, timezone: settings.timezone, role: 'owner' }]; },
  async getOwnerSettings() { return readState().settings; },
  async updateOwnerSettings(settings: BookingSettings) { const state = readState(); state.settings = { ...state.settings, ...settings }; writeState(state); return state.settings; },
  async getOwnerWorkingHours() { return readState().settings.workingHours; },
  async updateOwnerWorkingHours(_id: string, workingHours: WorkingHours[]) { const state = readState(); state.settings.workingHours = workingHours; writeState(state); return workingHours; },
  async getOwnerBookings() { return readState().bookings; },
  async updateBookingStatus(id: string, status: BookingStatus) { const state = readState(); const booking = state.bookings.find((item) => item.id === id); if (!booking) throw new Error('Demo booking not found.'); booking.status = status; booking.updatedAt = new Date(); writeState(state); return booking; },
};
