import React, { Suspense, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { BookingCalendar } from '@/components/BookingCalendar';
import { AvailabilityBlocks } from '@/components/AvailabilityBlocks';
import { AppNavbar } from '@/components/AppNavbar';
import { WorkingHoursSetup } from '@/components/WorkingHoursSetup';
import { BookingForm } from '@/components/BookingForm';
import { GoogleQuickFillButton } from '@/components/GoogleQuickFillButton';
import { useBooking } from '@/contexts/BookingContext';
import { Settings, Calendar, Users, Loader2, ShieldAlert, RefreshCw, BarChart3, UserRound, KeyRound, MapPin, Phone } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { clearOwnerAuthToken, getOwnerAuthToken, setOwnerAuthToken, toIsoDate, api } from '@/lib/api';
import { disableDemoMode, isDemoMode } from '@/lib/demo';

const OwnerAnalyticsDashboard = React.lazy(() =>
  import('@/components/OwnerAnalyticsDashboard').then((module) => ({
    default: module.OwnerAnalyticsDashboard,
  })),
);

const PatientDirectory = React.lazy(() =>
  import('@/components/PatientDirectory').then((module) => ({
    default: module.PatientDirectory,
  })),
);

export const BookingSystem: React.FC = () => {
  const { isOwnerMode, settings, bookings, loading, error, authError, refresh } = useBooking();
  const [selectedSlotId, setSelectedSlotId] = useState<string | null>(null);
  const [showBookingForm, setShowBookingForm] = useState(false);

  const handleSlotSelect = (slotId: string) => {
    if (isOwnerMode) {
      return;
    }

    setSelectedSlotId(slotId);
    setShowBookingForm(true);
  };

  const closeBookingForm = () => {
    setShowBookingForm(false);
    setSelectedSlotId(null);
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-transparent">
        <div className="container mx-auto flex min-h-screen items-center justify-center px-4">
          <Card className="w-full max-w-sm">
            <CardContent className="flex flex-col items-center justify-center gap-3 p-8 text-sm text-muted-foreground">
              <ArtemisWordmark />
              <div className="flex items-center gap-3">
                <Loader2 className="h-5 w-5 animate-spin" />
                <span>Loading Artemis Booking</span>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  if (authError) {
    return (
      <div className="min-h-screen bg-transparent">
        <AppNavbar mode="owner" publicUrl={settings.slug ? `/book/${settings.slug}` : undefined} />
        <div className="container mx-auto flex min-h-[calc(100vh-4rem)] items-center justify-center px-4">
          <OwnerSignInCard authError={authError} onRefresh={refresh} />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-transparent" style={!isOwnerMode ? ({ '--primary': hexToHsl(settings.accentColor), '--ring': hexToHsl(settings.accentColor) } as React.CSSProperties) : undefined}>
      <AppNavbar mode={isOwnerMode ? 'owner' : 'patient'} publicUrl={settings.slug ? `/book/${settings.slug}` : undefined} />
      {isDemoMode() ? <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-950"><div className="container mx-auto flex max-w-6xl items-center justify-between gap-3"><span><strong>Demo mode</strong> — changes are saved in this browser only. No emails or live bookings are sent.</span><Button size="sm" variant="outline" onClick={() => { disableDemoMode(); window.location.href = '/owner'; }}>Exit demo</Button></div></div> : null}
      <div className="container mx-auto max-w-6xl px-4 py-10 sm:py-14">
        <div className="mb-10 flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-end">
          <div className="max-w-2xl">
            {isOwnerMode ? (
              <h1 className="text-4xl font-semibold leading-tight text-foreground sm:text-5xl">Practice dashboard</h1>
            ) : (
              <h1 className="text-4xl font-semibold leading-tight tracking-normal text-foreground sm:text-5xl">
                {settings.practitionerName || settings.businessName}
              </h1>
            )}
            {!isOwnerMode && settings.specialty ? <p className="mt-2 font-medium text-primary">{settings.specialty}</p> : null}
            <p className="mt-3 text-base leading-7 text-muted-foreground sm:text-lg">{settings.description}</p>
            {!isOwnerMode && (settings.address || settings.city || settings.practicePhone) ? (
              <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-sm text-muted-foreground">
                {settings.address || settings.city ? <span className="flex items-center gap-2"><MapPin className="h-4 w-4" />{[settings.address, settings.city, settings.region].filter(Boolean).join(', ')}</span> : null}
                {settings.practicePhone ? <a className="flex items-center gap-2 hover:text-foreground" href={`tel:${settings.practicePhone}`}><Phone className="h-4 w-4" />{settings.practicePhone}</a> : null}
                <span>{settings.timezone}</span>
              </div>
            ) : null}
          </div>

          {isOwnerMode ? (
            <div className="flex items-center gap-2">
              <Button asChild variant="outline">
                <Link to={`/book/${settings.slug || 'zero-booker'}`}>Public page</Link>
              </Button>
            </div>
          ) : null}
        </div>

        {error && (
          <Alert variant="destructive" className="mb-6">
            <ShieldAlert className="h-4 w-4" />
            <AlertTitle>Something needs attention</AlertTitle>
            <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <span>{error}</span>
              <Button size="sm" variant="outline" onClick={() => void refresh()}>
                <RefreshCw className="mr-2 h-4 w-4" />
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {isOwnerMode && (
          <div className="mb-8 grid grid-cols-1 gap-4 md:grid-cols-3">
            <Card>
              <CardContent className="p-6">
                <div className="flex items-center gap-2">
                  <Calendar className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Total Bookings</p>
                    <p className="text-2xl font-semibold">{bookings.length}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6">
                <div className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Today's Appointments</p>
                    <p className="text-2xl font-semibold">
                      {bookings.filter((booking) => booking.timeSlot.date === toIsoDate(new Date()))
                        .length}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="p-6">
                <div className="flex items-center gap-2">
                  <Settings className="h-5 w-5 text-muted-foreground" />
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Slot Duration</p>
                    <p className="text-2xl font-semibold">{settings.slotDuration}min</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {isOwnerMode ? (
          <Tabs defaultValue="dashboard" className="space-y-6">
            <TabsList className="grid w-full grid-cols-2 md:grid-cols-5">
              <TabsTrigger value="dashboard" className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4" />
                Analytics
              </TabsTrigger>
              <TabsTrigger value="calendar" className="flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                Calendar
              </TabsTrigger>
              <TabsTrigger value="time-off" className="flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                Time off
              </TabsTrigger>
              <TabsTrigger value="patients" className="flex items-center gap-2">
                <UserRound className="h-4 w-4" />
                Patients
              </TabsTrigger>
              <TabsTrigger value="settings" className="flex items-center gap-2">
                <Settings className="h-4 w-4" />
                Settings
              </TabsTrigger>
            </TabsList>

            <TabsContent value="dashboard">
              <Suspense fallback={<PanelLoading />}>
                <OwnerAnalyticsDashboard />
              </Suspense>
            </TabsContent>

            <TabsContent value="calendar">
              <BookingCalendar />
            </TabsContent>

            <TabsContent value="time-off">
              <AvailabilityBlocks />
            </TabsContent>

            <TabsContent value="patients">
              <Suspense fallback={<PanelLoading />}>
                <PatientDirectory />
              </Suspense>
            </TabsContent>

            <TabsContent value="settings">
              <WorkingHoursSetup />
            </TabsContent>
          </Tabs>
        ) : (
          <div className="space-y-6">
            <div className="max-w-2xl">
              <h2 className="text-2xl font-semibold tracking-normal">Book an Appointment</h2>
              <p className="mt-2 text-muted-foreground">
                Select a date and time that works for you. Each appointment is{' '}
                {settings.slotDuration} minutes long.
              </p>
              <p className="mt-2 text-sm text-muted-foreground">Times shown in {settings.timezone}. Book up to {settings.bookingHorizonDays} days ahead.</p>
            </div>
            <BookingCalendar onSlotSelect={handleSlotSelect} />
          </div>
        )}

        {!isOwnerMode ? (
          <footer className="mt-12 border-t border-border/70 pt-6 text-right">
            <Button asChild variant="ghost" size="sm" className="text-xs text-muted-foreground">
              <Link to={`/privacy/${settings.slug || 'zero-booker'}`}>Privacy information</Link>
            </Button>
          </footer>
        ) : null}

        <Dialog open={showBookingForm} onOpenChange={setShowBookingForm}>
          <DialogContent
            className="sm:max-w-md"
            style={{
              '--primary': hexToHsl(settings.accentColor),
              '--ring': hexToHsl(settings.accentColor),
            } as React.CSSProperties}
          >
            <DialogHeader>
              <DialogTitle>Book Your Appointment</DialogTitle>
            </DialogHeader>
            {selectedSlotId && <BookingForm selectedSlotId={selectedSlotId} onClose={closeBookingForm} />}
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
};

export default BookingSystem;

function PanelLoading() {
  return (
    <Card>
      <CardContent className="flex items-center justify-center gap-3 p-8 text-sm text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        <span>Loading</span>
      </CardContent>
    </Card>
  );
}

function OwnerSignInCard({
  authError,
  onRefresh,
}: {
  authError: string;
  onRefresh: () => Promise<void>;
}) {
  const { settings } = useBooking();
  const [signingIn, setSigningIn] = useState(false);
  const [creatingPractice, setCreatingPractice] = useState(false);
  const [creationError, setCreationError] = useState('');
  const [practice, setPractice] = useState({ businessName: '', practitionerName: '', specialty: '', description: '', city: '', region: '', timezone: 'Africa/Johannesburg' });
  const googleClientId = settings.googleClientId || '';
  const isNewPractice = authError.startsWith('No practice profile');
  const localOwner = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const canCreatePractice = Boolean(getOwnerAuthToken()) || localOwner;

  const handleCredential = (credential: string) => {
    setSigningIn(true);
    setOwnerAuthToken(credential);
    void onRefresh().finally(() => setSigningIn(false));
  };

  const handleRetry = () => {
    clearOwnerAuthToken();
    void onRefresh();
  };

  const handleCreatePractice = async (event: React.FormEvent) => {
    event.preventDefault();
    setCreatingPractice(true);
    setCreationError('');
    try {
      await api.createOwnerBusiness(practice);
      await onRefresh();
    } catch (error) {
      setCreationError(error instanceof Error ? error.message : 'Practice could not be created.');
    } finally {
      setCreatingPractice(false);
    }
  };

  return (
    <Card className="w-full max-w-lg">
      <CardHeader>
        <ArtemisLogo className="mb-2" />
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-5 w-5" />
          Owner sign-in
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">{authError}</p>

        {isNewPractice && canCreatePractice ? (
          <form onSubmit={(event) => void handleCreatePractice(event)} className="space-y-4">
            {creationError ? <Alert variant="destructive"><AlertDescription>{creationError}</AlertDescription></Alert> : null}
            <div><Label htmlFor="onboard-practitioner">Clinician name</Label><Input id="onboard-practitioner" required value={practice.practitionerName} onChange={(event) => setPractice((prev) => ({ ...prev, practitionerName: event.target.value }))} placeholder="Dr. Jane Smith" /></div>
            <div><Label htmlFor="onboard-practice">Practice name</Label><Input id="onboard-practice" required value={practice.businessName} onChange={(event) => setPractice((prev) => ({ ...prev, businessName: event.target.value }))} placeholder="Riverside Family Practice" /></div>
            <div><Label htmlFor="onboard-specialty">Specialty</Label><Input id="onboard-specialty" required value={practice.specialty} onChange={(event) => setPractice((prev) => ({ ...prev, specialty: event.target.value }))} placeholder="Family medicine" /></div>
            <div className="grid gap-3 sm:grid-cols-2"><div><Label htmlFor="onboard-city">City</Label><Input id="onboard-city" required value={practice.city} onChange={(event) => setPractice((prev) => ({ ...prev, city: event.target.value }))} /></div><div><Label htmlFor="onboard-region">Province or region</Label><Input id="onboard-region" value={practice.region} onChange={(event) => setPractice((prev) => ({ ...prev, region: event.target.value }))} /></div></div>
            <div><Label htmlFor="onboard-description">Short patient introduction</Label><Input id="onboard-description" value={practice.description} onChange={(event) => setPractice((prev) => ({ ...prev, description: event.target.value }))} maxLength={500} /></div>
            <Button type="submit" className="w-full" disabled={creatingPractice}>{creatingPractice ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Create practice profile</Button>
          </form>
        ) : googleClientId ? (
          <GoogleQuickFillButton
            clientId={googleClientId}
            disabled={signingIn}
            onCredential={handleCredential}
          />
        ) : (
          <Alert variant="destructive">
            <ShieldAlert className="h-4 w-4" />
            <AlertTitle>Google sign-in is not configured</AlertTitle>
            <AlertDescription>Add a Google OAuth Web Client ID to continue.</AlertDescription>
          </Alert>
        )}

        <div className="flex gap-2">
          <Button onClick={handleRetry} variant="outline" disabled={signingIn}>
            {signingIn ? (
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            ) : (
              <RefreshCw className="mr-2 h-4 w-4" />
            )}
            Retry
          </Button>
          <Button asChild>
            <Link to={`/book/${settings.slug || 'zero-booker'}`}>Public page</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ArtemisLogo({ className = '' }: { className?: string }) {
  return (
    <img
      src="/Artemis%20logo.png"
      alt="Artemis Booking"
      className={`h-16 w-16 rounded-lg bg-[#eeeff4] object-contain ${className}`}
    />
  );
}

function ArtemisWordmark({ className = '' }: { className?: string }) {
  return (
    <img
      src="/Artemis-name-logo.png"
      alt="Artemis Booking"
      className={`h-[90px] w-[320px] max-w-full rounded-lg bg-[#eeeff4] object-cover object-[center_53%] ${className}`}
    />
  );
}

function hexToHsl(hex: string) {
  const red = parseInt(hex.slice(1, 3), 16) / 255;
  const green = parseInt(hex.slice(3, 5), 16) / 255;
  const blue = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  let hue = 0;
  if (delta !== 0) {
    if (max === red) hue = ((green - blue) / delta) % 6;
    else if (max === green) hue = (blue - red) / delta + 2;
    else hue = (red - green) / delta + 4;
  }
  hue = Math.round(hue * 60);
  if (hue < 0) hue += 360;
  const lightness = (max + min) / 2;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  const contrastSafeLightness = Math.min(Math.round(lightness * 100), 38);
  return `${hue} ${Math.round(saturation * 100)}% ${contrastSafeLightness}%`;
}
