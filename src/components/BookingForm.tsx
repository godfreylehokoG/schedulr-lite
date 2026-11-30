import React, { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useBooking } from '@/contexts/BookingContext';
import { useToast } from '@/hooks/use-toast';
import { ApiError } from '@/lib/api';
import { TurnstileWidget } from '@/components/TurnstileWidget';
import { GoogleQuickFillButton } from '@/components/GoogleQuickFillButton';
import { Checkbox } from '@/components/ui/checkbox';
import { BookingConfirmation } from '@/types/booking';
import { User, Mail, Phone, MessageSquare, Calendar, Clock, Loader2 } from 'lucide-react';

interface BookingFormProps {
  selectedSlotId: string;
  onClose: () => void;
}

export const BookingForm: React.FC<BookingFormProps> = ({ selectedSlotId, onClose }) => {
  const { timeSlots, bookTimeSlot, settings } = useBooking();
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [turnstileToken, setTurnstileToken] = useState('');
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [confirmation, setConfirmation] = useState<BookingConfirmation | null>(null);
  const [formData, setFormData] = useState({
    customerName: '',
    customerEmail: '',
    customerPhone: '',
    notes: '',
  });

  const selectedSlot = timeSlots.find((slot) => slot.id === selectedSlotId);
  const turnstileRequired = Boolean(settings.turnstileRequired);
  const canSubmit = !submitting && privacyAccepted && (!turnstileRequired || Boolean(turnstileToken));

  const handleGoogleProfile = useCallback(
    (profile: { name: string; email: string }) => {
      setFormData((prev) => ({
        ...prev,
        customerName: prev.customerName || profile.name,
        customerEmail: profile.email,
      }));
      toast({
        title: 'Details filled',
        description: 'Your Google profile filled the booking form.',
      });
    },
    [toast],
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();

    if (!formData.customerName || !formData.customerEmail) {
      toast({
        title: 'Missing Information',
        description: 'Please fill in your name and email address.',
        variant: 'destructive',
      });
      return;
    }

    if (turnstileRequired && !turnstileToken) {
      toast({
        title: 'Verification needed',
        description: 'Please complete booking verification.',
        variant: 'destructive',
      });
      return;
    }

    setSubmitting(true);

    try {
      const confirmation = await bookTimeSlot(
        selectedSlotId,
        { ...formData, privacyAccepted: true },
        turnstileRequired ? turnstileToken : 'dev-turnstile-token',
        crypto.randomUUID(),
      );
      setConfirmation(confirmation);
    } catch (error) {
      const description =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : 'There was an error processing your booking. Please try again.';

      toast({
        title: error instanceof ApiError && error.code === 'slot_conflict' ? 'Time Unavailable' : 'Booking Failed',
        description,
        variant: 'destructive',
      });
      setTurnstileToken('');
    } finally {
      setSubmitting(false);
    }
  };

  if (!selectedSlot) {
    return null;
  }

  if (confirmation) {
    return <div className="mx-auto w-full max-w-md space-y-5 text-center">
      <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-accent text-primary"><Calendar className="h-7 w-7" /></div>
      <div><h3 className="text-2xl font-semibold">Appointment booked</h3><p className="mt-2 text-muted-foreground">Your time with {settings.practitionerName || settings.businessName} is reserved.</p></div>
      <div className="rounded-xl border bg-card p-4 text-left"><p className="font-semibold">{confirmation.date} · {confirmation.startTime}–{confirmation.endTime}</p><p className="mt-1 text-sm text-muted-foreground">{settings.timezone}</p><p className="mt-3 text-sm text-muted-foreground">We’ll use {formData.customerEmail} for appointment updates. If you don’t receive a message, contact the practice.</p></div>
      <div className="grid gap-2 sm:grid-cols-2">
        {confirmation.manageUrl ? <Button asChild variant="outline"><a href={confirmation.manageUrl}>Manage appointment</a></Button> : null}
        {confirmation.googleCalendarUrl ? <Button asChild><a href={confirmation.googleCalendarUrl} target="_blank" rel="noreferrer">Add to Google Calendar</a></Button> : null}
      </div>
      <Button variant="ghost" onClick={onClose} className="w-full">Done</Button>
    </div>;
  }

  return (
    <div className="mx-auto w-full max-w-md">
      <div className="mb-5 space-y-2">
        <h3 className="text-lg font-semibold">Book Your Appointment</h3>
        <div className="flex items-center gap-4 text-sm text-muted-foreground">
          <div className="flex items-center gap-1">
            <Calendar className="h-4 w-4" />
            <span>{selectedSlot.date}</span>
          </div>
          <div className="flex items-center gap-1">
            <Clock className="h-4 w-4" />
            <span>
              {selectedSlot.startTime} - {selectedSlot.endTime}
            </span>
          </div>
        </div>
      </div>
      <div>
        <form onSubmit={handleSubmit} className="space-y-4">
          <GoogleQuickFillButton
            clientId={settings.googleClientId}
            disabled={submitting}
            onProfile={handleGoogleProfile}
          />

          <div className="space-y-2">
            <Label htmlFor="name" className="flex items-center gap-2">
              <User className="h-4 w-4" />
              Full Name *
            </Label>
            <Input
              id="name"
              value={formData.customerName}
              onChange={(event) =>
                setFormData((prev) => ({ ...prev, customerName: event.target.value }))
              }
              placeholder="Enter your full name"
              required
              disabled={submitting}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="email" className="flex items-center gap-2">
              <Mail className="h-4 w-4" />
              Email Address *
            </Label>
            <Input
              id="email"
              type="email"
              value={formData.customerEmail}
              onChange={(event) =>
                setFormData((prev) => ({ ...prev, customerEmail: event.target.value }))
              }
              placeholder="Enter your email address"
              required
              disabled={submitting}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="phone" className="flex items-center gap-2">
              <Phone className="h-4 w-4" />
              Phone Number
            </Label>
            <Input
              id="phone"
              type="tel"
              value={formData.customerPhone}
              onChange={(event) =>
                setFormData((prev) => ({ ...prev, customerPhone: event.target.value }))
              }
              placeholder="Enter your phone number"
              disabled={submitting}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="notes" className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4" />
              Additional Notes
            </Label>
            <Textarea
              id="notes"
              value={formData.notes}
              onChange={(event) => setFormData((prev) => ({ ...prev, notes: event.target.value }))}
              placeholder="Share a brief note for the practice. Please don't include sensitive medical information."
              className="min-h-[100px]"
              disabled={submitting}
            />
          </div>

          <div className="flex items-start gap-3 rounded-lg border p-3">
            <Checkbox id="privacy-consent" checked={privacyAccepted} onCheckedChange={(checked) => setPrivacyAccepted(checked === true)} disabled={submitting} />
            <Label htmlFor="privacy-consent" className="text-sm font-normal leading-5">
              I agree that this practice may use my contact details to manage this appointment. <Link className="font-medium text-primary underline" to={`/privacy/${settings.slug || 'zero-booker'}`} target="_blank">Read the privacy information</Link>.
            </Label>
          </div>

          {turnstileRequired && settings.turnstileSiteKey ? (
            <TurnstileWidget
              siteKey={settings.turnstileSiteKey}
              onVerify={setTurnstileToken}
              onExpire={() => setTurnstileToken('')}
            />
          ) : null}

          <div className="flex gap-2 pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              className="flex-1"
              disabled={submitting}
            >
              Cancel
            </Button>
            <Button type="submit" className="flex-1" disabled={!canSubmit}>
              {submitting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Processing...
                </>
              ) : (
                'Confirm Booking'
              )}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
};
