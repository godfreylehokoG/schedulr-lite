import { Link, useParams } from 'react-router-dom';
import { useEffect, useState } from 'react';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { AppNavbar } from '@/components/AppNavbar';
import { BookingSettings } from '@/types/booking';

export default function Privacy() {
  const { slug } = useParams();
  const [practice, setPractice] = useState<BookingSettings | null>(null);
  useEffect(() => {
    if (slug) void api.getPublicBusiness(slug).then(setPractice).catch(() => setPractice(null));
  }, [slug]);
  return <div className="min-h-screen bg-background">
    <AppNavbar />
    <main className="px-4 py-10 sm:py-14">
    <article className="mx-auto max-w-2xl space-y-7">
      <Button asChild variant="ghost" className="-ml-3"><Link to={slug ? `/book/${slug}` : '/find-my-doc'}><ArrowLeft className="mr-2 h-4 w-4" />Back to {practice?.businessName || 'Artemis Booking'}</Link></Button>
      <header className="space-y-3"><ShieldCheck className="h-8 w-8 text-primary" /><p className="text-sm font-semibold uppercase tracking-wide text-primary">Privacy information</p><h1 className="text-3xl font-semibold">Your booking information</h1>{practice ? <p className="text-muted-foreground">{practice.businessName}</p> : null}</header>
      <section className="space-y-4 leading-7 text-muted-foreground">
        <p>When you book, Artemis Booking collects your name, email address, appointment time, and any phone number or note you choose to provide. The information is shared with the practice you selected so it can arrange and manage your appointment.</p>
        <p>Your booking confirmation includes a private link for managing the appointment. Keep that link private. Anyone who has it may be able to view, cancel, or reschedule the booking.</p>
        <p>Please do not enter medical history, diagnoses, or other sensitive health information in the optional notes field. This service is for appointment coordination, not medical advice or a patient record.</p>
        <p>For questions about a specific booking or to ask the practice about your information, contact the practice using the phone number on its booking page. Artemis Booking is a scheduling service; the practice handles the information submitted for its appointments.</p>
        <p>After an appointment is cancelled or has passed, you can use its private manage link to delete the booking details stored in Artemis Booking. This cannot remove copies the practice has already received by email or calendar.</p>
        <p>This general information describes the Artemis Booking scheduling flow. The practice-specific details below come from the clinic you selected.</p>
        {practice?.privacyNotice ? <section className="space-y-3 rounded-xl border bg-card p-5"><h2 className="font-semibold text-foreground">How this practice handles your information</h2><p className="whitespace-pre-wrap">{practice.privacyNotice}</p>{practice.practicePhone ? <p>Contact the practice: <a className="text-primary underline" href={`tel:${practice.practicePhone}`}>{practice.practicePhone}</a></p> : null}</section> : slug ? <p className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-foreground">This practice has not added its own privacy details yet. Contact the practice before sharing sensitive information.</p> : null}
      </section>
    </article>
    </main>
  </div>;
}
